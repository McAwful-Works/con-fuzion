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

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.NoSuchElementException;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;

import app.confuzion.backend.Race;
import app.confuzion.backend.TestcontainersConfiguration;
import app.confuzion.backend.model.record.AuditEntryResponse.Action;
import app.confuzion.backend.model.record.DiscordGuild;
import app.confuzion.backend.model.record.DiscordUser;
import app.confuzion.backend.model.record.UpdateGuildsRequest;

/**
 * Tests the login upsert and guild sync in {@link UserService} against
 * Postgres: inserts, updates and deletes, the kept {@code discoverable} choice
 * (also when it changes during the sync), and keeping the last known servers
 * when Discord returned none, and the hourly {@code SIGN_IN_REFUSED} row of a
 * refused sign-in.
 *
 * @author mcawful
 */
@Tag("integration")
@SpringBootTest
@Import(TestcontainersConfiguration.class)
class UserServiceIntegrationTest {
	/**
	 * The details of a {@code SIGN_IN_REFUSED} row for a ban, as Postgres prints
	 * them.
	 */
	private static final String BANNED = "{\"cause\": \"ACCOUNT_BANNED\"}";

	/**
	 * The {@link UserService}.
	 */
	@Autowired
	private UserService userService;

	/**
	 * The {@link JdbcTemplate}.
	 */
	@Autowired
	private JdbcTemplate jdbcTemplate;

	/**
	 * The {@link TransactionTemplate}, to hold a transaction open.
	 */
	@Autowired
	private TransactionTemplate transactionTemplate;

	/**
	 * Tests that the first login creates the user and later ones refresh the
	 * profile without creating another row.
	 */
	@Test
	void firstLoginCreatesUserAndLaterLoginsUpdateIt() {
		var first = userService.recordLogin(user("500000000000000001", "before", true), List.of());
		var again = userService.recordLogin(new DiscordUser("500000000000000001", "after", "After", "a_hash", null),
				List.of());

		assertThat(first.firstLogin()).isTrue();
		assertThat(again.firstLogin()).isFalse();
		assertThat(again.userId()).isEqualTo(first.userId());
		var row = jdbcTemplate.queryForMap(
				"SELECT username, global_name, avatar_hash, mfa_enabled FROM app_user WHERE id = ?", first.userId());
		assertThat(row).containsEntry("username", "after").containsEntry("global_name", "After")
				.containsEntry("avatar_hash", "a_hash").containsEntry("mfa_enabled", false);
	}

	/**
	 * Tests the sync: new servers are inserted not discoverable, known ones get
	 * their new name and icon and keep the user's choice, and left ones are
	 * deleted.
	 */
	@Test
	void syncInsertsUpdatesAndDeletes() {
		var userId = userService
				.recordLogin(user("500000000000000002", "syncer", false),
						List.of(guild("600000000000000001", "Kept", "old"), guild("600000000000000002", "Left", null)))
				.userId();
		assertThat(guilds(userId)).containsOnlyKeys(600000000000000001L, 600000000000000002L);
		assertThat(guilds(userId).values()).allSatisfy(row -> assertThat(row.get("discoverable")).isEqualTo(false));
		jdbcTemplate.update("UPDATE user_guild SET discoverable = true WHERE user_id = ? AND guild_id = ?", userId,
				600000000000000001L);

		userService.recordLogin(user("500000000000000002", "syncer", false),
				List.of(guild("600000000000000001", "Renamed", "new"), guild("600000000000000003", "Joined", null)));

		var guilds = guilds(userId);
		assertThat(guilds).containsOnlyKeys(600000000000000001L, 600000000000000003L);
		assertThat(guilds.get(600000000000000001L)).containsEntry("guild_name", "Renamed")
				.containsEntry("icon_hash", "new").containsEntry("discoverable", true);
		assertThat(guilds.get(600000000000000003L)).containsEntry("guild_name", "Joined").containsEntry("discoverable",
				false);
	}

	/**
	 * Tests that a login without a server list keeps the last known one, and an
	 * empty list removes them all.
	 */
	@Test
	void missingGuildListKeepsLastKnown() {
		var userId = userService.recordLogin(user("500000000000000003", "keeper", false),
				List.of(guild("600000000000000004", "Known", null))).userId();

		userService.recordLogin(user("500000000000000003", "keeper", false), null);
		assertThat(guilds(userId)).containsOnlyKeys(600000000000000004L);

		userService.recordLogin(user("500000000000000003", "keeper", false), List.of());
		assertThat(guilds(userId)).isEmpty();
	}

	/**
	 * Tests that a choice made while a sign-in syncs the servers stands, and that
	 * the sync still refreshes the rows: turning servers off or on, one or several
	 * at once, whichever of the two commits first.
	 */
	@Test
	void aChoiceMadeDuringASignInStands() throws Exception {
		var user = user("500000000000000004", "chooser", false);
		var ids = List.of("600000000000000005", "600000000000000006");
		var userId = userService.recordLogin(user, servers(ids, "Old")).userId();
		for (var signInFirst : List.of(true, false))
			for (var several : List.of(true, false))
				for (var choice : List.of(false, true)) {
					var name = "sign-in first %s, several %s, choice %s".formatted(signInFirst, several, choice);
					jdbcTemplate.update("UPDATE user_guild SET discoverable = ?, guild_name = 'Old' WHERE user_id = ?",
							!choice, userId);
					Runnable signIn = () -> userService.recordLogin(user, servers(ids, "New"));
					Runnable choose = several ? () -> choose(userId, ids, choice)
							: () -> userService.updateGuild(userId, ids.getFirst(), choice);

					var thrown = new Race(jdbcTemplate, transactionTemplate).run(signInFirst ? signIn : choose,
							signInFirst ? choose : signIn);

					assertThat(thrown).as(name).isNull();
					var rows = guilds(userId).values();
					assertThat(rows).as(name).extracting(row -> row.get("guild_name")).containsOnly("New");
					var chosen = several ? rows : List.of(guilds(userId).get(Long.parseLong(ids.getFirst())));
					assertThat(chosen).as(name).extracting(row -> row.get("discoverable")).containsOnly(choice);
				}
	}

	/**
	 * Tests that a sign-in writes only what it changed: a {@code discoverable} that
	 * changed after the sign-in read the row, without taking the user's row lock,
	 * stands.
	 */
	@Test
	void aSignInNeverWritesDiscoverable() throws Exception {
		var user = user("500000000000000006", "writer", false);
		var ids = List.of("600000000000000010", "600000000000000011");
		var userId = userService.recordLogin(user, servers(ids, "Old")).userId();
		for (var choice : List.of(true, false)) {
			jdbcTemplate.update("UPDATE user_guild SET discoverable = ?, guild_name = 'Old' WHERE user_id = ?", !choice,
					userId);

			var thrown = new Race(jdbcTemplate, transactionTemplate)
					.run(() -> userService.recordLogin(user, servers(ids, "New")), () -> jdbcTemplate
							.update("UPDATE user_guild SET discoverable = ? WHERE user_id = ?", choice, userId));

			assertThat(thrown).as("%s", choice).isNull();
			var rows = guilds(userId).values();
			assertThat(rows).as("%s", choice).extracting(row -> row.get("guild_name")).containsOnly("New");
			assertThat(rows).as("%s", choice).extracting(row -> row.get("discoverable")).containsOnly(choice);
		}
	}

	/**
	 * Tests a choice racing a sign-in that drops the one or the first of the chosen
	 * servers, whichever commits first: after the sign-in, the choice is a
	 * not-found that changes nothing, and before it, the choice stands on the
	 * server that stays. Neither fails otherwise.
	 */
	@Test
	void aChoiceRacingASignInThatDropsTheServer() throws Exception {
		var user = user("500000000000000007", "leaver", false);
		var ids = List.of("600000000000000012", "600000000000000013");
		for (var signInFirst : List.of(true, false))
			for (var several : List.of(true, false)) {
				var name = "sign-in first %s, several %s".formatted(signInFirst, several);
				var userId = userService.recordLogin(user, servers(ids, "Con")).userId();
				jdbcTemplate.update("UPDATE user_guild SET discoverable = true WHERE user_id = ?", userId);
				Runnable signIn = () -> userService.recordLogin(user, servers(ids.subList(1, 2), "Con"));
				Runnable choose = several ? () -> choose(userId, ids, false)
						: () -> userService.updateGuild(userId, ids.getFirst(), false);

				var thrown = new Race(jdbcTemplate, transactionTemplate).run(signInFirst ? signIn : choose,
						signInFirst ? choose : signIn);

				if (signInFirst)
					assertThat(thrown).as(name).isInstanceOf(NoSuchElementException.class);
				else
					assertThat(thrown).as(name).isNull();
				var left = Long.parseLong(ids.getLast());
				assertThat(guilds(userId)).as(name).containsOnlyKeys(left);
				assertThat(guilds(userId).get(left)).as(name).containsEntry("discoverable", signInFirst || !several);
			}
	}

	/**
	 * Tests that choosing for several servers can't deadlock with a sign-in, which
	 * updates the kept servers in name order and then deletes the dropped ones. The
	 * sign-in is held halfway, after it updated server A and before it reaches C,
	 * which it updates or deletes, while the choice names both. Run with the names
	 * both ways round, so without the lock one of the two reaches C first.
	 */
	@Test
	void aChoiceOfSeveralServersCannotDeadlockWithASignIn() throws Exception {
		var user = user("500000000000000005", "orderly", false);
		var ids = List.of("600000000000000007", "600000000000000008", "600000000000000009");
		for (var dropsC : List.of(false, true))
			for (var names : List.of(List.of("A", "B", "C"), List.of("C", "B", "A"))) {
				var name = "%s, drops C %s".formatted(names, dropsC);
				var before = new ArrayList<DiscordGuild>();
				var after = new ArrayList<DiscordGuild>();
				for (var i = 0; i < ids.size(); i++) {
					before.add(guild(ids.get(i), names.get(i), null));
					if (!(dropsC && names.get(i).equals("C")))
						after.add(guild(ids.get(i), names.get(i), "new"));
				}
				userService.recordLogin(user, List.of());
				var userId = userService.recordLogin(user, before).userId();
				jdbcTemplate.update("UPDATE user_guild SET discoverable = true WHERE user_id = ?", userId);
				var locked = new CountDownLatch(1);
				var release = new CountDownLatch(1);

				try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
					var middle = executor.submit(() -> transactionTemplate.execute(tx -> {
						jdbcTemplate.queryForList(
								"SELECT guild_id FROM user_guild WHERE user_id = ? AND guild_name = 'B' FOR UPDATE",
								userId);
						locked.countDown();
						try {
							return release.await(120, TimeUnit.SECONDS);
						} catch (InterruptedException e) {
							throw new IllegalStateException(e);
						}
					}));
					try {
						assertThat(locked.await(60, TimeUnit.SECONDS)).isTrue();
						var signIn = executor.submit(() -> userService.recordLogin(user, after));
						awaitLockWaiters(1);
						var choice = executor
								.submit(() -> choose(userId, List.of(ids.getFirst(), ids.getLast()), false));
						awaitLockWaiters(2);
						release.countDown();
						assertThat(middle.get(60, TimeUnit.SECONDS)).isTrue();
						signIn.get(60, TimeUnit.SECONDS);
						if (dropsC)
							assertThatThrownBy(() -> choice.get(60, TimeUnit.SECONDS)).as(name)
									.hasCauseInstanceOf(NoSuchElementException.class);
						else
							choice.get(60, TimeUnit.SECONDS);
					} finally {
						release.countDown();
					}
				}

				var rows = guilds(userId).values();
				assertThat(rows).as(name).hasSize(after.size()).extracting(row -> row.get("icon_hash"))
						.containsOnly("new");
				assertThat(rows).as(name).filteredOn(row -> !row.get("guild_name").equals("B"))
						.extracting(row -> row.get("discoverable")).containsOnly(dropsC);
			}
	}

	/**
	 * Tests that a refused sign-in writes {@code SIGN_IN_REFUSED} only when the
	 * Discord ID has no row with the same cause from the last hour (D-015 rule 5),
	 * and is refused every time: a repeat writes nothing, a row older than an hour
	 * doesn't count, and a ban after a suspension writes its own row.
	 */
	@Test
	void aRefusalWritesOneRowPerCausePerHour() {
		var banned = "500000000000000010";
		jdbcTemplate.update("INSERT INTO banned_account (discord_id, reason) VALUES (?, 'Spam')",
				Long.parseLong(banned));
		assertThat(userService.signInRefusal(Long.parseLong(banned))).contains(Action.ACCOUNT_BANNED);
		assertThat(userService.signInRefusal(Long.parseLong(banned))).contains(Action.ACCOUNT_BANNED);
		assertThat(refusals(banned)).containsExactly(BANNED);

		var returning = "500000000000000011";
		jdbcTemplate.update("INSERT INTO banned_account (discord_id, reason) VALUES (?, 'Spam')",
				Long.parseLong(returning));
		insertRefusal(returning, "59 minutes");
		assertThat(userService.signInRefusal(Long.parseLong(returning))).contains(Action.ACCOUNT_BANNED);
		assertThat(refusals(returning)).hasSize(1);
		var late = "500000000000000012";
		jdbcTemplate.update("INSERT INTO banned_account (discord_id, reason) VALUES (?, 'Spam')", Long.parseLong(late));
		insertRefusal(late, "61 minutes");
		assertThat(userService.signInRefusal(Long.parseLong(late))).contains(Action.ACCOUNT_BANNED);
		assertThat(refusals(late)).containsExactly(BANNED, BANNED);

		var suspended = "500000000000000013";
		userService.recordLogin(user(suspended, "suspended", false), List.of());
		jdbcTemplate.update("UPDATE app_user SET suspended_until = now() + interval '1 day' WHERE discord_id = ?",
				Long.parseLong(suspended));
		assertThat(userService.signInRefusal(Long.parseLong(suspended))).contains(Action.USER_SUSPENDED);
		assertThat(userService.signInRefusal(Long.parseLong(suspended))).contains(Action.USER_SUSPENDED);
		jdbcTemplate.update("INSERT INTO banned_account (discord_id, reason) VALUES (?, 'Spam')",
				Long.parseLong(suspended));
		assertThat(userService.signInRefusal(Long.parseLong(suspended))).contains(Action.ACCOUNT_BANNED);
		assertThat(userService.signInRefusal(Long.parseLong(suspended))).contains(Action.ACCOUNT_BANNED);
		assertThat(refusals(suspended)).containsExactly("{\"cause\": \"USER_SUSPENDED\"}", BANNED);
	}

	/**
	 * Tests that two refusals of one Discord ID at the same moment write one row:
	 * the second waits for the first's advisory lock, then sees its committed row.
	 * Both are refused.
	 */
	@Test
	void twoRefusalsAtOnceWriteOneRow() throws Exception {
		var banned = "500000000000000014";
		jdbcTemplate.update("INSERT INTO banned_account (discord_id, reason) VALUES (?, 'Spam')",
				Long.parseLong(banned));
		var results = Collections.synchronizedList(new ArrayList<Optional<Action>>());

		var thrown = new Race(jdbcTemplate, transactionTemplate).run(
				() -> results.add(userService.signInRefusal(Long.parseLong(banned))),
				() -> results.add(userService.signInRefusal(Long.parseLong(banned))));

		assertThat(thrown).isNull();
		assertThat(results).containsOnly(Optional.of(Action.ACCOUNT_BANNED)).hasSize(2);
		assertThat(refusals(banned)).containsExactly(BANNED);
	}

	/**
	 * Writes a {@code SIGN_IN_REFUSED} row for a ban, dated some time ago.
	 *
	 * @param discordId the Discord ID
	 * @param age       how long ago, as a Postgres interval
	 */
	private void insertRefusal(String discordId, String age) {
		jdbcTemplate.update("""
				INSERT INTO audit_log (action, target_type, target_id, details, created_at)
				VALUES ('SIGN_IN_REFUSED', 'DISCORD_ACCOUNT', ?, CAST(? AS jsonb), now() - CAST(? AS interval))""",
				discordId, BANNED, age);
	}

	/**
	 * Returns the details of a Discord ID's {@code SIGN_IN_REFUSED} rows, oldest
	 * first.
	 *
	 * @param discordId the Discord ID
	 * @return the details, as text
	 */
	private List<String> refusals(String discordId) {
		return jdbcTemplate.queryForList(
				"SELECT details::text FROM audit_log WHERE action = 'SIGN_IN_REFUSED' AND target_id = ? ORDER BY id",
				String.class, discordId);
	}

	/**
	 * Sets the same choice for several servers in one request.
	 *
	 * @param userId       the user
	 * @param ids          the servers
	 * @param discoverable the choice
	 */
	private void choose(UUID userId, List<String> ids, boolean discoverable) {
		userService.updateGuilds(userId, new UpdateGuildsRequest(
				ids.stream().map(id -> new UpdateGuildsRequest.GuildUpdate(id, discoverable)).toList()));
	}

	/**
	 * Waits until this many other sessions wait for a lock on a server row or on a
	 * user's row.
	 *
	 * @param waiters the number of waiters
	 */
	private void awaitLockWaiters(int waiters) throws InterruptedException {
		var deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(60);
		while (jdbcTemplate.queryForObject(
				"""
						SELECT count(*) FROM pg_stat_activity WHERE datname = current_database()
							AND wait_event_type = 'Lock' AND (query ILIKE 'update user_guild%' OR query ILIKE '%FROM app_user%')""",
				Long.class) < waiters) {
			assertThat(System.nanoTime()).as("lock waiters").isLessThan(deadline);
			Thread.sleep(10);
		}
	}

	/**
	 * Builds Discord guilds that share a name.
	 *
	 * @param ids  the IDs
	 * @param name the name
	 * @return the guilds
	 */
	private static List<DiscordGuild> servers(List<String> ids, String name) {
		return ids.stream().map(id -> guild(id, name, null)).toList();
	}

	/**
	 * Builds a Discord user.
	 *
	 * @param id       the Discord ID
	 * @param username the username
	 * @param mfa      the MFA flag
	 * @return the {@link DiscordUser}
	 */
	private static DiscordUser user(String id, String username, boolean mfa) {
		return new DiscordUser(id, username, null, null, mfa);
	}

	/**
	 * Builds a Discord guild.
	 *
	 * @param id   the ID
	 * @param name the name
	 * @param icon the icon hash
	 * @return the {@link DiscordGuild}
	 */
	private static DiscordGuild guild(String id, String name, String icon) {
		return new DiscordGuild(id, name, icon);
	}

	/**
	 * Returns a user's server rows by server ID.
	 *
	 * @param userId the user ID
	 * @return the rows
	 */
	private Map<Long, Map<String, Object>> guilds(UUID userId) {
		var rows = new java.util.HashMap<Long, Map<String, Object>>();
		jdbcTemplate.queryForList("SELECT * FROM user_guild WHERE user_id = ?", userId)
				.forEach(row -> rows.put((Long) row.get("guild_id"), row));
		return rows;
	}
}
