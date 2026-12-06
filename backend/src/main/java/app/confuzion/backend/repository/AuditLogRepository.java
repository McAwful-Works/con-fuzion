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
package app.confuzion.backend.repository;

import java.util.List;
import java.util.UUID;

import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import app.confuzion.backend.model.record.AuditDetails;
import app.confuzion.backend.model.record.AuditEntryResponse;
import app.confuzion.backend.model.record.AuditEntryResponse.Action;
import app.confuzion.backend.model.record.AuditEntryResponse.TargetType;
import tools.jackson.databind.json.JsonMapper;

/**
 * Native SQL for the insert-only audit log (plan B12, D-015). Every moderator
 * and admin action, refused sign-in, role change and session purge writes its
 * row through {@link #insert}, in the same transaction as the change it
 * records, so a change that rolls back leaves no row and a row never lacks its
 * change. The database refuses every {@code UPDATE}, {@code DELETE} and
 * {@code TRUNCATE}, so there is no other write path.
 *
 * @author mcawful
 */
@Repository
public class AuditLogRepository {
	/**
	 * The {@link JdbcClient}.
	 */
	private final JdbcClient jdbc;

	/**
	 * The {@link JsonMapper}, to store details.
	 */
	private final JsonMapper jsonMapper;

	/**
	 * Creates the repository.
	 *
	 * @param jdbc       the {@link JdbcClient}
	 * @param jsonMapper the {@link JsonMapper}
	 */
	public AuditLogRepository(JdbcClient jdbc, JsonMapper jsonMapper) {
		this.jdbc = jdbc;
		this.jsonMapper = jsonMapper;
	}

	/**
	 * Appends a row to the audit log. The IDs are stored as plain values, with no
	 * foreign keys, so the row outlives the accounts, events and reports it names.
	 *
	 * @param actorId    the moderator or admin who acted, or {@code null} for the
	 *                   system
	 * @param action     what happened
	 * @param targetType what it happened to
	 * @param targetId   the target's ID: a user ID or event public ID, a report ID
	 *                   or a Discord ID, as text
	 * @param details    the action's own fields, with only those set (D-015), or
	 *                   {@code null} for an action that has none
	 * @return the new row's ID
	 */
	public long insert(UUID actorId, Action action, TargetType targetType, String targetId, AuditDetails details) {
		return jdbc.sql("""
				INSERT INTO audit_log (actor_id, action, target_type, target_id, details)
				VALUES (:actorId, :action, :targetType, :targetId, CAST(:details AS jsonb))
				RETURNING id""").param("actorId", actorId).param("action", action.name())
				.param("targetType", targetType.name()).param("targetId", targetId)
				.param("details", details == null ? "{}" : jsonMapper.writeValueAsString(details)).query(Long.class)
				.single();
	}

	/**
	 * Returns whether a {@code SIGN_IN_REFUSED} row for this Discord ID and cause
	 * was written in the last hour, by the database's clock (D-015 rule 5). It
	 * first takes a transaction-scoped advisory lock on the ID and cause, held
	 * until the caller's transaction ends, so two refusals at once check and insert
	 * one after the other; without a transaction the lock would end with the
	 * statement, so it refuses to run outside one. The check is its own statement,
	 * so it sees a row that another refusal committed while this one waited.
	 *
	 * @param discordId the Discord user ID
	 * @param cause     {@link Action#ACCOUNT_BANNED} or
	 *                  {@link Action#USER_SUSPENDED}
	 * @return {@code true} when there is such a row
	 */
	@Transactional(propagation = Propagation.MANDATORY)
	public boolean lockRecentSignInRefusal(long discordId, Action cause) {
		var targetId = Long.toString(discordId);
		jdbc.sql("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))")
				.param("key", "SIGN_IN_REFUSED:" + targetId + ":" + cause.name()).query().listOfRows();
		return jdbc.sql("""
				SELECT EXISTS (SELECT 1 FROM audit_log WHERE action = 'SIGN_IN_REFUSED'
					AND target_type = 'DISCORD_ACCOUNT' AND target_id = :targetId AND details ->> 'cause' = :cause
					AND created_at > now() - interval '1 hour')""").param("targetId", targetId)
				.param("cause", cause.name()).query(Boolean.class).single();
	}

	/**
	 * Returns a page of the log, newest first. This is the only read of the log.
	 * <p>
	 * A row about a report ({@code REPORT_RESOLVED}) is left out when the report is
	 * about the viewer or an event they host, by the report pages' own rule
	 * ({@link ReportRepository#NOT_ABOUT_VIEWER}), so the reported user never
	 * learns of it (D-015). A row whose report can't be found is left out too. The
	 * rows are left out before the limit, so a page is full unless it's the last.
	 *
	 * @param viewer   the admin reading the log
	 * @param beforeId return only rows older than this ID, or {@code null} for the
	 *                 newest
	 * @param limit    the most rows to return
	 * @return the rows
	 */
	public List<AuditEntryResponse> findPage(UUID viewer, Long beforeId, int limit) {
		// The CASE keeps the cast away from the other targets' IDs, which aren't
		// numbers: Postgres may evaluate an OR's arms in either order.
		return jdbc.sql("""
				SELECT a.id, a.actor_id, a.action, a.target_type, a.target_id, a.details, a.created_at
				FROM audit_log a
				WHERE (CAST(:beforeId AS bigint) IS NULL OR a.id < :beforeId)
					AND (a.target_type <> 'REPORT' OR EXISTS (SELECT 1 FROM report r
						WHERE r.id = CASE WHEN a.target_type = 'REPORT' THEN CAST(a.target_id AS bigint) END
						AND\s""" + ReportRepository.NOT_ABOUT_VIEWER + """
				))
				ORDER BY a.id DESC LIMIT :limit""").param("viewer", viewer).param("beforeId", beforeId)
				.param("limit", limit)
				.query((rs, row) -> new AuditEntryResponse(rs.getLong("id"), rs.getObject("actor_id", UUID.class),
						Action.valueOf(rs.getString("action")), TargetType.valueOf(rs.getString("target_type")),
						rs.getString("target_id"), jsonMapper.readValue(rs.getString("details"), AuditDetails.class),
						rs.getTimestamp("created_at").toInstant()))
				.list();
	}
}
