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

import java.net.URI;
import java.net.URISyntaxException;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpResponse.BodyHandlers;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.zerodeplibs.webpush.PushSubscription;
import com.zerodeplibs.webpush.VAPIDKeyPair;
import com.zerodeplibs.webpush.httpclient.StandardHttpClientRequestPreparer;

import app.confuzion.backend.config.VapidKeys;
import app.confuzion.backend.model.record.NotificationPayload;
import app.confuzion.backend.model.record.NotificationResponse.Type;
import app.confuzion.backend.repository.PushRepository;
import app.confuzion.backend.repository.PushRepository.Pending;
import app.confuzion.backend.repository.PushRepository.Subscription;
import tools.jackson.databind.json.JsonMapper;

/**
 * Sends {@code PENDING} notifications as Web Push (RFC 8030, 8291 and 8292) to
 * every subscription their recipient has (plan B8, D-014). Every task runs it:
 * a batch is claimed with {@code SKIP LOCKED} and marked {@code SENT} in one
 * statement, so two senders never push the same row, and no row lock is held
 * while the pushes go out. Sends run in parallel on virtual threads, at most
 * {@link #MAX_SENDS_AT_ONCE} at a time, and each whole exchange, the response
 * body included, is bounded by {@link #REQUEST_TIMEOUT}.
 * <p>
 * A push lives at the push service for {@link #TTL}, or only until its moment
 * passes: an offer's deadline, or a reminder's start. A row whose moment has
 * passed isn't sent and ends {@code FAILED}; the inbox still has it.
 * <p>
 * A row stays {@code SENT} when at least one browser took it, and ends
 * {@code FAILED} when none did, the user has push off or no subscription left,
 * or the row can't be read. A subscription the push service answers 404 or 410
 * for is deleted. A 429 pauses sends to that push service for its
 * {@code Retry-After} on this task, and a row that only the pause held back
 * goes back to {@code PENDING}, as does every row of a batch when the task is
 * interrupted (shutting down), the run runs out of time, or the database fails
 * before anything was sent. A run walks the queue once, so rows held back at
 * its head never stall the rest, claims no batch after {@link #RUN_BUDGET}, and
 * stops its sends {@link #REQUEST_TIMEOUT} after that: scheduled jobs share one
 * scheduler thread, so a slow push service mustn't hold up the offer expiry and
 * the reminders. Delivery is at most once (D-014): a task that dies mid-batch
 * leaves those rows {@code SENT}, and the inbox still has them. The exception
 * is a send cut off at shutdown or by the run's end after its request went out:
 * the row goes back to {@code PENDING} and is sent again, which the service
 * worker's notification tag folds into the first.
 * <p>
 * Subscriptions are read once per batch, so an endpoint that moves to another
 * user during a batch (D-014 rule 13) can still get one push meant for its
 * previous user: at most one batch, about 15 seconds, after that user's
 * sign-out failed to unsubscribe it.
 * <p>
 * The sender POSTs only to an https endpoint on an allowed push service host,
 * checked again here before each send, and never follows a redirect, so a
 * stored endpoint can't point it anywhere else. Endpoints work like bearer
 * tokens, so logs name a subscription by its ID only, and never hold a key or a
 * payload.
 *
 * @author mcawful
 */
@Component
public class PushSender {
	/**
	 * The most notifications claimed at once.
	 */
	static final int BATCH_SIZE = 50;

	/**
	 * How long to wait for a connection to a push service.
	 */
	static final Duration CONNECT_TIMEOUT = Duration.ofSeconds(5);

	/**
	 * How long one send may take, from the request to the end of the response's
	 * body.
	 */
	static final Duration REQUEST_TIMEOUT = Duration.ofSeconds(10);

	/**
	 * The most sends in flight at once in a batch, so a batch never opens more
	 * streams to one push service than it allows.
	 */
	static final int MAX_SENDS_AT_ONCE = 50;

	/**
	 * The longest a push service keeps a message for a browser that's offline.
	 */
	static final Duration TTL = Duration.ofHours(6);

	/**
	 * The pause after a 429 without a usable {@code Retry-After}.
	 */
	static final Duration DEFAULT_RETRY_AFTER = Duration.ofMinutes(1);

	/**
	 * The longest pause a {@code Retry-After} can ask for.
	 */
	static final Duration MAX_RETRY_AFTER = Duration.ofHours(1);

	/**
	 * How long a run keeps claiming batches. Sends still in flight
	 * {@link #REQUEST_TIMEOUT} after it are cut off, so a run holds the scheduler
	 * thread for at most the two together, plus its database writes.
	 */
	static final Duration RUN_BUDGET = Duration.ofSeconds(30);

	/**
	 * The push service hosts a subscription may use (D-014 rule 13), besides
	 * {@link #WNS_HOST}.
	 */
	private static final Set<String> HOSTS = Set.of("fcm.googleapis.com", "updates.push.services.mozilla.com",
			"web.push.apple.com");

	/**
	 * A Windows push service (WNS) host: one label under
	 * {@code notify.windows.com}.
	 */
	private static final Pattern WNS_HOST = Pattern.compile("[a-z0-9-]{1,63}\\.notify\\.windows\\.com");

	/**
	 * The {@link Logger}.
	 */
	private static final Logger LOGGER = LoggerFactory.getLogger(PushSender.class);

	/**
	 * The {@link PushRepository}.
	 */
	private final PushRepository pushRepository;

	/**
	 * The {@link VapidKeys}.
	 */
	private final VapidKeys vapidKeys;

	/**
	 * The {@link JsonMapper}, to write push messages.
	 */
	private final JsonMapper jsonMapper;

	/**
	 * The VAPID JWT's subject: the app's origin.
	 */
	private final String subject;

	/**
	 * The {@link HttpClient} for push services.
	 */
	private final HttpClient http;

	/**
	 * The {@link Clock}.
	 */
	private final Clock clock;

	/**
	 * Until when each rate-limited push service host gets nothing from this task.
	 */
	private final Map<String, Instant> pausedUntil = new ConcurrentHashMap<>();

	/**
	 * Creates the sender, with an {@link HttpClient} that never follows redirects
	 * and gives up connecting after {@link #CONNECT_TIMEOUT}.
	 *
	 * @param pushRepository the {@link PushRepository}
	 * @param vapidKeys      the {@link VapidKeys}
	 * @param jsonMapper     the {@link JsonMapper}
	 * @param origin         the app's public origin, the VAPID subject
	 */
	@Autowired
	public PushSender(PushRepository pushRepository, VapidKeys vapidKeys, JsonMapper jsonMapper,
			@Value("${con-fuzion.app.origin}") String origin) {
		this(pushRepository, vapidKeys, jsonMapper, origin, httpClient(), Clock.systemUTC());
	}

	/**
	 * Creates the sender with a given {@link HttpClient} and {@link Clock}, for
	 * tests.
	 *
	 * @param pushRepository the {@link PushRepository}
	 * @param vapidKeys      the {@link VapidKeys}
	 * @param jsonMapper     the {@link JsonMapper}
	 * @param origin         the app's public origin, the VAPID subject
	 * @param http           the {@link HttpClient}
	 * @param clock          the {@link Clock}
	 */
	PushSender(PushRepository pushRepository, VapidKeys vapidKeys, JsonMapper jsonMapper, String origin,
			HttpClient http, Clock clock) {
		this.pushRepository = pushRepository;
		this.vapidKeys = vapidKeys;
		this.jsonMapper = jsonMapper;
		this.subject = origin;
		this.http = http;
		this.clock = clock;
	}

	/**
	 * Builds the client for push services: it never follows a redirect, and gives
	 * up connecting after {@link #CONNECT_TIMEOUT}.
	 *
	 * @return the {@link HttpClient}
	 */
	static HttpClient httpClient() {
		return HttpClient.newBuilder().followRedirects(HttpClient.Redirect.NEVER).connectTimeout(CONNECT_TIMEOUT)
				.build();
	}

	/**
	 * Sends what's pending, a batch at a time, walking the queue once from the
	 * oldest row, until {@link #RUN_BUDGET} has passed or the thread is
	 * interrupted. Sends still in flight {@link #REQUEST_TIMEOUT} after the budget
	 * are cut off and their rows go back to {@code PENDING}. The next run starts
	 * from the oldest row again. It runs five seconds after the last run ended, or
	 * as {@code con-fuzion.push.send-interval} (an ISO-8601 duration) says. With no
	 * VAPID keys, push is off and it does nothing.
	 */
	@Scheduled(fixedDelayString = "${con-fuzion.push.send-interval:PT5S}", initialDelayString = "${con-fuzion.push.send-interval:PT5S}")
	public void run() {
		var keyPair = vapidKeys.keyPair();
		if (keyPair.isEmpty())
			return;
		var claimUntil = clock.instant().plus(RUN_BUDGET);
		var stopAt = claimUntil.plus(REQUEST_TIMEOUT);
		var afterId = 0L;
		List<Pending> rows;
		do {
			rows = pushRepository.claimPending(afterId, BATCH_SIZE);
			if (rows.isEmpty())
				return;
			sendBatch(keyPair.get(), rows, stopAt);
			afterId = rows.getLast().id();
		} while (rows.size() == BATCH_SIZE && !Thread.currentThread().isInterrupted()
				&& clock.instant().isBefore(claimUntil));
	}

	/**
	 * Sends a claimed batch, then marks the rows that weren't sent.
	 *
	 * @param keyPair the VAPID key pair
	 * @param rows    the claimed rows, already {@code SENT}
	 * @param stopAt  when sends still in flight are cut off
	 */
	private void sendBatch(VAPIDKeyPair keyPair, List<Pending> rows, Instant stopAt) {
		var userIds = rows.stream().filter(Pending::pushEnabled).map(Pending::userId).collect(Collectors.toSet());
		Map<UUID, List<Subscription>> subscriptions;
		try {
			subscriptions = pushRepository.findSubscriptions(userIds).stream()
					.collect(Collectors.groupingBy(Subscription::userId));
		} catch (RuntimeException e) {
			// Nothing was sent yet, so the whole batch can wait for the next run.
			uninterrupted(() -> pushRepository.markPushStatus(rows.stream().map(Pending::id).toList(), "PENDING"));
			throw e;
		}

		var sends = new ArrayList<List<Send>>();
		var failed = new ArrayList<Long>();
		var permits = new Semaphore(MAX_SENDS_AT_ONCE);
		try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
			for (var row : rows) {
				var message = message(row);
				var mine = row.pushEnabled() ? subscriptions.getOrDefault(row.userId(), List.of())
						: List.<Subscription>of();
				if (message == null || mine.isEmpty()) {
					failed.add(row.id());
					sends.add(List.of());
					continue;
				}
				var push = new Push(message, moment(row), stopAt, permits);
				sends.add(mine.stream().map(subscription -> new Send(subscription,
						executor.submit(() -> sendWhenFree(keyPair, subscription, push)))).toList());
			}
		}

		var heldBack = new ArrayList<Long>();
		var gone = new ArrayList<Long>();
		for (var i = 0; i < rows.size(); i++) {
			if (sends.get(i).isEmpty())
				continue;
			var outcomes = new ArrayList<Outcome>();
			for (var send : sends.get(i)) {
				var outcome = send.outcome();
				outcomes.add(outcome);
				if (outcome == Outcome.GONE)
					gone.add(send.subscription().id());
			}
			if (outcomes.contains(Outcome.ACCEPTED))
				continue;
			var onlyHeldBack = outcomes.contains(Outcome.DEFERRED)
					&& outcomes.stream().allMatch(o -> o == Outcome.DEFERRED || o == Outcome.GONE);
			(onlyHeldBack ? heldBack : failed).add(rows.get(i).id());
		}
		uninterrupted(() -> {
			pushRepository.markPushStatus(heldBack, "PENDING");
			pushRepository.markPushStatus(failed, "FAILED");
			pushRepository.deleteByIds(gone);
		});
		var sent = rows.size() - failed.size() - heldBack.size();
		// A paused push service puts the same rows back on every run, so that alone
		// isn't worth a line.
		if (sent > 0 || !failed.isEmpty() || !gone.isEmpty())
			LOGGER.info("Push batch: {} sent, {} failed, {} held back, {} dead subscriptions deleted", sent,
					failed.size(), heldBack.size(), gone.size());
	}

	/**
	 * Runs database writes with the thread's interrupt cleared, and restores it
	 * after. A batch interrupted at shutdown still has to put its rows back, and an
	 * interrupted virtual thread (the scheduler's) can't use its database
	 * connection.
	 *
	 * @param writes the writes
	 */
	private static void uninterrupted(Runnable writes) {
		var interrupted = Thread.interrupted();
		try {
			writes.run();
		} finally {
			if (interrupted)
				Thread.currentThread().interrupt();
		}
	}

	/**
	 * Returns when a notification stops being useful: an offer's deadline, or a
	 * reminder's start.
	 *
	 * @param row the notification
	 * @return the moment, or {@code null} for a type that has none
	 */
	private static Instant moment(Pending row) {
		return switch (row.type()) {
		case SPOT_OFFERED -> row.payload().offerExpiresAt();
		case EVENT_REMINDER -> row.payload().startsAt();
		default -> null;
		};
	}

	/**
	 * Waits for one of the batch's permits, then sends. A send that gets none
	 * before the run's end waits for the next run.
	 *
	 * @param keyPair      the VAPID key pair
	 * @param subscription the subscription
	 * @param push         what to send, and the batch's limits
	 * @return how it went
	 */
	private Outcome sendWhenFree(VAPIDKeyPair keyPair, Subscription subscription, Push push) {
		try {
			if (!push.permits().tryAcquire(Duration.between(clock.instant(), push.stopAt()).toNanos(),
					TimeUnit.NANOSECONDS))
				return Outcome.DEFERRED;
		} catch (InterruptedException e) {
			Thread.currentThread().interrupt();
			return Outcome.DEFERRED;
		}
		try {
			return send(keyPair, subscription, push);
		} finally {
			push.permits().release();
		}
	}

	/**
	 * Sends one notification to one subscription.
	 *
	 * @param keyPair      the VAPID key pair
	 * @param subscription the subscription
	 * @param push         what to send, and the batch's limits
	 * @return how it went
	 */
	private Outcome send(VAPIDKeyPair keyPair, Subscription subscription, Push push) {
		var host = allowedHost(subscription.endpoint());
		if (host == null) {
			LOGGER.warn("Push subscription {} isn't on an allowed push service, so nothing was sent",
					subscription.id());
			return Outcome.FAILED;
		}
		var now = clock.instant();
		var ttl = TTL;
		if (push.moment() != null) {
			var left = Duration.between(now, push.moment());
			if (!left.isPositive())
				return Outcome.FAILED;
			if (left.compareTo(ttl) < 0)
				ttl = left;
		}
		var paused = pausedUntil.get(host);
		if (paused != null && now.isBefore(paused))
			return Outcome.DEFERRED;
		var wait = Duration.between(now, push.stopAt());
		if (!wait.isPositive())
			return Outcome.DEFERRED;
		var cutOff = wait.compareTo(REQUEST_TIMEOUT) < 0;
		if (!cutOff)
			wait = REQUEST_TIMEOUT;

		HttpRequest request;
		try {
			var keys = new PushSubscription.Keys();
			keys.setP256dh(subscription.p256dh());
			keys.setAuth(subscription.auth());
			var target = new PushSubscription();
			target.setEndpoint(subscription.endpoint());
			target.setKeys(keys);
			request = StandardHttpClientRequestPreparer.getBuilder().pushSubscription(target).vapidJWTSubject(subject)
					.vapidJWTExpiresAfter(12, TimeUnit.HOURS).ttl(ttl.toSeconds(), TimeUnit.SECONDS)
					.pushMessage(push.message()).build(keyPair).toRequestBuilder().timeout(REQUEST_TIMEOUT).build();
		} catch (RuntimeException e) {
			// The exception's message can quote the keys, so only its type is logged.
			LOGGER.warn("Push subscription {} couldn't be encrypted for ({})", subscription.id(),
					e.getClass().getSimpleName());
			return Outcome.FAILED;
		}

		// HttpRequest.timeout stops at the response's headers, so a push service that
		// sends them and then stalls would hold a blocking send for ever: wait on the
		// whole exchange instead, and cancel it when the time is up.
		CompletableFuture<HttpResponse<Void>> exchange = null;
		try {
			exchange = http.sendAsync(request, BodyHandlers.discarding());
			var response = exchange.get(wait.toNanos(), TimeUnit.NANOSECONDS);
			var status = response.statusCode();
			if (status >= 200 && status < 300)
				return Outcome.ACCEPTED;
			if (status == 404 || status == 410)
				return Outcome.GONE;
			if (status == 429) {
				var answered = clock.instant();
				var until = answered
						.plus(retryAfter(response.headers().firstValue("Retry-After").orElse(null), answered));
				// Parallel sends to one host can all get a 429: log only when the pause grows.
				var previous = pausedUntil.get(host);
				pausedUntil.merge(host, until, (a, b) -> a.isAfter(b) ? a : b);
				if (previous == null || until.isAfter(previous))
					LOGGER.warn("Push service {} is rate limiting: paused until {}", host, until);
				return Outcome.DEFERRED;
			}
			LOGGER.warn("Push to subscription {} got HTTP {}", subscription.id(), status);
			return Outcome.FAILED;
		} catch (TimeoutException e) {
			exchange.cancel(true);
			// The run's end, rather than the send's own timeout: put the row back.
			if (cutOff)
				return Outcome.DEFERRED;
			LOGGER.warn("Push to subscription {} timed out", subscription.id());
			return Outcome.FAILED;
		} catch (ExecutionException e) {
			var cause = e.getCause() == null ? e : e.getCause();
			LOGGER.warn("Push to subscription {} failed ({})", subscription.id(), cause.getClass().getSimpleName());
			return Outcome.FAILED;
		} catch (RuntimeException e) {
			LOGGER.warn("Push to subscription {} failed ({})", subscription.id(), e.getClass().getSimpleName());
			return Outcome.FAILED;
		} catch (InterruptedException e) {
			// Shutting down: put the row back rather than lose it.
			if (exchange != null)
				exchange.cancel(true);
			Thread.currentThread().interrupt();
			return Outcome.DEFERRED;
		}
	}

	/**
	 * Writes a notification's push message: only its type, its event's public ID
	 * and the lock-screen text (D-014 rule 8), well under the 4 KB push limit.
	 *
	 * @param row the notification
	 * @return the UTF-8 JSON, or {@code null} when the row can't be read or written
	 */
	private byte[] message(Pending row) {
		if (row.type() == null) {
			LOGGER.warn("Notification {} can't be read, so it wasn't pushed", row.id());
			return null;
		}
		try {
			return jsonMapper
					.writeValueAsBytes(new Message(row.type(), row.eventId(), text(row.type(), row.payload())));
		} catch (RuntimeException e) {
			// Only the type: a message could quote the payload.
			LOGGER.warn("Notification {} couldn't be written as a push ({})", row.id(), e.getClass().getSimpleName());
			return null;
		}
	}

	/**
	 * Returns the lock-screen text for a notification: the event's title and what
	 * happened, never a location or anyone's name (D-014 rule 8), and never a
	 * moderator's reason or anything about a report's target (D-015).
	 *
	 * @param type    what happened
	 * @param payload what the notification says
	 * @return the text
	 */
	static String text(Type type, NotificationPayload payload) {
		var title = payload.eventTitle();
		return switch (type) {
		case SPOT_OFFERED -> "A spot opened up for you at " + title + ". Accept it before the offer runs out.";
		case SPOT_CONFIRMED -> "You're confirmed for " + title + ".";
		case EVENT_CHANGED -> payload.changes() == null || payload.changes().isEmpty() ? title + " was updated."
				: title + " has a new " + changes(payload.changes()) + ".";
		case EVENT_CANCELLED -> title + " was cancelled.";
		// Never a time left: a reminder can go out minutes before the start, and arrive
		// later than it was sent. Its TTL ends at the start, so "soon" stays true.
		case EVENT_REMINDER -> title + " starts soon.";
		case FRIEND_ACCEPTED -> "Someone accepted your friend invite.";
		case REPORT_RECEIVED -> "A new report is waiting in the moderation queue.";
		case REPORT_REVIEWED -> "We reviewed your report. Thank you for helping keep meetups safe.";
		case EVENT_HIDDEN -> title + " was hidden by the moderators. Open the app to see why.";
		// Never pushed: it's always written as inbox only (D-014 rule 12).
		case RSVP_REMOVED -> "You're no longer on the list for " + title + ".";
		};
	}

	/**
	 * Lists what changed, as in "start time, end time and location".
	 *
	 * @param changes the changes, at least one
	 * @return the list
	 */
	private static String changes(List<NotificationPayload.Change> changes) {
		var words = changes.stream().map(change -> switch (change) {
		case START -> "start time";
		case END -> "end time";
		case LOCATION -> "location";
		}).toList();
		if (words.size() == 1)
			return words.getFirst();
		return String.join(", ", words.subList(0, words.size() - 1)) + " and " + words.getLast();
	}

	/**
	 * Returns an endpoint's host when it's an https URL on an allowed push service
	 * (D-014 rule 13), with no user info and no port. This is the second check
	 * after the request pattern, in case that's ever loosened.
	 *
	 * @param endpoint the endpoint
	 * @return the host, or {@code null} when it isn't allowed
	 */
	static String allowedHost(String endpoint) {
		URI uri;
		try {
			uri = new URI(endpoint);
		} catch (URISyntaxException e) {
			return null;
		}
		var host = uri.getHost();
		if (!"https".equals(uri.getScheme()) || host == null || uri.getRawUserInfo() != null || uri.getPort() != -1)
			return null;
		host = host.toLowerCase(Locale.ROOT);
		return HOSTS.contains(host) || WNS_HOST.matcher(host).matches() ? host : null;
	}

	/**
	 * Reads a 429's {@code Retry-After}: seconds, or an HTTP date. A missing or
	 * unreadable one means {@link #DEFAULT_RETRY_AFTER}, and the result is kept
	 * between one second and {@link #MAX_RETRY_AFTER}.
	 *
	 * @param value the header, or {@code null}
	 * @param now   the current time, for a date
	 * @return how long to pause
	 */
	static Duration retryAfter(String value, Instant now) {
		var pause = DEFAULT_RETRY_AFTER;
		if (value != null) {
			try {
				pause = Duration.ofSeconds(Long.parseLong(value.strip()));
			} catch (NumberFormatException notSeconds) {
				try {
					pause = Duration.between(now,
							ZonedDateTime.parse(value.strip(), DateTimeFormatter.RFC_1123_DATE_TIME).toInstant());
				} catch (DateTimeParseException notADate) {
					// Keep the default.
				}
			}
		}
		if (pause.compareTo(Duration.ofSeconds(1)) < 0)
			return Duration.ofSeconds(1);
		return pause.compareTo(MAX_RETRY_AFTER) > 0 ? MAX_RETRY_AFTER : pause;
	}

	/**
	 * How one send went.
	 *
	 * @author mcawful
	 */
	enum Outcome {
		/**
		 * The push service took it.
		 */
		ACCEPTED,

		/**
		 * It wasn't sent, or was cut off, and can be tried again: the push service is
		 * rate limiting, the run ran out of time, or the task is shutting down.
		 */
		DEFERRED,

		/**
		 * The subscription is gone (404 or 410), so it's deleted.
		 */
		GONE,

		/**
		 * It wasn't sent, and won't be tried again.
		 */
		FAILED
	}

	/**
	 * A send in progress.
	 *
	 * @param subscription the subscription it goes to
	 * @param future       its outcome, once done
	 * @author mcawful
	 */
	private record Send(Subscription subscription, Future<Outcome> future) {
		/**
		 * Returns the outcome of a finished send. A send that threw counts as failed.
		 *
		 * @return the outcome
		 */
		Outcome outcome() {
			return future.state() == Future.State.SUCCESS ? future.resultNow() : Outcome.FAILED;
		}
	}

	/**
	 * What one row's sends carry, and the batch's limits.
	 *
	 * @param message the push message
	 * @param moment  when the push stops being useful, or {@code null}
	 * @param stopAt  when sends still in flight are cut off
	 * @param permits the batch's sends at once
	 * @author mcawful
	 */
	private record Push(byte[] message, Instant moment, Instant stopAt, Semaphore permits) {
	}

	/**
	 * The push message a browser receives.
	 *
	 * @param type    what happened
	 * @param eventId the event's public ID, left out for {@code FRIEND_ACCEPTED}
	 * @param text    the lock-screen text
	 * @author mcawful
	 */
	@JsonInclude(JsonInclude.Include.NON_NULL)
	record Message(Type type, UUID eventId, String text) {
	}
}
