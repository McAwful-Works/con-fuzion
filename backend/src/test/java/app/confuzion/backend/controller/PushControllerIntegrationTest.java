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
package app.confuzion.backend.controller;

import static app.confuzion.backend.controller.SocialFixtures.login;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Consumer;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.session.FindByIndexNameSessionRepository;
import org.springframework.session.Session;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.web.context.WebApplicationContext;

import app.confuzion.backend.TestcontainersConfiguration;
import app.confuzion.backend.repository.PushRepository;
import app.confuzion.backend.service.TestBrowser;

/**
 * Integration tests for push subscriptions and the key against Postgres (D-014
 * rules 13, 14 and 18): the cap replaces the oldest, an endpoint moves to
 * whoever subscribed with it last, a caller only ever removes their own, and
 * "log out everywhere" removes them all. This context has a throwaway VAPID key
 * pair, generated at run time.
 *
 * @author mcawful
 */
@Tag("integration")
@SpringBootTest(properties = "con-fuzion.rate-limiter.token.capacity=10000")
@Import(TestcontainersConfiguration.class)
class PushControllerIntegrationTest {
	/**
	 * The throwaway VAPID key pair: public, then private.
	 */
	private static final String[] VAPID = TestBrowser.vapidKeys();

	/**
	 * A browser's public key: an uncompressed point's length of base64url. The
	 * sender isn't run here, so it needn't be on the curve.
	 */
	private static final String P256DH = "B" + "A".repeat(86);

	/**
	 * The {@link WebApplicationContext}.
	 */
	@Autowired
	private WebApplicationContext webApplicationContext;

	/**
	 * The {@link JdbcTemplate}.
	 */
	@Autowired
	private JdbcTemplate jdbcTemplate;

	/**
	 * The {@link PlatformTransactionManager}, for the transactions requests wait
	 * on.
	 */
	@Autowired
	private PlatformTransactionManager transactionManager;

	/**
	 * The session repository, for the sessions a subscribe is made in.
	 */
	@Autowired
	private FindByIndexNameSessionRepository<?> sessionRepository;

	/**
	 * The {@link PushRepository}, for subscribes that haven't committed.
	 */
	@Autowired
	private PushRepository pushRepository;

	/**
	 * The {@link MockMvc}.
	 */
	private MockMvc mockMvc;

	/**
	 * The fixtures.
	 */
	private EventFixtures fixtures;

	/**
	 * Gives this context the throwaway VAPID keys.
	 *
	 * @param registry the {@link DynamicPropertyRegistry}
	 */
	@DynamicPropertySource
	static void vapid(DynamicPropertyRegistry registry) {
		registry.add("con-fuzion.push.vapid.public-key", () -> VAPID[0]);
		registry.add("con-fuzion.push.vapid.private-key", () -> VAPID[1]);
	}

	/**
	 * Sets up {@link MockMvc} with Spring Security.
	 */
	@BeforeEach
	void setUp() {
		mockMvc = MockMvcBuilders.webAppContextSetup(webApplicationContext).apply(springSecurity()).build();
		fixtures = new EventFixtures(jdbcTemplate);
	}

	/**
	 * Tests that the key is the configured public key, for a signed-in caller only.
	 *
	 * @throws Exception on failure
	 */
	@Test
	void testKeyIsTheConfiguredPublicKey() throws Exception {
		mockMvc.perform(get("/api/push/key")).andExpect(status().isUnauthorized());
		mockMvc.perform(get("/api/push/key").with(login(fixtures.user("Keyed")))).andExpect(status().isOk())
				.andExpect(jsonPath("$.responseType").value("PUSH_KEY"))
				.andExpect(jsonPath("$.body.publicKey").value(VAPID[0]));
	}

	/**
	 * Tests that an 11th subscription replaces the oldest, and subscribing again
	 * with a kept endpoint makes it the newest with the new keys.
	 *
	 * @throws Exception on failure
	 */
	@Test
	void testAnEleventhSubscriptionReplacesTheOldest() throws Exception {
		var me = fixtures.user("Many");
		var endpoints = new ArrayList<String>();
		for (var i = 0; i < 10; i++) {
			endpoints.add(endpoint());
			subscribe(me, endpoints.getLast(), "a".repeat(22));
		}
		subscribe(me, endpoints.getFirst(), "b".repeat(22));
		var eleventh = endpoint();
		subscribe(me, eleventh, "a".repeat(22));

		var kept = new ArrayList<>(endpoints.subList(2, 10));
		kept.add(endpoints.getFirst());
		kept.add(eleventh);
		assertThat(subscriptions(me)).extracting(row -> row.get("endpoint")).containsExactlyElementsOf(kept);
		assertThat(subscriptions(me)).filteredOn(row -> row.get("endpoint").equals(endpoints.getFirst()))
				.extracting(row -> row.get("auth")).containsExactly("b".repeat(22));
	}

	/**
	 * Tests that subscribing with an endpoint another user has moves it to the
	 * caller with the caller's keys, so the browser's previous user gets nothing
	 * more on it.
	 *
	 * @throws Exception on failure
	 */
	@Test
	void testAnEndpointBelongsToWhoeverSubscribedLast() throws Exception {
		var before = fixtures.user("Before");
		var after = fixtures.user("After");
		var shared = endpoint();
		subscribe(before, shared, "a".repeat(22));
		subscribe(after, shared, "c".repeat(22));

		assertThat(subscriptions(before)).isEmpty();
		assertThat(subscriptions(after)).extracting(row -> row.get("auth")).containsExactly("c".repeat(22));
	}

	/**
	 * Tests that unsubscribing removes only the caller's own subscription, and is a
	 * 204 for one the caller doesn't have, another user's included. Writes need the
	 * CSRF token.
	 *
	 * @throws Exception on failure
	 */
	@Test
	void testUnsubscribeRemovesOnlyTheCallersOwn() throws Exception {
		var me = fixtures.user("Mine");
		var other = fixtures.user("Theirs");
		var mine = endpoint();
		var theirs = endpoint();
		subscribe(me, mine, "a".repeat(22));
		subscribe(other, theirs, "a".repeat(22));

		mockMvc.perform(delete("/api/push/subscriptions").with(login(me)).contentType(MediaType.APPLICATION_JSON)
				.content(endpointBody(mine))).andExpect(status().isForbidden());
		for (var endpoint : List.of(theirs, mine, mine))
			mockMvc.perform(delete("/api/push/subscriptions").with(login(me)).with(csrf())
					.contentType(MediaType.APPLICATION_JSON).content(endpointBody(endpoint)))
					.andExpect(status().isNoContent());

		assertThat(subscriptions(me)).isEmpty();
		assertThat(subscriptions(other)).extracting(row -> row.get("endpoint")).containsExactly(theirs);
	}

	/**
	 * Tests that "log out everywhere" deletes every subscription the user has, and
	 * nobody else's (D-014 rule 18).
	 *
	 * @throws Exception on failure
	 */
	@Test
	void testLogoutEverywhereDeletesTheUsersSubscriptions() throws Exception {
		var me = fixtures.user("Leaving");
		var other = fixtures.user("Staying");
		subscribe(me, endpoint(), "a".repeat(22));
		subscribe(me, endpoint(), "a".repeat(22));
		subscribe(other, endpoint(), "a".repeat(22));

		mockMvc.perform(post("/api/auth/logout-everywhere").with(login(me)).with(csrf()))
				.andExpect(status().isNoContent());

		assertThat(subscriptions(me)).isEmpty();
		assertThat(subscriptions(other)).hasSize(1);
	}

	/**
	 * Tests two subscribes at the cap: one that starts while the other hasn't
	 * committed waits for it, and then replaces the oldest of what it left, so the
	 * user still has 10.
	 *
	 * @throws Exception on failure
	 */
	@Test
	void testConcurrentSubscribesKeepTheCap() throws Exception {
		var me = fixtures.user("At the cap");
		for (var i = 0; i < 10; i++)
			subscribe(me, endpoint(), "a".repeat(22));
		var session = session(me);

		try (var held = new HeldTransaction(transactionManager, jdbcTemplate, () -> save(me, endpoint()))) {
			var waiting = held.startWaiting(() -> subscribe(me, session, endpoint()), 1);
			assertThat(held.commitThen(waiting)).isEqualTo(204);
		}

		assertThat(subscriptions(me)).hasSize(10);
	}

	/**
	 * Tests a subscribe that waits for a suspension or a ban of the user that
	 * hasn't committed: it's a plain 403, and nothing is written (D-015). The
	 * session is left alone here, so only the suspension or ban can refuse it.
	 *
	 * @throws Exception on failure
	 */
	@Test
	void testASubscribeWaitingForASuspensionOrBanWritesNothing() throws Exception {
		for (var barring : List.of(
				"INSERT INTO banned_account (discord_id, reason) "
						+ "SELECT discord_id, 'Spam' FROM app_user WHERE id = ?",
				"UPDATE app_user SET suspended_until = now() + interval '1 day' WHERE id = ?")) {
			var me = fixtures.user("Barred");
			var session = session(me);

			try (var held = new HeldTransaction(transactionManager, jdbcTemplate, () -> {
				pushRepository.lockUser(me);
				jdbcTemplate.update(barring, me);
			})) {
				var waiting = held.startWaiting(() -> subscribe(me, session, endpoint()), 1);
				assertThat(held.commitThen(waiting)).as(barring).isEqualTo(403);
			}

			assertThat(subscriptions(me)).as(barring).isEmpty();
		}
	}

	/**
	 * Tests a subscribe that reaches the user's row after "log out everywhere" did:
	 * its session is gone by then, so it's a 403 and nothing is written.
	 *
	 * @throws Exception on failure
	 */
	@Test
	void testASubscribeAfterLogoutEverywhereWritesNothing() throws Exception {
		var me = fixtures.user("Leaving");
		var session = session(me);
		subscribe(me, endpoint(), "a".repeat(22));

		try (var held = new HeldTransaction(transactionManager, jdbcTemplate, () -> pushRepository.lockUser(me))) {
			// The row's waiters are served in order: the logout, then the subscribe.
			var logout = held.startWaiting(() -> logoutEverywhere(me), 1);
			var subscribe = held.startWaiting(() -> subscribe(me, session, endpoint()), 2);
			assertThat(held.commitThen(logout)).isEqualTo(204);
			assertThat(held.commitThen(subscribe)).isEqualTo(403);
		}

		assertThat(subscriptions(me)).isEmpty();
	}

	/**
	 * Tests a "log out everywhere" that starts while a subscribe has written its
	 * row and not committed: it waits, and deletes that row too.
	 *
	 * @throws Exception on failure
	 */
	@Test
	void testLogoutEverywhereWaitsForASubscribeInFlight() throws Exception {
		var me = fixtures.user("Leaving");

		try (var held = new HeldTransaction(transactionManager, jdbcTemplate, () -> save(me, endpoint()))) {
			var logout = held.startWaiting(() -> logoutEverywhere(me), 1);
			assertThat(held.commitThen(logout)).isEqualTo(204);
		}

		assertThat(subscriptions(me)).isEmpty();
	}

	/**
	 * Tests that a session that has ended, or never was one, can't subscribe.
	 *
	 * @throws Exception on failure
	 */
	@Test
	void testAnEndedSessionCannotSubscribe() throws Exception {
		var me = fixtures.user("Signed out");
		var session = session(me);
		sessionRepository.deleteById(session.getId());

		assertThat(subscribe(me, session, endpoint())).isEqualTo(403);
		assertThat(subscribe(me, new MockHttpSession(), endpoint())).isEqualTo(403);
		assertThat(subscriptions(me)).isEmpty();
	}

	/**
	 * Does what a subscribe does in its transaction.
	 *
	 * @param userId   the user
	 * @param endpoint the endpoint
	 */
	private void save(UUID userId, String endpoint) {
		pushRepository.lockUser(userId);
		pushRepository.upsert(userId, endpoint, P256DH, "a".repeat(22));
		pushRepository.trim(userId, 10);
	}

	/**
	 * Saves a session for a user, as signing in does. {@link MockMvc} doesn't run
	 * the session filter, so a request carries its ID in a {@link MockHttpSession}.
	 *
	 * @param userId the user
	 * @return the session a request of theirs comes with
	 */
	private MockHttpSession session(UUID userId) {
		return new MockHttpSession(null, save(sessionRepository, session -> session
				.setAttribute(FindByIndexNameSessionRepository.PRINCIPAL_NAME_INDEX_NAME, userId.toString())));
	}

	/**
	 * Creates and saves a session.
	 *
	 * @param <S>        the repository's session type
	 * @param repository the repository
	 * @param setUp      fills the session in
	 * @return the session's ID
	 */
	private static <S extends Session> String save(FindByIndexNameSessionRepository<S> repository,
			Consumer<Session> setUp) {
		var session = repository.createSession();
		setUp.accept(session);
		repository.save(session);
		return session.getId();
	}

	/**
	 * Logs a user out everywhere.
	 *
	 * @param userId the user
	 * @return the status
	 * @throws Exception on failure
	 */
	private int logoutEverywhere(UUID userId) throws Exception {
		return mockMvc.perform(post("/api/auth/logout-everywhere").with(login(userId)).with(csrf())).andReturn()
				.getResponse().getStatus();
	}

	/**
	 * Subscribes a user through the API, in a session.
	 *
	 * @param userId   the user
	 * @param session  the session
	 * @param endpoint the endpoint
	 * @return the status
	 * @throws Exception on failure
	 */
	private int subscribe(UUID userId, MockHttpSession session, String endpoint) throws Exception {
		return mockMvc
				.perform(post("/api/push/subscriptions").session(session).with(login(userId)).with(csrf())
						.contentType(MediaType.APPLICATION_JSON).content(subscription(endpoint, "a".repeat(22))))
				.andReturn().getResponse().getStatus();
	}

	/**
	 * Returns a subscribe body.
	 *
	 * @param endpoint the endpoint
	 * @param auth     the authentication secret
	 * @return the JSON
	 */
	private static String subscription(String endpoint, String auth) {
		return "{\"endpoint\":\"" + endpoint + "\",\"keys\":{\"p256dh\":\"" + P256DH + "\",\"auth\":\"" + auth + "\"}}";
	}

	/**
	 * Subscribes a user through the API.
	 *
	 * @param userId   the user
	 * @param endpoint the endpoint
	 * @param auth     the authentication secret
	 * @throws Exception on failure
	 */
	private void subscribe(UUID userId, String endpoint, String auth) throws Exception {
		mockMvc.perform(post("/api/push/subscriptions").session(session(userId)).with(login(userId)).with(csrf())
				.contentType(MediaType.APPLICATION_JSON).content(subscription(endpoint, auth)))
				.andExpect(status().isNoContent());
	}

	/**
	 * Returns a user's subscriptions, oldest first.
	 *
	 * @param userId the user
	 * @return the rows
	 */
	private List<Map<String, Object>> subscriptions(UUID userId) {
		return jdbcTemplate.queryForList("SELECT endpoint, auth FROM push_subscription WHERE user_id = ? ORDER BY id",
				userId);
	}

	/**
	 * Returns a new FCM endpoint.
	 *
	 * @return the endpoint
	 */
	private static String endpoint() {
		return "https://fcm.googleapis.com/fcm/send/" + UUID.randomUUID();
	}

	/**
	 * Returns an unsubscribe body.
	 *
	 * @param endpoint the endpoint
	 * @return the JSON
	 */
	private static String endpointBody(String endpoint) {
		return "{\"endpoint\":\"" + endpoint + "\"}";
	}
}
