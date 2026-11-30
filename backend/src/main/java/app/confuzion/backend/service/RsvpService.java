/**
 * MIT License
 * <p>
 * Copyright (c) 2024 McAwful-Works
 * <p>
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
 * documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
 * rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
 * permit persons to whom the Software is furnished to do so, subject to the following conditions:
 * <p>
 * The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
 * Software.
 * <p>
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
 * WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
 * COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
 * OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */
package app.confuzion.backend.service;

import java.time.Duration;
import java.time.Instant;
import java.util.NoSuchElementException;
import java.util.UUID;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import com.github.benmanes.caffeine.cache.Cache;
import com.github.benmanes.caffeine.cache.Caffeine;

import app.confuzion.backend.exception.ConflictException;
import app.confuzion.backend.exception.ConflictException.Conflict;
import app.confuzion.backend.exception.RateLimitException;
import app.confuzion.backend.model.entity.Event;
import app.confuzion.backend.model.record.AttendeesResponse;
import app.confuzion.backend.model.record.EventResponse.Status;
import app.confuzion.backend.model.record.MyStatus;
import app.confuzion.backend.model.record.RsvpResponse;
import app.confuzion.backend.model.record.SpotsResponse;
import app.confuzion.backend.repository.EventRepository;
import app.confuzion.backend.repository.NotificationRepository;
import app.confuzion.backend.repository.RsvpRepository;
import app.confuzion.backend.repository.RsvpRepository.Counts;
import app.confuzion.backend.repository.RsvpRepository.Mine;
import io.github.bucket4j.Bandwidth;
import io.github.bucket4j.BucketConfiguration;
import io.github.bucket4j.distributed.proxy.ProxyManager;

/**
 * Joining, leaving, removal, attendee lists and spot counts (plan B4, D-013).
 * Every operation first needs the event to be visible to the caller
 * ({@link EventRepository#VISIBLE}); otherwise it is a 404
 * ({@link NoSuchElementException}). An event hidden by moderators can't be
 * opened, joined or left by its attendees, and a join or accept re-checks that
 * under the event row lock (D-015 rule 10). Only the spot counts also open to a
 * moderator reviewing an event under moderation (rule 8): a moderator can't
 * join, leave or list attendees through that. Every write that changes who
 * holds a spot locks the event row before it touches an RSVP (D-013).
 * <p>
 * TODO(M7, account deletion): leave every active RSVP first, freeing the spot
 * and promoting the next person, because the {@code rsvp.user_id} cascade
 * doesn't touch {@code confirmed_count} (D-013).
 *
 * @author mcawful
 */
@Service
public class RsvpService {
	/**
	 * The Valkey key prefix for the per-user join buckets.
	 */
	private static final String JOIN_KEY_PREFIX = "con-fuzion:rate-limit:join:user:";

	/**
	 * How long a task may reuse an event's shared spot counts (plan B2).
	 */
	private static final Duration COUNTS_TTL = Duration.ofSeconds(1);

	/**
	 * The most events whose counts a task keeps at once.
	 */
	private static final int COUNTS_MAX_EVENTS = 10_000;

	/**
	 * The {@link EventRepository}, for the visibility check.
	 */
	private final EventRepository eventRepository;

	/**
	 * The {@link RsvpRepository}.
	 */
	private final RsvpRepository rsvpRepository;

	/**
	 * The {@link NotificationRepository}, to tell someone the host removed them.
	 */
	private final NotificationRepository notificationRepository;

	/**
	 * Runs the short claim transaction, after the read-only checks.
	 */
	private final TransactionTemplate transactionTemplate;

	/**
	 * Stores the join buckets in Valkey, shared by every task.
	 */
	private final ProxyManager<String> proxyManager;

	/**
	 * The join bucket: about one attempt per second per user (plan B2).
	 */
	private final BucketConfiguration joinBucket;

	/**
	 * Each event's shared counts, never anything specific to a caller (D-013).
	 */
	private final Cache<Long, Counts> counts = Caffeine.newBuilder().expireAfterWrite(COUNTS_TTL)
			.maximumSize(COUNTS_MAX_EVENTS).build();

	/**
	 * Creates the service.
	 *
	 * @param eventRepository        the {@link EventRepository}
	 * @param rsvpRepository         the {@link RsvpRepository}
	 * @param notificationRepository the {@link NotificationRepository}
	 * @param transactionTemplate    the {@link TransactionTemplate}
	 * @param proxyManager           the {@link ProxyManager} for rate-limit buckets
	 * @param joinsPerSecond         how many join attempts a user may make in a
	 *                               second; tests raise it
	 */
	public RsvpService(EventRepository eventRepository, RsvpRepository rsvpRepository,
			NotificationRepository notificationRepository, TransactionTemplate transactionTemplate,
			ProxyManager<String> proxyManager,
			@Value("${con-fuzion.rate-limiter.join.capacity:1}") int joinsPerSecond) {
		this.eventRepository = eventRepository;
		this.rsvpRepository = rsvpRepository;
		this.notificationRepository = notificationRepository;
		this.transactionTemplate = transactionTemplate;
		this.proxyManager = proxyManager;
		this.joinBucket = BucketConfiguration.builder().addLimit(Bandwidth.builder().capacity(joinsPerSecond)
				.refillGreedy(joinsPerSecond, Duration.ofSeconds(1)).build()).build();
	}

	/**
	 * Joins an event. The checks run read-only, in D-013 rule 17's order, before
	 * one short transaction locks the event row, adds the RSVP and, when a spot is
	 * free, takes it. Only that claim counts against the join limit, so a repeat
	 * (rule 5) or a refused join is never a 429.
	 *
	 * @param userId  the signed-in user's ID
	 * @param eventId the event's public ID
	 * @return the caller's status and, while waitlisted, their position
	 * @throws RateLimitException     when the caller claimed within the last second
	 * @throws NoSuchElementException when the caller can't see the event, or it was
	 *                                cancelled or a block came between them and the
	 *                                host while joining
	 * @throws ConflictException      when the caller was removed, or sign-up isn't
	 *                                open
	 */
	public RsvpResponse join(UUID userId, UUID eventId) {
		var event = eventRepository.findVisible(eventId, userId, false).orElseThrow();
		var mine = rsvpRepository.findMine(event.getId(), userId);
		if (mine.isPresent() && mine.get().status() != MyStatus.REMOVED)
			return toRsvp(mine.get());
		if (mine.isPresent())
			throw new ConflictException(Conflict.RSVP_REMOVED);
		var now = Instant.now();
		if (event.getSignupOpensAt() != null && now.isBefore(event.getSignupOpensAt()))
			throw new ConflictException(Conflict.SIGNUP_NOT_OPEN);
		if (!now.isBefore(event.getStartsAt()))
			throw new ConflictException(Conflict.SIGNUP_CLOSED);
		if (!proxyManager.getProxy(JOIN_KEY_PREFIX + userId, () -> joinBucket).tryConsume(1))
			// A twin join from another device may have claimed since the checks ran: answer
			// it as the repeat it now is (rule 5).
			return rsvpRepository.findMine(event.getId(), userId).filter(m -> m.status() != MyStatus.REMOVED)
					.map(RsvpService::toRsvp).orElseThrow(RateLimitException::new);

		transactionTemplate.executeWithoutResult(tx -> {
			// Before the event lock, so a ban of the caller can't miss this join (D-015).
			rsvpRepository.lockJoiner(userId);
			var locked = rsvpRepository.lock(event.getId());
			if (!Status.PUBLISHED.name().equals(locked.status()) || locked.hidden())
				throw new NoSuchElementException();
			// Nothing written can also mean the caller's offer ran out and the expiry job
			// hasn't ended it yet: end it, freeing the spot, then join at the back of the
			// queue (D-014 rule 15).
			if (rsvpRepository.insert(event.getId(), locked.hostId(), userId, locked.hasFreeSpot()).isEmpty()
					&& rsvpRepository.expireDue(event.getId(), userId) > 0)
				rsvpRepository.insert(event.getId(), locked.hostId(), userId,
						rsvpRepository.lock(event.getId()).hasFreeSpot());
		});
		// The new RSVP, or the one a double tap's twin made. None means a block came
		// between the caller and the host, and nothing was written.
		var current = rsvpRepository.findMine(event.getId(), userId).orElseThrow();
		if (current.status() == MyStatus.REMOVED)
			throw new ConflictException(Conflict.RSVP_REMOVED);
		return toRsvp(current);
	}

	/**
	 * Accepts the spot the caller was offered (D-014 rule 4), under the event row
	 * lock so it can't race the expiry job. The checks run in order: visibility,
	 * already confirmed, an offer that ran out, then an open offer on a published
	 * event. Accepting sends no notification.
	 *
	 * @param userId  the signed-in user's ID
	 * @param eventId the event's public ID
	 * @return {@code CONFIRMED}
	 * @throws NoSuchElementException when the caller can't see the event
	 * @throws ConflictException      when the offer ran out, or the caller holds no
	 *                                open offer on a published event
	 */
	@Transactional
	public RsvpResponse accept(UUID userId, UUID eventId) {
		var event = eventRepository.findVisible(eventId, userId, false).orElseThrow();
		var locked = rsvpRepository.lock(event.getId());
		if (locked.hidden())
			throw new NoSuchElementException();
		var confirmed = new RsvpResponse(RsvpResponse.Status.CONFIRMED, null, null);
		if (Status.PUBLISHED.name().equals(locked.status()) && rsvpRepository.acceptOffer(event.getId(), userId))
			return confirmed;
		// Read after the attempt: an offer that missed its deadline between two
		// statements reads as expired, never as no offer at all.
		var latest = rsvpRepository.findLatestStatus(event.getId(), userId).orElse("");
		if (latest.equals(MyStatus.CONFIRMED.name()))
			return confirmed;
		if (latest.equals("EXPIRED"))
			throw new ConflictException(Conflict.OFFER_EXPIRED);
		throw new ConflictException(Conflict.NO_OFFER);
	}

	/**
	 * Leaves an event, or declines an offer. A freed spot goes to the next person
	 * in line.
	 *
	 * @param userId  the signed-in user's ID
	 * @param eventId the event's public ID
	 * @throws NoSuchElementException when the caller can't see the event
	 * @throws ConflictException      when the caller is the host
	 */
	@Transactional
	public void leave(UUID userId, UUID eventId) {
		var event = eventRepository.findVisible(eventId, userId, false).orElseThrow();
		if (event.getHostId().equals(userId))
			throw new ConflictException(Conflict.HOST_CANNOT_LEAVE);
		end(event.getId(), userId, "LEFT");
	}

	/**
	 * Removes someone from an event the caller hosts. They can't rejoin. A freed
	 * spot goes to the next person in line. The person gets an inbox entry, with no
	 * reason and no push, while the event is published and hasn't ended (D-014 rule
	 * 8). Removing someone without an active RSVP writes nothing.
	 *
	 * @param hostId  the signed-in user's ID
	 * @param eventId the event's public ID
	 * @param userId  the person to remove
	 * @throws NoSuchElementException when the caller isn't the host
	 * @throws ConflictException      when the caller removes themself
	 */
	@Transactional
	public void remove(UUID hostId, UUID eventId, UUID userId) {
		var event = hosted(hostId, eventId);
		if (userId.equals(hostId))
			throw new ConflictException(Conflict.HOST_CANNOT_LEAVE);
		if (end(event.getId(), userId, "REMOVED"))
			notificationRepository.insertRemoved(userId, event.getId());
	}

	/**
	 * Returns who is going, to the host and confirmed attendees only. The host also
	 * gets the waitlist. Both lists come from one snapshot, so a promotion between
	 * the two reads can't put someone in both or neither.
	 *
	 * @param userId  the signed-in user's ID
	 * @param eventId the event's public ID
	 * @return the {@link AttendeesResponse}
	 * @throws NoSuchElementException when the caller is neither the host nor
	 *                                confirmed, or can't see the event
	 */
	@Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
	public AttendeesResponse getAttendees(UUID userId, UUID eventId) {
		var event = eventRepository.findVisible(eventId, userId, false).orElseThrow();
		var isHost = event.getHostId().equals(userId);
		if (!isHost && rsvpRepository.findMine(event.getId(), userId).map(Mine::status)
				.filter(MyStatus.CONFIRMED::equals).isEmpty())
			throw new NoSuchElementException();
		return new AttendeesResponse(rsvpRepository.findPeople(event.getId(), MyStatus.CONFIRMED.name(), userId),
				isHost ? rsvpRepository.findPeople(event.getId(), MyStatus.WAITLISTED.name(), userId) : null,
				isHost ? rsvpRepository.findPeople(event.getId(), MyStatus.OFFERED.name(), userId) : null);
	}

	/**
	 * Returns an event's spot counts and the caller's own place. The counts may be
	 * up to {@link #COUNTS_TTL} old; the caller's status and position are always
	 * current.
	 *
	 * @param userId    the signed-in user's ID
	 * @param eventId   the event's public ID
	 * @param moderator whether the session holds MODERATOR or ADMIN in effect
	 * @return the {@link SpotsResponse}
	 * @throws NoSuchElementException when the caller can't see the event
	 */
	@Transactional(readOnly = true)
	public SpotsResponse getSpots(UUID userId, UUID eventId, boolean moderator) {
		var event = eventRepository.findVisible(eventId, userId, moderator).orElseThrow();
		var shared = counts.get(event.getId(), rsvpRepository::findCounts);
		var mine = rsvpRepository.findMine(event.getId(), userId);
		return new SpotsResponse(shared.capacity(), shared.confirmed(), shared.waitlisted(),
				shared.capacity() == null ? null : Math.max(shared.capacity() - shared.confirmed(), 0),
				mine.map(Mine::status).orElse(MyStatus.NONE), mine.map(Mine::position).orElse(null),
				mine.map(Mine::offerExpiresAt).orElse(null));
	}

	/**
	 * Ends an active RSVP under the event row lock, freeing the spot when it held
	 * one, confirmed or offered. The caller must be in a transaction.
	 *
	 * @param eventId the event's internal ID
	 * @param userId  the user whose RSVP ends
	 * @param status  {@code LEFT} or {@code REMOVED}
	 * @return whether there was an active RSVP to end
	 */
	private boolean end(long eventId, UUID userId, String status) {
		rsvpRepository.lock(eventId);
		var ended = rsvpRepository.end(eventId, userId, status);
		if (ended.filter(held -> held == MyStatus.CONFIRMED || held == MyStatus.OFFERED).isPresent())
			rsvpRepository.freeSpot(eventId);
		return ended.isPresent();
	}

	/**
	 * Returns an event the caller hosts, without locking it.
	 *
	 * @param hostId  the signed-in user's ID
	 * @param eventId the event's public ID
	 * @return the {@link Event}
	 * @throws NoSuchElementException when it doesn't exist or isn't theirs
	 */
	private Event hosted(UUID hostId, UUID eventId) {
		return eventRepository.findVisible(eventId, hostId, false).filter(event -> event.getHostId().equals(hostId))
				.orElseThrow();
	}

	/**
	 * Maps an active RSVP to a join's response.
	 *
	 * @param mine the caller's {@link Mine}, confirmed, waitlisted or offered
	 * @return the {@link RsvpResponse}
	 */
	private static RsvpResponse toRsvp(Mine mine) {
		return new RsvpResponse(RsvpResponse.Status.valueOf(mine.status().name()), mine.position(),
				mine.offerExpiresAt());
	}
}
