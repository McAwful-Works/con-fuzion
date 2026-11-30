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
package app.confuzion.backend.model.record;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

import com.fasterxml.jackson.annotation.JsonProperty;

import app.confuzion.backend.model.ResponseBodyObject;
import io.swagger.v3.oas.annotations.media.Schema;
import io.swagger.v3.oas.annotations.media.Schema.RequiredMode;

/**
 * An event as the viewer may see it (D-012, D-013). The location is withheld
 * from everyone but the host and confirmed attendees when it is
 * {@link LocationVisibility#CONFIRMED}, and only the host gets the audience.
 *
 * @param id                   the event's public ID, used in URLs
 * @param host                 the host's public profile
 * @param title                the title
 * @param description          the description as plain text, or {@code null}
 * @param location             where the event is, or {@code null} when
 *                             {@code locationHidden}
 * @param locationHidden       whether the location is withheld from this viewer
 * @param locationVisibility   who may see the location
 * @param tag                  a short label such as {@code Panel}, or
 *                             {@code null}
 * @param startsAt             when the event starts
 * @param endsAt               when it ends, or {@code null} when open-ended
 * @param timeZone             the IANA time zone the host shows times in
 * @param signupOpensAt        when sign-up opens, or {@code null} when it opens
 *                             as soon as the event is published
 * @param capacity             the headcount, the host included, or {@code null}
 *                             for unlimited
 * @param spotsLeft            {@code capacity - confirmed_count}, never below
 *                             0, or {@code null} for unlimited
 * @param confirmWindowMinutes how long an offered spot is held, in minutes
 * @param status               whether the event is on or cancelled
 * @param isHost               whether the viewer is the host
 * @param myStatus             where the viewer stands on the event
 * @param audience             who the event is for: the host's entries, or
 *                             {@code null} for every other viewer
 * @param visibleBecause       the viewer's own reasons for seeing the event
 *                             (D-017): {@code null} for the host, and empty
 *                             when they see it only through an active RSVP or
 *                             as a moderator
 * @param hiddenReason         for the host and for a moderator reviewing the
 *                             event, the moderator's reason while it is hidden
 *                             (D-015 rule 10), and {@code null} otherwise
 * @author mcawful
 */
public record EventResponse(@Schema(requiredMode = RequiredMode.REQUIRED) UUID id,
		@Schema(requiredMode = RequiredMode.REQUIRED) PersonResponse host,
		@Schema(requiredMode = RequiredMode.REQUIRED, example = "Cosplay photo walk") String title,
		@Schema(requiredMode = RequiredMode.REQUIRED, nullable = true) String description,
		@Schema(requiredMode = RequiredMode.REQUIRED, nullable = true, example = "Hall B fountain", description = "Null when locationHidden: the location is CONFIRMED-only and the viewer is neither the host nor confirmed.") String location,
		@Schema(requiredMode = RequiredMode.REQUIRED) boolean locationHidden,
		@Schema(requiredMode = RequiredMode.REQUIRED) LocationVisibility locationVisibility,
		@Schema(requiredMode = RequiredMode.REQUIRED, nullable = true, example = "Photoshoot") String tag,
		@Schema(requiredMode = RequiredMode.REQUIRED) Instant startsAt,
		@Schema(requiredMode = RequiredMode.REQUIRED, nullable = true) Instant endsAt,
		@Schema(requiredMode = RequiredMode.REQUIRED, example = "America/Chicago") String timeZone,
		@Schema(requiredMode = RequiredMode.REQUIRED, nullable = true) Instant signupOpensAt,
		@Schema(requiredMode = RequiredMode.REQUIRED, nullable = true, minimum = "2", maximum = "10000", description = "The headcount, the host included. Null for unlimited.") Integer capacity,
		@Schema(requiredMode = RequiredMode.REQUIRED, nullable = true, minimum = "0", description = "capacity - confirmed, never below 0. Null for unlimited. May be up to a second old, as in GET /api/events/{eventId}/spots.") Integer spotsLeft,
		@Schema(requiredMode = RequiredMode.REQUIRED, minimum = "10", maximum = "1440", description = "How many minutes a freed spot is held for the next person in line to accept (D-014).") int confirmWindowMinutes,
		@Schema(requiredMode = RequiredMode.REQUIRED) Status status,
		@JsonProperty("isHost") @Schema(name = "isHost", requiredMode = RequiredMode.REQUIRED) boolean isHost,
		@Schema(requiredMode = RequiredMode.REQUIRED, description = "Where the viewer stands. CONFIRMED for the host. The waitlist position and an offer's deadline are in GET /api/events/{eventId}/spots.") MyStatus myStatus,
		@Schema(requiredMode = RequiredMode.REQUIRED, nullable = true, description = "Only the host gets this; it is null for everyone else.") List<AudienceEntry> audience,
		@Schema(requiredMode = RequiredMode.REQUIRED, nullable = true, description = "The viewer's own reasons for seeing the event (D-017): each server in its audience where both the viewer and the host are discoverable now, FRIEND when it is open to the host's friends and the viewer is one, and INVITED for a circle or a personal invite (never which). Null for the host. Empty when the viewer sees it only through an active RSVP or as a moderator.") List<VisibleReason> visibleBecause,
		@Schema(requiredMode = RequiredMode.REQUIRED, nullable = true, maxLength = 500, description = "Set only while moderators have hidden the event: their reason, as plain text. The host gets it, and so does a moderator or admin reviewing the event with GET /api/events/{eventId}. Nobody else can see a hidden event (D-015). Null otherwise.") String hiddenReason)
		implements ResponseBodyObject {
	/**
	 * Who may see an event's location.
	 *
	 * @author mcawful
	 */
	public enum LocationVisibility {
		/**
		 * Everyone who can see the event.
		 */
		VIEWERS,

		/**
		 * The host and, from M3, confirmed attendees.
		 */
		CONFIRMED
	}

	/**
	 * Whether an event is on.
	 *
	 * @author mcawful
	 */
	public enum Status {
		/**
		 * The event is on.
		 */
		PUBLISHED,

		/**
		 * The host cancelled it. Only the host still sees it.
		 */
		CANCELLED
	}

	/**
	 * The kind of an audience entry.
	 *
	 * @author mcawful
	 */
	public enum AudienceType {
		/**
		 * People who are discoverable in a Discord server where the host is
		 * discoverable too.
		 */
		GUILD,

		/**
		 * The host's in-app friends.
		 */
		FRIENDS,

		/**
		 * The members of one of the host's circles.
		 */
		CIRCLE,

		/**
		 * One person the host can pick.
		 */
		USER
	}

	/**
	 * Why a viewer who isn't the host can see an event (D-017).
	 *
	 * @author mcawful
	 */
	public enum ReasonType {
		/**
		 * A server in the audience where both the viewer and the host are discoverable
		 * now.
		 */
		GUILD,

		/**
		 * The event is open to the host's friends, and the viewer is one.
		 */
		FRIEND,

		/**
		 * The viewer is in one of the event's circles or was invited personally. It
		 * never says which, or which circle.
		 */
		INVITED
	}

	/**
	 * One of the viewer's reasons for seeing an event.
	 *
	 * @param type      the kind of reason
	 * @param guildName the server's name, for {@code GUILD}, and {@code null}
	 *                  otherwise
	 * @author mcawful
	 */
	public record VisibleReason(@Schema(requiredMode = RequiredMode.REQUIRED) ReasonType type,
			@Schema(requiredMode = RequiredMode.REQUIRED, nullable = true, example = "Example Con Community", description = "The server's name, for GUILD. Null otherwise.") String guildName) {
	}

	/**
	 * One audience entry, as the host sees it. Exactly the field that matches
	 * {@code type} is set; a {@code FRIENDS} entry has none.
	 *
	 * @param type     the kind of entry
	 * @param guildId  the Discord server ID, for {@code GUILD}
	 * @param circleId the circle's public ID, for {@code CIRCLE}
	 * @param userId   the person's user ID, for {@code USER}
	 * @param label    the server name, circle name or person's display name, or
	 *                 {@code null} for {@code FRIENDS}, or for a server where the
	 *                 host is no longer discoverable, so the entry reaches no one
	 * @author mcawful
	 */
	@Schema(name = "AudienceEntryResponse")
	public record AudienceEntry(@Schema(requiredMode = RequiredMode.REQUIRED) AudienceType type,
			@Schema(requiredMode = RequiredMode.REQUIRED, nullable = true, pattern = GuildResponse.SNOWFLAKE_PATTERN, example = "81384788765712384") String guildId,
			@Schema(requiredMode = RequiredMode.REQUIRED, nullable = true) UUID circleId,
			@Schema(requiredMode = RequiredMode.REQUIRED, nullable = true) UUID userId,
			@Schema(requiredMode = RequiredMode.REQUIRED, nullable = true, example = "Example Con Community", description = "The server, circle or person name. Null for FRIENDS, and for a server where the host is no longer discoverable, which then reaches no one.") String label) {
	}
}
