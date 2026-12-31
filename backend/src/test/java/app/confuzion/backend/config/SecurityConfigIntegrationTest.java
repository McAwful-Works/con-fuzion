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
package app.confuzion.backend.config;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.net.URLDecoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpRequest.BodyPublishers;
import java.net.http.HttpResponse;
import java.net.http.HttpResponse.BodyHandlers;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeSet;
import java.util.UUID;

import javax.sql.DataSource;

import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.SpringBootTest.WebEnvironment;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.ApplicationContext;
import org.springframework.context.annotation.Import;
import org.springframework.data.redis.connection.DataType;
import org.springframework.data.redis.connection.RedisConnectionFactory;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.session.data.redis.RedisIndexedSessionRepository;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.web.servlet.HandlerMapping;
import org.springframework.web.servlet.function.support.RouterFunctionMapping;
import org.springframework.web.servlet.handler.AbstractHandlerMethodMapping;
import org.springframework.web.servlet.handler.AbstractUrlHandlerMapping;
import org.springframework.web.servlet.mvc.method.RequestMappingInfo;

import com.jayway.jsonpath.JsonPath;
import com.zaxxer.hikari.HikariDataSource;

import app.confuzion.backend.DiscordStub;
import app.confuzion.backend.TestcontainersConfiguration;

/**
 * Drives the real sign-in flow over HTTP against a {@link DiscordStub}: the
 * PKCE authorization redirect, the callback, the user upsert and guild sync,
 * session rotation, CSRF, logout, the 401/403 envelopes and the security
 * headers on both the API and the SPA.
 *
 * @author mcawful
 */
@Tag("integration")
@SpringBootTest(webEnvironment = WebEnvironment.RANDOM_PORT, properties = {
		"con-fuzion.admin.bootstrap-discord-ids=" + SecurityConfigIntegrationTest.ADMIN_ID,
		"con-fuzion.rate-limiter.token.capacity=10000", "spring.datasource.hikari.connection-timeout=2000" })
@Import(TestcontainersConfiguration.class)
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class SecurityConfigIntegrationTest {
	/**
	 * A bootstrap admin's Discord ID.
	 */
	static final String ADMIN_ID = "100000000000000001";

	/**
	 * A valid event body, starting a week from now.
	 */
	private static final String EVENT_BODY = "{\"title\":\"Photo walk\",\"location\":\"Hall B\",\"startsAt\":\""
			+ Instant.now().plus(Duration.ofDays(7)) + "\",\"timeZone\":\"America/Chicago\","
			+ "\"locationVisibility\":\"VIEWERS\",\"audience\":[{\"type\":\"FRIENDS\"}]}";

	/**
	 * One valid request per social-graph (D-011) and event operation, with the
	 * status a signed-in user with no friends, circles, blocks or events gets, so
	 * the security chain is checked for every one of them. The circle, user, event
	 * and token are unknown.
	 */
	private static final List<Endpoint> ENDPOINTS = List.of(new Endpoint("POST", "/api/friends/invites", null, 201),
			new Endpoint("GET", "/api/friends/invites/q3Jx0nV9cY2bT8pL1mR4wA", null, 404),
			new Endpoint("POST", "/api/friends/invites/q3Jx0nV9cY2bT8pL1mR4wA/accept", null, 404),
			new Endpoint("GET", "/api/friends", null, 200),
			new Endpoint("DELETE", "/api/friends/3f2c9a4e-6d1b-4f7a-9c3e-2b8d5e1a7f60", null, 204),
			new Endpoint("GET", "/api/people?q=con", null, 200), new Endpoint("GET", "/api/circles", null, 200),
			new Endpoint("POST", "/api/circles", "{\"name\":\"Crew\"}", 201),
			new Endpoint("GET", "/api/circles/3f2c9a4e-6d1b-4f7a-9c3e-2b8d5e1a7f60", null, 404),
			new Endpoint("PATCH", "/api/circles/3f2c9a4e-6d1b-4f7a-9c3e-2b8d5e1a7f60", "{\"name\":\"Crew\"}", 404),
			new Endpoint("DELETE", "/api/circles/3f2c9a4e-6d1b-4f7a-9c3e-2b8d5e1a7f60", null, 404),
			new Endpoint("PUT",
					"/api/circles/3f2c9a4e-6d1b-4f7a-9c3e-2b8d5e1a7f60/members/5b1d0c7e-2a4f-4e6b-8d9c-1f3a5e7b9d20",
					null, 404),
			new Endpoint("DELETE",
					"/api/circles/3f2c9a4e-6d1b-4f7a-9c3e-2b8d5e1a7f60/members/5b1d0c7e-2a4f-4e6b-8d9c-1f3a5e7b9d20",
					null, 404),
			new Endpoint("GET", "/api/blocks", null, 200),
			new Endpoint("PUT", "/api/blocks/5b1d0c7e-2a4f-4e6b-8d9c-1f3a5e7b9d20", null, 204),
			new Endpoint("DELETE", "/api/blocks/5b1d0c7e-2a4f-4e6b-8d9c-1f3a5e7b9d20", null, 204),
			new Endpoint("POST", "/api/events", EVENT_BODY, 201),
			new Endpoint("GET", "/api/events?scope=hosting", null, 200),
			new Endpoint("GET", "/api/events/3f2c9a4e-6d1b-4f7a-9c3e-2b8d5e1a7f60", null, 404),
			new Endpoint("PATCH", "/api/events/3f2c9a4e-6d1b-4f7a-9c3e-2b8d5e1a7f60", EVENT_BODY, 404),
			new Endpoint("DELETE", "/api/events/3f2c9a4e-6d1b-4f7a-9c3e-2b8d5e1a7f60", null, 404),
			// RSVP (D-013): an event that doesn't exist is the same 404 as one the user
			// can't see.
			new Endpoint("GET", "/api/events?scope=attending", null, 200),
			new Endpoint("POST", "/api/events/3f2c9a4e-6d1b-4f7a-9c3e-2b8d5e1a7f60/rsvp", null, 404),
			new Endpoint("DELETE", "/api/events/3f2c9a4e-6d1b-4f7a-9c3e-2b8d5e1a7f60/rsvp", null, 404),
			new Endpoint("GET", "/api/events/3f2c9a4e-6d1b-4f7a-9c3e-2b8d5e1a7f60/attendees", null, 404),
			new Endpoint("DELETE",
					"/api/events/3f2c9a4e-6d1b-4f7a-9c3e-2b8d5e1a7f60/rsvps/5b1d0c7e-2a4f-4e6b-8d9c-1f3a5e7b9d20", null,
					404),
			new Endpoint("GET", "/api/events/3f2c9a4e-6d1b-4f7a-9c3e-2b8d5e1a7f60/spots", null, 404),
			// Offers (#65), the inbox (#66) and push (#67, D-014). The test config has no
			// VAPID keys, so push is off and the key is a 404.
			new Endpoint("POST", "/api/events/3f2c9a4e-6d1b-4f7a-9c3e-2b8d5e1a7f60/rsvp/accept", null, 404),
			new Endpoint("GET", "/api/notifications", null, 200),
			new Endpoint("POST", "/api/notifications/read", "{\"upTo\":1}", 204),
			new Endpoint("GET", "/api/push/key", null, 404),
			new Endpoint("POST", "/api/push/subscriptions",
					"{\"endpoint\":\"https://fcm.googleapis.com/fcm/send/x\"," + "\"keys\":{\"p256dh\":\"B"
							+ "A".repeat(86) + "\",\"auth\":\"" + "a".repeat(22) + "\"}}",
					204),
			new Endpoint("DELETE", "/api/push/subscriptions",
					"{\"endpoint\":\"https://fcm.googleapis.com/fcm/send/x\"}", 204),
			// Reports (D-015): a user that doesn't exist is a 404.
			new Endpoint("POST", "/api/reports", "{\"targetType\":\"USER\",\"targetId\":"
					+ "\"5b1d0c7e-2a4f-4e6b-8d9c-1f3a5e7b9d20\",\"reason\":\"SPAM\"}", 404));

	/**
	 * One valid request per {@code /api/admin} operation (D-015), with the role it
	 * needs: {@code MODERATOR} for the moderator routes (which ADMIN also passes)
	 * and {@code ADMIN} for the rest, and the status a caller with the role gets.
	 * The user, the report and the event are unknown, and the banned Discord ID has
	 * no account (and is unbanned again).
	 */
	private static final List<AdminEndpoint> ADMIN_ENDPOINTS = List.of(
			new AdminEndpoint("GET", "/api/admin/reports?status=OPEN", null, "MODERATOR", 200),
			new AdminEndpoint("GET", "/api/admin/reports/9223372036854775807", null, "MODERATOR", 404),
			new AdminEndpoint("POST", "/api/admin/reports/9223372036854775807/resolve",
					"{\"resolution\":\"DISMISSED\"}", "MODERATOR", 404),
			new AdminEndpoint("POST", "/api/admin/events/3f2c9a4e-6d1b-4f7a-9c3e-2b8d5e1a7f60/hide",
					"{\"reason\":\"Unsafe\"}", "MODERATOR", 404),
			new AdminEndpoint("POST", "/api/admin/events/3f2c9a4e-6d1b-4f7a-9c3e-2b8d5e1a7f60/unhide", null,
					"MODERATOR", 404),
			new AdminEndpoint("POST", "/api/admin/events/3f2c9a4e-6d1b-4f7a-9c3e-2b8d5e1a7f60/cancel",
					"{\"reason\":\"Unsafe\"}", "MODERATOR", 404),
			new AdminEndpoint("GET", "/api/admin/users?q=con", null, "MODERATOR", 200),
			new AdminEndpoint("POST", "/api/admin/users/5b1d0c7e-2a4f-4e6b-8d9c-1f3a5e7b9d20/suspend",
					"{\"until\":\"" + Instant.now().plus(Duration.ofDays(7)) + "\",\"reason\":\"Spam\"}", "MODERATOR",
					404),
			new AdminEndpoint("POST", "/api/admin/users/5b1d0c7e-2a4f-4e6b-8d9c-1f3a5e7b9d20/unsuspend", null,
					"MODERATOR", 404),
			new AdminEndpoint("POST", "/api/admin/bans", "{\"discordId\":\"80351110224678912\",\"reason\":\"Spam\"}",
					"ADMIN", 204),
			new AdminEndpoint("DELETE", "/api/admin/bans/80351110224678912", null, "ADMIN", 204),
			new AdminEndpoint("GET", "/api/admin/users/5b1d0c7e-2a4f-4e6b-8d9c-1f3a5e7b9d20/roles", null, "ADMIN", 404),
			new AdminEndpoint("PUT", "/api/admin/users/5b1d0c7e-2a4f-4e6b-8d9c-1f3a5e7b9d20/roles",
					"{\"roles\":[\"MODERATOR\"]}", "ADMIN", 404),
			new AdminEndpoint("DELETE", "/api/admin/users/5b1d0c7e-2a4f-4e6b-8d9c-1f3a5e7b9d20/roles", null, "ADMIN",
					404),
			new AdminEndpoint("GET", "/api/admin/audit", null, "ADMIN", 200),
			// Not routes: denied to everyone signed in, whatever their role.
			new AdminEndpoint("GET", "/api/admin", null, null, 403),
			new AdminEndpoint("GET", "/api/admin/unknown", null, null, 403),
			new AdminEndpoint("GET", "/api/admin/reports/", null, null, 403),
			new AdminEndpoint("POST", "/api/admin/reports", "{}", null, 403),
			new AdminEndpoint("DELETE", "/api/admin/users/5b1d0c7e-2a4f-4e6b-8d9c-1f3a5e7b9d20/suspend", null, null,
					403),
			new AdminEndpoint("GET", "/api/admin/users/5b1d0c7e-2a4f-4e6b-8d9c-1f3a5e7b9d20", null, null, 403));

	/**
	 * The Content-Security-Policy the app must send, written out here so loosening
	 * the app's own fails.
	 */
	private static final String CONTENT_SECURITY_POLICY = "default-src 'self'; "
			+ "img-src 'self' https://cdn.discordapp.com; connect-src 'self'; object-src 'none'; base-uri 'self'; "
			+ "frame-ancestors 'none'";

	/**
	 * The Permissions-Policy the app must send, written out for the same reason.
	 */
	private static final String PERMISSIONS_POLICY = "camera=(self), geolocation=(), microphone=()";

	/**
	 * Every mapping outside {@code /api} that answers without a session: the SPA,
	 * and {@code /error}, which is a 404 when asked for directly.
	 */
	private static final List<String> PUBLIC_MAPPINGS = List.of("/", "/**", "/assets/**", "/error");

	/**
	 * The stub Discord.
	 */
	private static final DiscordStub DISCORD = new DiscordStub();

	/**
	 * The Valkey key prefix of a session hash (the default namespace).
	 */
	private static final String SESSION_KEY_PREFIX = "spring:session:sessions:";

	/**
	 * The {@link HttpClient}. It never follows redirects.
	 */
	private final HttpClient http = HttpClient.newHttpClient();

	/**
	 * The app's port.
	 */
	@LocalServerPort
	private int port;

	/**
	 * The Valkey connection factory, to inspect stored sessions.
	 */
	@Autowired
	private RedisConnectionFactory redisConnectionFactory;

	/**
	 * The session repository, to stand in for an in-flight request.
	 */
	@Autowired
	private RedisIndexedSessionRepository sessionRepository;

	/**
	 * The {@link JdbcTemplate}, to set up roles, bans and suspensions and to read
	 * the audit log.
	 */
	@Autowired
	private JdbcTemplate jdbcTemplate;

	/**
	 * The {@link ApplicationContext}, to read the mappings.
	 */
	@Autowired
	private ApplicationContext applicationContext;

	/**
	 * The {@link DataSource}, to run it out of connections.
	 */
	@Autowired
	private DataSource dataSource;

	/**
	 * Points the Discord provider at the stub.
	 *
	 * @param registry the {@link DynamicPropertyRegistry}
	 */
	@DynamicPropertySource
	static void discord(DynamicPropertyRegistry registry) {
		registry.add("spring.security.oauth2.client.provider.discord.token-uri", DISCORD::tokenUri);
		registry.add("spring.security.oauth2.client.provider.discord.user-info-uri", DISCORD::userInfoUri);
	}

	/**
	 * Stops the stub.
	 */
	@AfterAll
	void stopDiscord() {
		DISCORD.close();
	}

	/**
	 * Tests that an unauthenticated API call is a 401 in the error envelope, not a
	 * redirect, and doesn't create a session.
	 */
	@Test
	void unauthenticatedApiRequestIs401Envelope() throws Exception {
		var response = send("GET", "/api/me", null, null);

		assertError(response, 401, "UNAUTHORIZED");
		assertThat(response.headers().firstValue("Location")).isEmpty();
		assertThat(cookie(response, "SESSION")).isNull();
	}

	/**
	 * Tests that a real {@code GET /} (which forwards to the shell) is checked by
	 * content like the shell itself: a content {@code ETag}, no
	 * {@code Last-Modified}, a 304 for the {@code ETag} (also weak), and a 200 for
	 * an {@code If-Modified-Since} alone, even a future one.
	 */
	@Test
	void rootIsCheckedByContent() throws Exception {
		var root = send("GET", "/", null, null);
		var etag = root.headers().firstValue("ETag").orElseThrow();
		assertThat(root.statusCode()).isEqualTo(200);
		assertThat(etag).matches("\"[0-9a-f]{64}\"");
		assertThat(root.headers().firstValue("Last-Modified")).isEmpty();
		assertThat(root.headers().firstValue("Cache-Control")).hasValue("no-cache");
		assertThat(send("GET", "/index.html", null, null, "If-None-Match", etag).statusCode()).isEqualTo(304);
		assertThat(send("GET", "/", null, null, "If-None-Match", etag).statusCode()).isEqualTo(304);
		assertThat(send("GET", "/", null, null, "If-None-Match", "W/" + etag).statusCode()).isEqualTo(304);
		var future = send("GET", "/", null, null, "If-Modified-Since", "Fri, 01 Jan 2100 00:00:00 GMT");
		assertThat(future.statusCode()).isEqualTo(200);
		assertThat(future.body()).contains("test-spa-shell");
	}

	/**
	 * Tests the security headers on an API response, the SPA shell, a deep link and
	 * a hashed asset (which keeps its long-lived cache header), and that the SPA
	 * answers HEAD.
	 */
	@Test
	void securityHeadersOnApiAndSpa() throws Exception {
		var spa = send("GET", "/", null, null);
		assertThat(spa.statusCode()).isEqualTo(200);
		assertThat(spa.body()).contains("test-spa-shell");

		var asset = send("GET", "/assets/app-abc123.js", null, null);
		assertThat(asset.statusCode()).isEqualTo(200);
		assertThat(asset.headers().firstValue("Cache-Control")).hasValue("max-age=31536000, public, immutable");
		assertThat(send("HEAD", "/onboarding", null, null).statusCode()).isEqualTo(200);

		for (var response : List.of(send("GET", "/api/me", null, null), spa, send("GET", "/onboarding", null, null),
				asset)) {
			var headers = response.headers();
			assertThat(headers.firstValue("Content-Security-Policy")).hasValue(CONTENT_SECURITY_POLICY);
			assertThat(headers.firstValue("Strict-Transport-Security"))
					.hasValue("max-age=31536000 ; includeSubDomains");
			assertThat(headers.firstValue("X-Content-Type-Options")).hasValue("nosniff");
			assertThat(headers.firstValue("Referrer-Policy")).hasValue("strict-origin-when-cross-origin");
			assertThat(headers.firstValue("Permissions-Policy")).hasValue(PERMISSIONS_POLICY);
			assertThat(headers.firstValue("X-Frame-Options")).hasValue("DENY");
		}
	}

	/**
	 * Tests that every mapping outside {@code /api}, springdoc's included, needs a
	 * session unless it is in {@link #PUBLIC_MAPPINGS}, and that the API docs
	 * answer with one. It reads the mappings from the running app, so a new one
	 * can't become public unnoticed.
	 */
	@Test
	void mappingsOutsideApiNeedASession() throws Exception {
		var patterns = new TreeSet<String>();
		for (var mapping : applicationContext.getBeansOfType(HandlerMapping.class).values()) {
			if (mapping instanceof AbstractHandlerMethodMapping<?> methods)
				methods.getHandlerMethods().keySet()
						.forEach(info -> patterns.addAll(((RequestMappingInfo) info).getPatternValues()));
			else if (mapping instanceof AbstractUrlHandlerMapping urls) {
				patterns.addAll(urls.getHandlerMap().keySet());
				// "/" is kept apart from the rest.
				if (urls.getRootHandler() != null)
					patterns.add("/");
				assertThat(urls.getDefaultHandler()).isNull();
			} else
				assertThat(mapping).isInstanceOfSatisfying(RouterFunctionMapping.class,
						routes -> assertThat(routes.getRouterFunction()).isNull());
		}
		patterns.removeIf(pattern -> pattern.startsWith("/api/"));
		assertThat(patterns).containsAll(PUBLIC_MAPPINGS).contains("/v3/api-docs", "/v3/api-docs.yaml",
				"/v3/api-docs/swagger-config", "/swagger-ui.html", "/swagger-ui/**");
		patterns.removeAll(PUBLIC_MAPPINGS);

		for (var pattern : patterns) {
			var path = pattern.replace("**", "index.html").replace("*", "x");
			assertThat(send("GET", path, null, null).statusCode()).as("GET " + path).isEqualTo(401);
			assertThat(send("HEAD", path, null, null).statusCode()).as("HEAD " + path).isEqualTo(401);
		}
		assertError(send("GET", "/v3/api-docs.yaml", null, null), 401, "UNAUTHORIZED");

		DISCORD.reset("100000000000000011", "docs_reader", false);
		var session = login().session();
		for (var path : List.of("/v3/api-docs", "/v3/api-docs.yaml", "/swagger-ui/index.html"))
			assertThat(send("GET", path, session, null).statusCode()).as(path).isEqualTo(200);
	}

	/**
	 * Tests that {@code /error}, asked for directly, is a 404 in the envelope with
	 * nothing logged at ERROR, signed in or not.
	 *
	 * @param output the captured log
	 */
	@Test
	@ExtendWith(OutputCaptureExtension.class)
	void errorAskedForDirectlyIsNotFound(CapturedOutput output) throws Exception {
		DISCORD.reset("100000000000000012", "error_reader", false);
		var session = login().session();
		var get = send("GET", "/error", null, null);
		var signedIn = send("GET", "/error", session, null);
		var head = send("HEAD", "/error", null, null);

		assertError(get, 404, "NOT_FOUND");
		assertError(signedIn, 404, "NOT_FOUND");
		assertThat(head.statusCode()).isEqualTo(404);
		for (var response : List.of(get, signedIn, head))
			assertThat(output.getAll()).contains(response.headers().firstValue("X-Correlation-Id").orElseThrow());
		assertThat(output.getAll()).doesNotContain(" ERROR ");
	}

	/**
	 * Tests the full first and repeat sign-in: PKCE and scopes on the redirect, the
	 * code verifier on the token exchange, session rotation, the onboarding
	 * redirect, the stored profile and servers, and that no Discord token reaches
	 * Valkey.
	 */
	@Test
	void signInCreatesUserSyncsGuildsAndRotatesSession() throws Exception {
		DISCORD.reset("100000000000000010", "first_timer", false, "200000000000000001", "Beta Con",
				"200000000000000002", "Alpha Con");

		var login = login();
		var authorize = login.authorizeParams();
		assertThat(login.authorizeUri()).startsWith("https://discord.com/oauth2/authorize?");
		assertThat(authorize).containsEntry("scope", "identify guilds").containsEntry("response_type", "code")
				.containsEntry("code_challenge_method", "S256").containsKeys("state", "code_challenge")
				.containsEntry("redirect_uri", "http://127.0.0.1:" + port + "/api/login/oauth2/code/discord");
		assertThat(DISCORD.lastTokenRequest()).containsKey("code_verifier").containsEntry("code", "stub-code")
				.containsEntry("grant_type", "authorization_code");
		assertThat(login.location()).isEqualTo("/onboarding");
		assertThat(login.session()).isNotNull().isNotEqualTo(login.preLoginSession());

		var me = send("GET", "/api/me", login.session(), null);
		assertThat(me.statusCode()).isEqualTo(200);
		assertThat(JsonPath.<String>read(me.body(), "$.responseType")).isEqualTo("ME");
		assertThat(JsonPath.<String>read(me.body(), "$.body.username")).isEqualTo("first_timer");
		assertThat(JsonPath.<List<String>>read(me.body(), "$.body.roles")).containsExactly("USER");
		assertThat(JsonPath.<String>read(me.body(), "$.body.avatarUrl"))
				.matches("https://cdn\\.discordapp\\.com/embed/avatars/[0-5]\\.png");

		var guilds = send("GET", "/api/me/guilds", login.session(), null);
		assertThat(JsonPath.<List<String>>read(guilds.body(), "$.body.guilds[*].name")).containsExactly("Alpha Con",
				"Beta Con");
		assertThat(JsonPath.<List<Boolean>>read(guilds.body(), "$.body.guilds[*].discoverable")).containsOnly(false);

		var again = login();
		assertThat(again.location()).isEqualTo("/");
		assertThat(sessionStoreContainsAny(DISCORD.issuedTokens())).isFalse();
	}

	/**
	 * Tests that a {@code 429} on the guild list is retried once, and that past
	 * that the login still succeeds with the last known servers.
	 */
	@Test
	void guildRateLimitIsRetriedOnceThenLastKnownGuildsKept() throws Exception {
		DISCORD.reset("100000000000000020", "rate_limited", false, "200000000000000021", "Kept Con");
		login();

		DISCORD.setGuilds("200000000000000022", "New Con");
		DISCORD.queueGuildRateLimit(0.01);
		var retried = login();
		assertThat(DISCORD.guildCalls()).isEqualTo(3);
		assertThat(names(retried.session())).containsExactly("New Con");

		DISCORD.setGuilds("200000000000000023", "Never Seen Con");
		DISCORD.queueGuildRateLimit(0.01);
		DISCORD.queueGuildRateLimit(0.01);
		var kept = login();
		assertThat(kept.location()).isEqualTo("/");
		assertThat(names(kept.session())).containsExactly("New Con");

		DISCORD.queueGuildRateLimit(60);
		var tooLong = login();
		assertThat(DISCORD.guildCalls()).isEqualTo(6);
		assertThat(names(tooLong.session())).containsExactly("New Con");
	}

	/**
	 * Tests that a failed Discord user lookup fails the login with a redirect to
	 * the sign-in page.
	 */
	@Test
	void discordUserFailureFailsLogin() throws Exception {
		DISCORD.reset("100000000000000030", "unlucky", false);
		DISCORD.queueUserFailure();

		var login = login();

		assertThat(login.location()).isEqualTo("/welcome?login=failed");
		assertThat(send("GET", "/api/me", login.session(), null).statusCode()).isEqualTo(401);
	}

	/**
	 * Tests that a Discord that accepts the token exchange and never answers fails
	 * the login within about the timeout.
	 */
	@Test
	void unansweredTokenExchangeFailsLogin() throws Exception {
		DISCORD.reset("100000000000000031", "token_waiter", false);
		DISCORD.leaveNextTokenUnanswered();

		var start = Instant.now();
		var login = login();

		assertThat(login.location()).isEqualTo("/welcome?login=failed");
		assertThat(Duration.between(start, Instant.now())).isBetween(Duration.ofSeconds(4), Duration.ofSeconds(10));
		assertThat(send("GET", "/api/me", login.session(), null).statusCode()).isEqualTo(401);
	}

	/**
	 * Tests that an error, a redirect (which must not be followed, or the code and
	 * the client secret would go along) or an answer that can't be read on the
	 * token exchange fails the login.
	 */
	@Test
	void failedTokenExchangeFailsLogin() throws Exception {
		DISCORD.reset("100000000000000036", "no_token", false);
		DISCORD.queueTokenReply(400, "{\"error\":\"invalid_grant\"}", Map.of());
		DISCORD.queueTokenReply(401, "{\"error\":\"invalid_client\"}", Map.of("WWW-Authenticate", "Bearer"));
		DISCORD.queueTokenReply(500, "", Map.of());
		DISCORD.queueTokenReply(307, "", Map.of("Location", DISCORD.tokenUri()));
		DISCORD.queueTokenReply(200, "{}", Map.of());
		DISCORD.queueTokenReply(200, "<html>", Map.of());
		for (var i = 0; i < 6; i++)
			assertThat(login().location()).as("reply %d", i).isEqualTo("/welcome?login=failed");

		assertThat(login().location()).isEqualTo("/onboarding");
	}

	/**
	 * Tests that a sign-in whose token doesn't include the {@code guilds} scope
	 * fails, creates no account, and never asks for the servers.
	 */
	@Test
	void signInWithoutGuildsScopeFails() throws Exception {
		for (var scope : List.of("identify", "identify guilds.join", "identify guilds.members.read")) {
			DISCORD.reset("100000000000000032", "no_guilds", false);
			DISCORD.setScope(scope);

			var login = login();

			assertThat(login.location()).as(scope).isEqualTo("/welcome?login=failed");
			assertThat(send("GET", "/api/me", login.session(), null).statusCode()).isEqualTo(401);
			assertThat(DISCORD.guildCalls()).isZero();
			assertThat(jdbcTemplate.queryForObject("SELECT count(*) FROM app_user WHERE discord_id = ?", Long.class,
					100000000000000032L)).isZero();
		}
	}

	/**
	 * Tests that a sign-in that has the {@code guilds} scope works however Discord
	 * lists it: in another order, with more scopes, or not at all (the guild call
	 * decides).
	 */
	@Test
	void signInWithGuildsScopeWorksHoweverItIsListed() throws Exception {
		for (var scope : Arrays.asList("guilds identify", "email guilds connections identify", "guilds", null)) {
			DISCORD.reset("100000000000000033", "has_guilds", false, "200000000000000033", "Granted Con");
			DISCORD.setScope(scope);

			var login = login();

			assertThat(login.location()).as(scope).isNotEqualTo("/welcome?login=failed");
			assertThat(names(login.session())).containsExactly("Granted Con");
		}
	}

	/**
	 * Tests that a guild list that answers 401, 403 or another client error, also
	 * after a {@code 429}, fails the login and leaves the stored servers alone,
	 * while a server error keeps the last known servers.
	 */
	@Test
	void refusedGuildListFailsLogin() throws Exception {
		DISCORD.reset("100000000000000034", "guilds_refused", false, "200000000000000034", "Kept Con");
		login();

		for (var status : List.of(401, 403, 404)) {
			for (var rateLimitedFirst : List.of(false, true)) {
				if (rateLimitedFirst)
					DISCORD.queueGuildRateLimit(0.01);
				DISCORD.queueGuildFailure(status);
				var refused = login();
				assertThat(refused.location()).as("%s", status).isEqualTo("/welcome?login=failed");
				assertThat(send("GET", "/api/me", refused.session(), null).statusCode()).isEqualTo(401);
			}
		}

		DISCORD.queueGuildFailure(500);
		var kept = login();
		assertThat(kept.location()).isEqualTo("/");
		assertThat(names(kept.session())).containsExactly("Kept Con");
	}

	/**
	 * Tests that a login while the database has no connection to give (here, all of
	 * them are taken) ends on the sign-in page, not in a 500.
	 */
	@Test
	void databaseWithNoConnectionFailsLogin() throws Exception {
		DISCORD.reset("100000000000000035", "no_connection", false);
		var pool = dataSource.unwrap(HikariDataSource.class);
		var taken = new ArrayList<Connection>();
		Login login;
		try {
			for (var i = 0; i < pool.getMaximumPoolSize(); i++)
				taken.add(pool.getConnection());
			login = login();
		} finally {
			for (var connection : taken)
				connection.close();
		}

		assertThat(login.location()).isEqualTo("/welcome?login=failed");
		assertThat(send("GET", "/api/me", login.session(), null).statusCode()).isEqualTo(401);
		assertThat(login().location()).isEqualTo("/onboarding");
	}

	/**
	 * Tests that a mutation needs the CSRF token, and works with it.
	 */
	@Test
	void mutationNeedsCsrfToken() throws Exception {
		DISCORD.reset("100000000000000040", "csrf_user", false, "200000000000000041", "Csrf Con");
		var session = login().session();
		var path = "/api/me/guilds/200000000000000041";
		var body = "{\"discoverable\":true}";

		assertError(send("PUT", path, session, body), 403, "FORBIDDEN");
		assertError(send("PUT", path, session, body, "X-XSRF-TOKEN", "forged"), 403, "FORBIDDEN");

		var ok = sendWithCsrf("PUT", path, session, body);
		assertThat(ok.statusCode()).isEqualTo(200);
		assertThat(JsonPath.<Boolean>read(ok.body(), "$.body.discoverable")).isTrue();
	}

	/**
	 * Tests that every social-graph and event endpoint is deny-by-default: a 401
	 * without a session, a 403 for a signed-in write without the CSRF token, and
	 * through to the endpoint with both. Error answers are the standard envelope; a
	 * 204 has no body.
	 */
	@Test
	void endpointsNeedSessionAndCsrf() throws Exception {
		DISCORD.reset("100000000000000080", "social_user", false);
		var session = login().session();
		// CSRF is checked before authorization, so anonymous writes send a token.
		var anonymousCsrf = cookie(send("GET", "/api/me", null, null), "XSRF-TOKEN");

		for (var endpoint : ENDPOINTS) {
			assertError(send(endpoint.method(), endpoint.path(), null, endpoint.body(), "Cookie",
					"XSRF-TOKEN=" + anonymousCsrf, "X-XSRF-TOKEN", anonymousCsrf), 401, "UNAUTHORIZED");
			if (!endpoint.method().equals("GET"))
				assertError(send(endpoint.method(), endpoint.path(), session, endpoint.body()), 403, "FORBIDDEN");
			var response = sendWithCsrf(endpoint.method(), endpoint.path(), session, endpoint.body());
			if (endpoint.status() >= 400)
				assertError(response, endpoint.status(), HttpStatus.valueOf(endpoint.status()).name());
			else
				assertThat(response.statusCode()).as(endpoint.method() + " " + endpoint.path())
						.isEqualTo(endpoint.status());
			if (endpoint.status() == 204)
				assertThat(response.body()).isEmpty();
		}
	}

	/**
	 * Tests that a user can't change someone else's server: it is a 404.
	 */
	@Test
	void otherUsersGuildIsNotFound() throws Exception {
		DISCORD.reset("100000000000000050", "owner", false, "200000000000000051", "Owner Con");
		login();
		DISCORD.reset("100000000000000052", "stranger", false, "200000000000000053", "Stranger Con");
		var stranger = login().session();

		assertError(sendWithCsrf("PUT", "/api/me/guilds/200000000000000051", stranger, "{\"discoverable\":true}"), 404,
				"NOT_FOUND");
		assertError(sendWithCsrf("PUT", "/api/me/guilds", stranger,
				"{\"guilds\":[{\"guildId\":\"200000000000000053\",\"discoverable\":true},"
						+ "{\"guildId\":\"200000000000000051\",\"discoverable\":true}]}"),
				404, "NOT_FOUND");
		assertThat(JsonPath.<List<Boolean>>read(send("GET", "/api/me/guilds", stranger, null).body(),
				"$.body.guilds[*].discoverable")).containsExactly(false);
	}

	/**
	 * Tests that the {@code SESSION} cookie set at sign-in outlives the browser
	 * window: 30 days, with its other attributes unchanged. The sign-in rotates the
	 * session ID, and the new cookie gets the full 30 days.
	 */
	@Test
	void signInCookieLastsThirtyDays() throws Exception {
		DISCORD.reset("100000000000000055", "long_lived", false);

		var login = login();

		// Booleans, so a failure never prints a cookie's value.
		assertThat(login.session() != null && !login.session().equals(login.preLoginSession())).isTrue();
		assertThat(login.attributes()).contains("Max-Age=2592000", "Path=/", "HttpOnly", "Secure", "SameSite=Lax");
	}

	/**
	 * Tests that the app writes the {@code SESSION} cookie only when the session ID
	 * is new, never on an ordinary request. That is why a cookie of 30 days can't
	 * be renewed by use, and why the server's 14-day limit on an unused session is
	 * what ends a session for someone who comes back within the cookie's life.
	 */
	@Test
	void sessionCookieIsNotRewrittenOnOrdinaryRequests() throws Exception {
		DISCORD.reset("100000000000000056", "steady", false);
		var session = login().session();

		for (var path : List.of("/api/me", "/api/me/guilds", "/api/me")) {
			var response = send("GET", path, session, null);
			assertThat(response.statusCode()).isEqualTo(200);
			assertThat(attributes(response, "SESSION")).isNull();
		}
		var csrf = sendWithCsrf("PATCH", "/api/me", session, "{\"pushEnabled\":true}");
		assertThat(csrf.statusCode()).isEqualTo(200);
		assertThat(attributes(csrf, "SESSION")).isNull();
	}

	/**
	 * Tests that the server, not the cookie, decides how long a session lasts: a
	 * session unused for longer than its 14 days is a 401 though the browser still
	 * sends its cookie, and a session unused for less is not.
	 */
	@Test
	void unusedSessionIs401EvenWithItsCookie() throws Exception {
		DISCORD.reset("100000000000000057", "idle", false);
		var session = login().session();

		var recent = sessionRepository.findById(sessionId(session));
		recent.setLastAccessedTime(Instant.now().minus(Duration.ofDays(13)));
		sessionRepository.save(recent);
		assertThat(send("GET", "/api/me", session, null).statusCode()).isEqualTo(200);

		var idle = sessionRepository.findById(sessionId(session));
		idle.setLastAccessedTime(Instant.now().minus(Duration.ofDays(15)));
		sessionRepository.save(idle);
		assertError(send("GET", "/api/me", session, null), 401, "UNAUTHORIZED");
	}

	/**
	 * Tests that logout ends the session with a bodiless 204 (never a redirect),
	 * needs the CSRF token, and is also a 204 without a session, as the contract
	 * documents.
	 */
	@Test
	void logoutEndsSession() throws Exception {
		DISCORD.reset("100000000000000060", "leaver", false);
		var session = login().session();

		assertError(send("POST", SecurityConfig.LOGOUT_URL, session, null), 403, "FORBIDDEN");
		assertThat(send("GET", "/api/me", session, null).statusCode()).isEqualTo(200);

		var logout = sendWithCsrf("POST", SecurityConfig.LOGOUT_URL, session, null);
		assertThat(logout.statusCode()).isEqualTo(204);
		assertThat(logout.body()).isEmpty();
		assertThat(logout.headers().firstValue("Location")).isEmpty();
		// The browser is told to drop the cookie, and the clearing cookie keeps the
		// attributes of the one it replaces.
		assertThat(logout.headers().allValues("Set-Cookie").stream().anyMatch(header -> header.startsWith("SESSION=;")))
				.isTrue();
		assertThat(attributes(logout, "SESSION")).contains("Max-Age=0", "Path=/", "HttpOnly", "Secure", "SameSite=Lax");
		assertThat(send("GET", "/api/me", session, null).statusCode()).isEqualTo(401);

		var csrf = cookie(send("GET", "/api/me", null, null), "XSRF-TOKEN");
		var anonymous = http
				.send(HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + SecurityConfig.LOGOUT_URL))
						.POST(BodyPublishers.noBody()).header("Cookie", "XSRF-TOKEN=" + csrf)
						.header("X-XSRF-TOKEN", csrf).build(), BodyHandlers.ofString());
		assertThat(anonymous.statusCode()).isEqualTo(204);
	}

	/**
	 * Tests that logging out everywhere ends every session of the user, and no one
	 * else's.
	 */
	@Test
	void logoutEverywhereEndsEverySessionOfTheUser() throws Exception {
		DISCORD.reset("100000000000000070", "everywhere", false);
		var phone = login().session();
		var laptop = login().session();
		DISCORD.reset("100000000000000071", "bystander", false);
		var bystander = login().session();

		assertThat(sendWithCsrf("POST", "/api/auth/logout-everywhere", phone, null).statusCode()).isEqualTo(204);

		assertThat(send("GET", "/api/me", phone, null).statusCode()).isEqualTo(401);
		assertThat(send("GET", "/api/me", laptop, null).statusCode()).isEqualTo(401);
		assertThat(send("GET", "/api/me", bystander, null).statusCode()).isEqualTo(200);
	}

	/**
	 * Tests that a session whose user's row is gone is a 401 from both
	 * {@code /api/me} operations and ends that user's sessions in Valkey, and no
	 * one else's, so the cookie can't be used again and the same client can sign in
	 * (#171).
	 */
	@Test
	void sessionOfAMissingUserIs401AndEnds() throws Exception {
		DISCORD.reset("100000000000000076", "bystander", false);
		var bystander = login().session();
		var gone = "100000000000000075";
		DISCORD.reset(gone, "gone", false);
		for (var method : List.of("GET", "PATCH")) {
			var session = login().session();
			var otherDevice = login().session();
			var csrf = cookie(send("GET", "/api/me", null, null), "XSRF-TOKEN");
			jdbcTemplate.update("DELETE FROM app_user WHERE discord_id = ?", Long.parseLong(gone));

			var response = method.equals("GET") ? send(method, "/api/me", session, null)
					: send(method, "/api/me", session + "; XSRF-TOKEN=" + csrf, "{\"pushEnabled\":true}",
							"X-XSRF-TOKEN", csrf);

			assertError(response, 401, "UNAUTHORIZED");
			// The browser is told to drop the cookie, and no new session takes its place.
			assertThat(response.headers().allValues("Set-Cookie"))
					.anyMatch(header -> header.startsWith("SESSION=;") && header.contains("Max-Age=0"));
			assertThat(cookie(response, "SESSION")).isNull();
			assertThat(sessionRepository.findById(sessionId(session))).isNull();
			assertThat(sessionRepository.findById(sessionId(otherDevice))).isNull();
			assertThat(send("GET", "/api/me/guilds", session, null).statusCode()).isEqualTo(401);

			var again = login(session);
			assertThat(again.location()).isEqualTo("/onboarding");
			assertThat(send("GET", "/api/me", again.session(), null).statusCode()).isEqualTo(200);
		}
		assertThat(send("GET", "/api/me", bystander, null).statusCode()).isEqualTo(200);
	}

	/**
	 * Tests that a session hash that lost its required fields is treated as no
	 * session: the request is an ordinary 401, the damaged hash and its expiry key
	 * are deleted, and the same client can sign in again (#44).
	 */
	@Test
	void damagedSessionIsTreatedAsMissing() throws Exception {
		var id = UUID.randomUUID().toString();
		var operations = sessionRepository.getSessionRedisOperations();
		operations.opsForHash().put(SESSION_KEY_PREFIX + id, "lastAccessedTime", Instant.now().toEpochMilli());
		operations.opsForValue().set(SESSION_KEY_PREFIX + "expires:" + id, "", Duration.ofMinutes(5));

		assertError(send("GET", "/api/me", cookieValue(id), null), 401, "UNAUTHORIZED");

		assertThat(operations.hasKey(SESSION_KEY_PREFIX + id)).isFalse();
		assertThat(operations.hasKey(SESSION_KEY_PREFIX + "expires:" + id)).isFalse();
		DISCORD.reset("100000000000000080", "damaged", false);
		var again = login(cookieValue(id));
		assertThat(again.location()).isEqualTo("/onboarding");
		assertThat(send("GET", "/api/me", again.session(), null).statusCode()).isEqualTo(200);
	}

	/**
	 * Tests the race behind #44, step by step. A request with the pre-login session
	 * loads it; meanwhile the sign-in callback rotates the session ID, renaming the
	 * hash away; then the request saves its last-accessed time, and {@code HSET}
	 * recreates the old key without {@code creationTime}. That old cookie must then
	 * get a 401, not a 500, and the new session is unaffected.
	 */
	@Test
	void signInRacingAnInFlightRequestLeavesNoBrokenSession() throws Exception {
		DISCORD.reset("100000000000000090", "racer", false);
		var start = send("GET", SecurityConfig.AUTHORIZATION_BASE_URI + "/discord", null, null);
		var preLogin = cookie(start, "SESSION");
		var state = query(URI.create(start.headers().firstValue("Location").orElseThrow()).getRawQuery()).get("state");
		var inFlight = sessionRepository.findById(sessionId(preLogin));

		var callback = send("GET", "/api/login/oauth2/code/discord?code=stub-code&state="
				+ java.net.URLEncoder.encode(state, StandardCharsets.UTF_8), preLogin, null);
		var session = cookie(callback, "SESSION");
		assertThat(session).isNotNull().isNotEqualTo(preLogin);
		inFlight.setLastAccessedTime(Instant.now());
		sessionRepository.save(inFlight);
		var operations = sessionRepository.getSessionRedisOperations();
		var preLoginKey = SESSION_KEY_PREFIX + sessionId(preLogin);
		assertThat(operations.opsForHash().keys(preLoginKey)).isNotEmpty().doesNotContain("creationTime");

		assertError(send("GET", "/api/me", preLogin, null), 401, "UNAUTHORIZED");
		assertThat(operations.hasKey(preLoginKey)).isFalse();
		assertThat(operations.hasKey(SESSION_KEY_PREFIX + "expires:" + sessionId(preLogin))).isFalse();
		assertThat(send("GET", "/api/me", session, null).statusCode()).isEqualTo(200);
	}

	/**
	 * Tests that a request still in flight during sign-out can't bring the session
	 * back. Sign-out marks the hash expired rather than deleting it, so the late
	 * save leaves an expired session: a 401, and the client can sign in again.
	 */
	@Test
	void signOutRacingAnInFlightRequestStaysSignedOut() throws Exception {
		DISCORD.reset("100000000000000095", "late_saver", false);
		var session = login().session();
		var inFlight = sessionRepository.findById(sessionId(session));

		assertThat(sendWithCsrf("POST", SecurityConfig.LOGOUT_URL, session, null).statusCode()).isEqualTo(204);
		inFlight.setLastAccessedTime(Instant.now());
		sessionRepository.save(inFlight);

		assertError(send("GET", "/api/me", session, null), 401, "UNAUTHORIZED");
		var again = login(session);
		assertThat(again.location()).isEqualTo("/");
		assertThat(send("GET", "/api/me", again.session(), null).statusCode()).isEqualTo(200);
	}

	/**
	 * Tests that logging out everywhere skips and deletes a damaged session that is
	 * still in the user's principal index, and still ends the healthy ones.
	 */
	@Test
	void logoutEverywhereSkipsDamagedSession() throws Exception {
		DISCORD.reset("100000000000000100", "half_broken", false);
		var phone = login().session();
		var laptop = sessionId(login().session());
		var operations = sessionRepository.getSessionRedisOperations();
		operations.opsForHash().delete(SESSION_KEY_PREFIX + laptop, "creationTime");

		assertThat(sendWithCsrf("POST", "/api/auth/logout-everywhere", phone, null).statusCode()).isEqualTo(204);

		assertThat(send("GET", "/api/me", phone, null).statusCode()).isEqualTo(401);
		assertThat(operations.hasKey(SESSION_KEY_PREFIX + laptop)).isFalse();
	}

	/**
	 * Tests the {@code /api/admin} rule (D-015) for every admin operation: signed
	 * out is a 401, signed in without the role a 403, and with it the operation
	 * runs. ADMIN passes every moderator route, a moderator gets a 403 from the
	 * ADMIN-only ones, and anything else under {@code /api/admin} is a 403 even for
	 * an admin. A moderator or bootstrap admin who signed in without MFA has no
	 * admin access.
	 */
	@Test
	void adminRoutesNeedTheirRole() throws Exception {
		DISCORD.reset("100000000000000110", "plain_user", true);
		var user = login().session();
		DISCORD.reset("100000000000000111", "moderator", true);
		login();
		grantRole("100000000000000111", "MODERATOR");
		var moderator = login().session();
		DISCORD.reset("100000000000000111", "moderator", false);
		var moderatorWithoutMfa = login().session();
		DISCORD.reset(ADMIN_ID, "admin", true);
		var admin = login().session();
		DISCORD.reset(ADMIN_ID, "admin", false);
		var adminWithoutMfa = login().session();
		var anonymousCsrf = cookie(send("GET", "/api/me", null, null), "XSRF-TOKEN");

		for (var endpoint : ADMIN_ENDPOINTS) {
			var what = endpoint.method() + " " + endpoint.path();
			assertError(send(endpoint.method(), endpoint.path(), null, endpoint.body(), "Cookie",
					"XSRF-TOKEN=" + anonymousCsrf, "X-XSRF-TOKEN", anonymousCsrf), 401, "UNAUTHORIZED");
			for (var session : List.of(user, moderatorWithoutMfa, adminWithoutMfa))
				assertThat(sendWithCsrf(endpoint.method(), endpoint.path(), session, endpoint.body()).statusCode())
						.as(what).isEqualTo(403);
			assertThat(sendWithCsrf(endpoint.method(), endpoint.path(), moderator, endpoint.body()).statusCode())
					.as(what).isEqualTo("MODERATOR".equals(endpoint.role()) ? endpoint.status() : 403);
			var asAdmin = sendWithCsrf(endpoint.method(), endpoint.path(), admin, endpoint.body());
			if (endpoint.status() < 300)
				assertThat(asAdmin.statusCode()).as(what).isEqualTo(endpoint.status());
			else
				assertError(asAdmin, endpoint.status(), HttpStatus.valueOf(endpoint.status()).name());
			if (!endpoint.method().equals("GET"))
				assertError(send(endpoint.method(), endpoint.path(), admin, endpoint.body()), 403, "FORBIDDEN");
		}
		assertError(sendWithCsrf("GET", "/api/admin/audit", user, null), 403, "FORBIDDEN");
	}

	/**
	 * Tests that a session's MODERATOR or ADMIN counts only while the role is still
	 * stored (D-015, #216). A role revoked after the sign-in read it, with no purge
	 * left to end the session (as when the sign-in saves its session after the
	 * revoke's purge), gets a 403 from every admin route, and the session works on
	 * as a plain user's. An admin demoted to moderator gets no moderator route
	 * either, since the session didn't sign in with MODERATOR, and a role granted
	 * after the sign-in waits for the next one. A role stored again counts again.
	 */
	@Test
	void revokedRoleGivesNothing() throws Exception {
		var moderator = signInWith("100000000000000180", "MODERATOR");
		var admin = signInWith("100000000000000181", "ADMIN");
		var demoted = signInWith("100000000000000182", "ADMIN");
		var promoted = signInWith("100000000000000183", "MODERATOR");
		for (var discordId : List.of("100000000000000180", "100000000000000181", "100000000000000182"))
			jdbcTemplate.update("DELETE FROM user_role WHERE user_id = ?", userId(discordId));
		grantRole("100000000000000182", "MODERATOR");
		grantRole("100000000000000183", "ADMIN");

		for (var endpoint : ADMIN_ENDPOINTS) {
			if (endpoint.role() == null)
				continue;
			var what = endpoint.method() + " " + endpoint.path();
			for (var session : List.of(moderator, admin, demoted))
				assertError(sendWithCsrf(endpoint.method(), endpoint.path(), session, endpoint.body()), 403,
						"FORBIDDEN");
			assertThat(sendWithCsrf(endpoint.method(), endpoint.path(), promoted, endpoint.body()).statusCode())
					.as(what).isEqualTo("MODERATOR".equals(endpoint.role()) ? endpoint.status() : 403);
		}
		for (var session : List.of(moderator, admin, demoted))
			assertThat(roles(session)).containsExactly("USER");
		assertThat(roles(promoted)).containsExactly("USER", "MODERATOR");

		grantRole("100000000000000180", "MODERATOR");
		assertThat(send("GET", "/api/admin/reports", moderator, null).statusCode()).isEqualTo(200);
	}

	/**
	 * Signs a new user in with a stored role and MFA on.
	 *
	 * @param discordId the user's Discord ID
	 * @param role      {@code MODERATOR} or {@code ADMIN}
	 * @return the session cookie value, whose session holds the role
	 */
	private String signInWith(String discordId, String role) throws Exception {
		DISCORD.reset(discordId, "role_" + discordId.substring(discordId.length() - 3), true);
		login();
		grantRole(discordId, role);
		var session = login().session();
		assertThat(roles(session)).contains(role);
		return session;
	}

	/**
	 * Tests that {@code /api/me} asks for 2FA exactly when a granted role is out of
	 * effect because Discord reported MFA off at sign-in (D-015 rule 2).
	 */
	@Test
	void meReportsMfaRequired() throws Exception {
		DISCORD.reset("100000000000000120", "no_role", false);
		assertThat(mfaRequired(login().session())).isFalse();

		DISCORD.reset("100000000000000121", "mod_no_mfa", false);
		login();
		grantRole("100000000000000121", "MODERATOR");
		var withoutMfa = login().session();
		assertThat(roles(withoutMfa)).containsExactly("USER");
		assertThat(mfaRequired(withoutMfa)).isTrue();

		DISCORD.reset("100000000000000121", "mod_no_mfa", true);
		var withMfa = login().session();
		assertThat(roles(withMfa)).containsExactly("USER", "MODERATOR");
		assertThat(mfaRequired(withMfa)).isFalse();
	}

	/**
	 * Tests that a bootstrap ID gets an ADMIN row at sign-in, MFA or not, with a
	 * {@code ROLES_CHANGED} audit row that has no actor, and only when it has no
	 * ADMIN row yet. The role is in effect only with MFA.
	 */
	@Test
	void bootstrapAdminNeedsMfa() throws Exception {
		DISCORD.reset(ADMIN_ID, "admin", false);
		var withoutMfa = login().session();
		var adminId = userId(ADMIN_ID);
		var bootstrapRows = auditDetails("ROLES_CHANGED", adminId.toString(), true);
		assertThat(bootstrapRows).isNotEmpty().last().isEqualTo("{\"roles\": [\"ADMIN\"]}");
		assertThat(jdbcTemplate.queryForList("SELECT role FROM user_role WHERE user_id = ?", String.class, adminId))
				.containsExactly("ADMIN");
		assertThat(roles(withoutMfa)).containsExactly("USER");
		assertThat(mfaRequired(withoutMfa)).isTrue();

		DISCORD.reset(ADMIN_ID, "admin", true);
		var withMfa = login().session();
		assertThat(roles(withMfa)).containsExactly("USER", "ADMIN");
		assertThat(mfaRequired(withMfa)).isFalse();
		assertThat(auditDetails("ROLES_CHANGED", adminId.toString(), true)).isEqualTo(bootstrapRows);
	}

	/**
	 * Tests that a banned Discord ID, and an account whose suspension hasn't ended,
	 * are refused at sign-in with the same neutral redirect and no session (D-015
	 * rule 5). A banned ID with no account doesn't get one. A refusal writes a
	 * {@code SIGN_IN_REFUSED} row with no actor, and a repeat within the hour is
	 * refused the same way without another row. An ended suspension doesn't stop a
	 * sign-in.
	 */
	@Test
	void bannedOrSuspendedSignInIsRefused() throws Exception {
		var banned = "100000000000000130";
		jdbcTemplate.update("INSERT INTO banned_account (discord_id, reason) VALUES (?, 'Spam')",
				Long.parseLong(banned));
		DISCORD.reset(banned, "banned", true);
		var refused = login();
		assertThat(refused.location()).isEqualTo(SecurityConfig.LOGIN_REFUSED_URL);
		assertThat(send("GET", "/api/me", refused.session(), null).statusCode()).isEqualTo(401);
		assertThat(jdbcTemplate.queryForObject("SELECT count(*) FROM app_user WHERE discord_id = ?", Long.class,
				Long.parseLong(banned))).isZero();
		assertThat(auditDetails("SIGN_IN_REFUSED", banned, true)).containsExactly("{\"cause\": \"ACCOUNT_BANNED\"}");
		refused = login();
		assertThat(refused.location()).isEqualTo(SecurityConfig.LOGIN_REFUSED_URL);
		assertThat(send("GET", "/api/me", refused.session(), null).statusCode()).isEqualTo(401);
		assertThat(auditDetails("SIGN_IN_REFUSED", banned, true)).hasSize(1);

		var suspended = "100000000000000131";
		DISCORD.reset(suspended, "suspended", true);
		login();
		jdbcTemplate.update("UPDATE app_user SET suspended_until = now() + interval '1 day' WHERE discord_id = ?",
				Long.parseLong(suspended));
		refused = login();
		assertThat(refused.location()).isEqualTo(SecurityConfig.LOGIN_REFUSED_URL);
		assertThat(send("GET", "/api/me", refused.session(), null).statusCode()).isEqualTo(401);
		assertThat(auditDetails("SIGN_IN_REFUSED", suspended, true)).containsExactly("{\"cause\": \"USER_SUSPENDED\"}");

		jdbcTemplate.update("UPDATE app_user SET suspended_until = now() - interval '1 minute' WHERE discord_id = ?",
				Long.parseLong(suspended));
		var again = login();
		assertThat(again.location()).isEqualTo("/");
		assertThat(send("GET", "/api/me", again.session(), null).statusCode()).isEqualTo(200);
	}

	/**
	 * Tests the roles endpoints end to end: a change is audit-logged with its
	 * actor, ends every session of the user, and takes effect at their next
	 * sign-in; the same set again, or removing roles from a user with none, changes
	 * and writes nothing.
	 */
	@Test
	void roleChangeEndsTheUsersSessions() throws Exception {
		DISCORD.reset(ADMIN_ID, "admin", true);
		var admin = login().session();
		var adminId = userId(ADMIN_ID).toString();
		var target = "100000000000000140";
		DISCORD.reset(target, "target", true);
		var phone = login().session();
		var laptop = login().session();
		var targetId = userId(target).toString();
		var path = "/api/admin/users/" + targetId + "/roles";

		var set = sendWithCsrf("PUT", path, admin, "{\"roles\":[\"MODERATOR\"]}");
		assertThat(set.statusCode()).isEqualTo(200);
		assertThat(JsonPath.<List<String>>read(set.body(), "$.body.roles")).containsExactly("MODERATOR");
		assertThat(JsonPath.<Boolean>read(set.body(), "$.body.mfaEnabled")).isTrue();
		assertThat(send("GET", "/api/me", phone, null).statusCode()).isEqualTo(401);
		assertThat(send("GET", "/api/me", laptop, null).statusCode()).isEqualTo(401);
		assertThat(jdbcTemplate.queryForList("""
				SELECT action || ' ' || actor_id || ' ' || details::text FROM audit_log WHERE target_id = ?
				ORDER BY id""", String.class, targetId)).containsExactly(
				"ROLES_CHANGED " + adminId + " {\"roles\": [\"MODERATOR\"]}",
				"SESSIONS_PURGED " + adminId + " {\"cause\": \"ROLES_CHANGED\", \"sessions\": 2}");

		var again = login().session();
		assertThat(roles(again)).containsExactly("USER", "MODERATOR");
		assertThat(sendWithCsrf("PUT", path, admin, "{\"roles\":[\"MODERATOR\"]}").statusCode()).isEqualTo(200);
		assertThat(send("GET", "/api/me", again, null).statusCode()).isEqualTo(200);
		var get = send("GET", path, admin, null);
		assertThat(JsonPath.<List<String>>read(get.body(), "$.body.roles")).containsExactly("MODERATOR");
		assertThat(auditDetails("ROLES_CHANGED", targetId, false)).hasSize(1);

		assertThat(sendWithCsrf("DELETE", path, admin, null).statusCode()).isEqualTo(204);
		assertThat(send("GET", "/api/me", again, null).statusCode()).isEqualTo(401);
		assertThat(auditDetails("ROLES_CHANGED", targetId, false)).containsExactly("{\"roles\": [\"MODERATOR\"]}",
				"{\"roles\": []}");
		assertThat(auditDetails("SESSIONS_PURGED", targetId, false)).last()
				.isEqualTo("{\"cause\": \"ROLES_CHANGED\", \"sessions\": 1}");
		assertThat(sendWithCsrf("DELETE", path, admin, null).statusCode()).isEqualTo(204);
		assertThat(auditDetails("ROLES_CHANGED", targetId, false)).hasSize(2);
	}

	/**
	 * Tests suspensions and bans end to end (D-015): each ends every session of the
	 * user at once and deletes their push subscriptions, the purge is audit-logged
	 * with its count, and sign-in is refused until the suspension or ban is lifted.
	 * Search finds the user by Discord ID with only the fields D-015 lists, never
	 * their servers.
	 */
	@Test
	void suspensionAndBanEndTheUsersSessionsAtOnce() throws Exception {
		DISCORD.reset(ADMIN_ID, "admin", true);
		var admin = login().session();
		var target = "100000000000000170";
		DISCORD.reset(target, "suspend_me", true);
		var phone = login().session();
		var laptop = login().session();
		var targetId = userId(target).toString();
		jdbcTemplate.update(
				"INSERT INTO push_subscription (user_id, endpoint, p256dh, auth) VALUES (?, "
						+ "'https://fcm.googleapis.com/fcm/send/suspend-me', 'key', 'auth')",
				UUID.fromString(targetId));
		assertThat(send("GET", "/api/me", phone, null).statusCode()).isEqualTo(200);

		var found = send("GET", "/api/admin/users?q=" + target, admin, null);
		assertThat(found.statusCode()).isEqualTo(200);
		assertThat(JsonPath.<Map<String, Object>>read(found.body(), "$.body.items[0]"))
				.containsOnlyKeys("id", "discordId", "username", "globalName", "createdAt", "lastLoginAt",
						"suspendedUntil", "ban", "reportCount")
				.containsEntry("id", targetId);

		var until = Instant.now().plus(Duration.ofDays(1));
		assertThat(sendWithCsrf("POST", "/api/admin/users/" + targetId + "/suspend", admin,
				"{\"until\":\"" + until + "\",\"reason\":\"Spam\"}").statusCode()).isEqualTo(204);
		assertThat(send("GET", "/api/me", phone, null).statusCode()).isEqualTo(401);
		assertThat(send("GET", "/api/me", laptop, null).statusCode()).isEqualTo(401);
		assertThat(jdbcTemplate.queryForObject("SELECT count(*) FROM push_subscription WHERE user_id = ?", Long.class,
				UUID.fromString(targetId))).isZero();
		assertThat(auditDetails("SESSIONS_PURGED", targetId, false))
				.containsExactly("{\"cause\": \"USER_SUSPENDED\", \"sessions\": 2}");
		assertThat(login().location()).isEqualTo(SecurityConfig.LOGIN_REFUSED_URL);

		assertThat(sendWithCsrf("POST", "/api/admin/users/" + targetId + "/unsuspend", admin, null).statusCode())
				.isEqualTo(204);
		var again = login();
		assertThat(again.location()).isEqualTo("/");
		assertThat(send("GET", "/api/me", again.session(), null).statusCode()).isEqualTo(200);

		jdbcTemplate.update("INSERT INTO push_subscription (user_id, endpoint, p256dh, auth) VALUES (?, "
				+ "'https://fcm.googleapis.com/fcm/send/ban-me', 'key', 'auth')", UUID.fromString(targetId));
		var ban = "{\"discordId\":\"" + target + "\",\"reason\":\"Spam\"}";
		assertThat(sendWithCsrf("POST", "/api/admin/bans", admin, ban).statusCode()).isEqualTo(204);
		assertThat(jdbcTemplate.queryForObject("SELECT count(*) FROM push_subscription WHERE user_id = ?", Long.class,
				UUID.fromString(targetId))).isZero();
		assertThat(send("GET", "/api/me", again.session(), null).statusCode()).isEqualTo(401);
		assertThat(auditDetails("SESSIONS_PURGED", targetId, false)).last()
				.isEqualTo("{\"cause\": \"ACCOUNT_BANNED\", \"sessions\": 1}");
		assertThat(login().location()).isEqualTo(SecurityConfig.LOGIN_REFUSED_URL);

		assertThat(sendWithCsrf("DELETE", "/api/admin/bans/" + target, admin, null).statusCode()).isEqualTo(204);
		assertThat(login().location()).isEqualTo("/");
	}

	/**
	 * Tests that the only ADMIN can't remove their own ADMIN, with or without
	 * keeping another role (409 {@code LAST_ADMIN}), and that once another user
	 * holds ADMIN they can, which ends their own session too.
	 */
	@Test
	void lastAdminCantBeRemoved() throws Exception {
		DISCORD.reset(ADMIN_ID, "admin", true);
		var admin = login().session();
		var adminId = userId(ADMIN_ID);
		jdbcTemplate.update("DELETE FROM user_role WHERE role = 'ADMIN' AND user_id <> ?", adminId);
		var path = "/api/admin/users/" + adminId + "/roles";

		assertError(sendWithCsrf("DELETE", path, admin, null), 409, "LAST_ADMIN");
		assertError(sendWithCsrf("PUT", path, admin, "{\"roles\":[\"MODERATOR\"]}"), 409, "LAST_ADMIN");
		assertThat(jdbcTemplate.queryForList("SELECT role FROM user_role WHERE user_id = ?", String.class, adminId))
				.containsExactly("ADMIN");

		DISCORD.reset("100000000000000150", "second_admin", true);
		login();
		var second = userId("100000000000000150");
		assertThat(sendWithCsrf("PUT", "/api/admin/users/" + second + "/roles", admin, "{\"roles\":[\"ADMIN\"]}")
				.statusCode()).isEqualTo(200);
		assertThat(sendWithCsrf("DELETE", path, admin, null).statusCode()).isEqualTo(204);
		assertThat(send("GET", "/api/me", admin, null).statusCode()).isEqualTo(401);
	}

	/**
	 * Tests that the audit log reads newest first in pages joined by
	 * {@code nextCursor}, and that a cursor it didn't issue is a 400.
	 */
	@Test
	void auditLogPagesNewestFirst() throws Exception {
		DISCORD.reset(ADMIN_ID, "admin", true);
		var admin = login().session();
		// Two IDs, since a repeat within the hour writes no row (D-015 rule 5).
		var earlier = "100000000000000161";
		var banned = "100000000000000160";
		for (var id : List.of(earlier, banned)) {
			jdbcTemplate.update("INSERT INTO banned_account (discord_id, reason) VALUES (?, 'Spam')",
					Long.parseLong(id));
			DISCORD.reset(id, "banned_again", true);
			login();
		}

		var first = send("GET", "/api/admin/audit?limit=1", admin, null);
		assertThat(first.statusCode()).isEqualTo(200);
		assertThat(JsonPath.<String>read(first.body(), "$.responseType")).isEqualTo("AUDIT_PAGE");
		assertThat(JsonPath.<List<Object>>read(first.body(), "$.body.items")).hasSize(1);
		assertThat(JsonPath.<String>read(first.body(), "$.body.items[0].action")).isEqualTo("SIGN_IN_REFUSED");
		assertThat(JsonPath.<String>read(first.body(), "$.body.items[0].targetType")).isEqualTo("DISCORD_ACCOUNT");
		assertThat(JsonPath.<String>read(first.body(), "$.body.items[0].targetId")).isEqualTo(banned);
		assertThat(JsonPath.<Object>read(first.body(), "$.body.items[0].actorId")).isNull();
		assertThat(JsonPath.<String>read(first.body(), "$.body.items[0].details.cause")).isEqualTo("ACCOUNT_BANNED");
		var firstId = JsonPath.<Integer>read(first.body(), "$.body.items[0].id");

		var next = send("GET",
				"/api/admin/audit?limit=50&cursor=" + JsonPath.<String>read(first.body(), "$.body.nextCursor"), admin,
				null);
		assertThat(JsonPath.<List<Integer>>read(next.body(), "$.body.items[*].id")).isNotEmpty()
				.allMatch(id -> id < firstId).isSortedAccordingTo(Comparator.reverseOrder());
		assertThat(JsonPath.<String>read(next.body(), "$.body.items[0].targetId")).isEqualTo(earlier);
		assertError(send("GET", "/api/admin/audit?cursor=AAAA", admin, null), 400, "BAD_REQUEST");
	}

	/**
	 * Signs in through the stub and returns the result.
	 *
	 * @return the {@link Login}
	 */
	private Login login() throws Exception {
		return login(null);
	}

	/**
	 * Signs in through the stub from a client that already has a session cookie.
	 *
	 * @param existing the client's {@code SESSION} cookie value, or {@code null}
	 * @return the {@link Login}
	 */
	private Login login(String existing) throws Exception {
		var start = send("GET", SecurityConfig.AUTHORIZATION_BASE_URI + "/discord", existing, null);
		assertThat(start.statusCode()).isEqualTo(302);
		var authorizeUri = start.headers().firstValue("Location").orElseThrow();
		var params = query(URI.create(authorizeUri).getRawQuery());
		var preLogin = cookie(start, "SESSION");

		var callback = send("GET", "/api/login/oauth2/code/discord?code=stub-code&state="
				+ java.net.URLEncoder.encode(params.get("state"), StandardCharsets.UTF_8), preLogin, null);
		assertThat(callback.statusCode()).isEqualTo(302);
		var session = cookie(callback, "SESSION");
		return new Login(authorizeUri, params, preLogin, session == null ? preLogin : session,
				callback.headers().firstValue("Location").orElseThrow(), attributes(callback, "SESSION"));
	}

	/**
	 * Returns the session ID a {@code SESSION} cookie value carries (it is Base64
	 * encoded).
	 *
	 * @param cookie the cookie value
	 * @return the session ID
	 */
	private static String sessionId(String cookie) {
		return new String(Base64.getDecoder().decode(cookie), StandardCharsets.UTF_8);
	}

	/**
	 * Returns the {@code SESSION} cookie value for a session ID.
	 *
	 * @param id the session ID
	 * @return the cookie value
	 */
	private static String cookieValue(String id) {
		return Base64.getEncoder().encodeToString(id.getBytes(StandardCharsets.UTF_8));
	}

	/**
	 * Returns the names of the session user's servers.
	 *
	 * @param session the session cookie value
	 * @return the names
	 */
	private List<String> names(String session) throws Exception {
		return JsonPath.read(send("GET", "/api/me/guilds", session, null).body(), "$.body.guilds[*].name");
	}

	/**
	 * Returns the session user's roles.
	 *
	 * @param session the session cookie value
	 * @return the roles
	 */
	private List<String> roles(String session) throws Exception {
		return JsonPath.read(send("GET", "/api/me", session, null).body(), "$.body.roles");
	}

	/**
	 * Returns whether {@code /api/me} asks the session's user to turn on 2FA.
	 *
	 * @param session the session cookie value
	 * @return {@code mfaRequired}
	 */
	private boolean mfaRequired(String session) throws Exception {
		return JsonPath.read(send("GET", "/api/me", session, null).body(), "$.body.mfaRequired");
	}

	/**
	 * Returns a signed-up user's ID.
	 *
	 * @param discordId the user's Discord ID
	 * @return the user ID
	 */
	private UUID userId(String discordId) {
		return jdbcTemplate.queryForObject("SELECT id FROM app_user WHERE discord_id = ?", UUID.class,
				Long.parseLong(discordId));
	}

	/**
	 * Grants a role in {@code user_role}, as an admin would. It takes effect at the
	 * user's next sign-in.
	 *
	 * @param discordId the user's Discord ID
	 * @param role      {@code MODERATOR} or {@code ADMIN}
	 */
	private void grantRole(String discordId, String role) {
		jdbcTemplate.update("INSERT INTO user_role (user_id, role) VALUES (?, ?) ON CONFLICT DO NOTHING",
				userId(discordId), role);
	}

	/**
	 * Returns the details of a target's audit rows for one action, oldest first, as
	 * Postgres prints them.
	 *
	 * @param action   the action
	 * @param targetId the target ID
	 * @param system   {@code true} for only the rows with no actor
	 * @return the details
	 */
	private List<String> auditDetails(String action, String targetId, boolean system) {
		return jdbcTemplate.queryForList("SELECT details::text FROM audit_log WHERE action = ? AND target_id = ?"
				+ (system ? " AND actor_id IS NULL" : "") + " ORDER BY id", String.class, action, targetId);
	}

	/**
	 * Returns whether any Valkey value contains one of the given strings.
	 *
	 * @param needles the strings
	 * @return {@code true} when one is found
	 */
	private boolean sessionStoreContainsAny(List<String> needles) {
		try (var connection = redisConnectionFactory.getConnection()) {
			var values = new java.util.ArrayList<byte[]>();
			for (var key : connection.keyCommands().keys("*".getBytes(StandardCharsets.UTF_8))) {
				var type = connection.keyCommands().type(key);
				if (type == DataType.HASH)
					values.addAll(connection.hashCommands().hGetAll(key).values());
				else if (type == DataType.STRING)
					values.add(connection.stringCommands().get(key));
				else if (type == DataType.SET)
					values.addAll(connection.setCommands().sMembers(key));
			}
			assertThat(values).isNotEmpty();
			return values.stream().map(value -> new String(value, StandardCharsets.ISO_8859_1))
					.anyMatch(value -> needles.stream().anyMatch(value::contains));
		}
	}

	/**
	 * Sends a request with the session's CSRF token, fetched from the cookie the
	 * app sets on a GET.
	 *
	 * @param method  the method
	 * @param path    the path
	 * @param session the session cookie value
	 * @param body    the JSON body, or {@code null}
	 * @return the response
	 */
	private HttpResponse<String> sendWithCsrf(String method, String path, String session, String body)
			throws Exception {
		var csrf = cookie(send("GET", "/api/me", session, null), "XSRF-TOKEN");
		assertThat(csrf).isNotBlank();
		return send(method, path, session + "; XSRF-TOKEN=" + csrf, body, "X-XSRF-TOKEN", csrf);
	}

	/**
	 * Sends a request.
	 *
	 * @param method  the method
	 * @param path    the path
	 * @param cookies the {@code SESSION} value, optionally followed by more
	 *                cookies, or {@code null}
	 * @param body    the JSON body, or {@code null}
	 * @param headers extra header name and value pairs
	 * @return the response
	 */
	private HttpResponse<String> send(String method, String path, String cookies, String body, String... headers)
			throws Exception {
		var request = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path))
				.timeout(Duration.ofSeconds(30))
				.method(method, body == null ? BodyPublishers.noBody() : BodyPublishers.ofString(body));
		if (body != null)
			request.header("Content-Type", "application/json");
		if (cookies != null)
			request.header("Cookie", "SESSION=" + cookies);
		if (headers.length > 0)
			request.headers(headers);
		return http.send(request.build(), BodyHandlers.ofString());
	}

	/**
	 * Returns a cookie the response sets.
	 *
	 * @param response the response
	 * @param name     the cookie name
	 * @return the value, or {@code null} when it isn't set
	 */
	private static String cookie(HttpResponse<String> response, String name) {
		return response.headers().allValues("Set-Cookie").stream().filter(c -> c.startsWith(name + "="))
				.map(c -> c.substring(name.length() + 1, c.indexOf(';') < 0 ? c.length() : c.indexOf(';')))
				.filter(value -> !value.isEmpty()).findFirst().orElse(null);
	}

	/**
	 * Returns the attributes of a cookie the response sets, without its value, so
	 * an assertion's failure message never prints the cookie.
	 *
	 * @param response the response
	 * @param name     the cookie name
	 * @return everything after the value (for example
	 *         {@code "; Path=/; Max-Age=60"}), or {@code null} when the response
	 *         sets no such cookie
	 */
	private static String attributes(HttpResponse<String> response, String name) {
		return response.headers().allValues("Set-Cookie").stream().filter(c -> c.startsWith(name + "="))
				.map(c -> c.indexOf(';') < 0 ? "" : c.substring(c.indexOf(';'))).findFirst().orElse(null);
	}

	/**
	 * Parses a query string.
	 *
	 * @param query the raw query
	 * @return the decoded parameters
	 */
	private static Map<String, String> query(String query) {
		var params = new HashMap<String, String>();
		for (var pair : query.split("&")) {
			var parts = pair.split("=", 2);
			params.put(URLDecoder.decode(parts[0], StandardCharsets.UTF_8),
					parts.length == 2 ? URLDecoder.decode(parts[1], StandardCharsets.UTF_8) : "");
		}
		return params;
	}

	/**
	 * Asserts the standard error envelope.
	 *
	 * @param response  the response
	 * @param status    the expected status code
	 * @param errorType the expected error type
	 */
	private static void assertError(HttpResponse<String> response, int status, String errorType) {
		assertThat(response.statusCode()).isEqualTo(status);
		assertThat(response.headers().firstValue("X-Correlation-Id")).isPresent();
		assertThat(JsonPath.<String>read(response.body(), "$.responseType")).isEqualTo("ERROR");
		assertThat(JsonPath.<String>read(response.body(), "$.body.errorType")).isEqualTo(errorType);
		assertThat(JsonPath.<String>read(response.body(), "$.body.correlationId"))
				.isEqualTo(response.headers().firstValue("X-Correlation-Id").orElseThrow());
	}

	/**
	 * One request to a social-graph or event endpoint.
	 *
	 * @param method the method
	 * @param path   the path, with any query
	 * @param body   the JSON body, or {@code null}
	 * @param status the status a signed-in caller with the CSRF token gets
	 * @author mcawful
	 */
	private record Endpoint(String method, String path, String body, int status) {
	}

	/**
	 * An {@code /api/admin} request and the role it needs.
	 *
	 * @param method the HTTP method
	 * @param path   the path, with any query
	 * @param body   the JSON body, or {@code null}
	 * @param role   {@code MODERATOR}, {@code ADMIN}, or {@code null} for a path
	 *               that is denied to everyone
	 * @param status the status a signed-in caller with the role and the CSRF token
	 *               gets
	 * @author mcawful
	 */
	private record AdminEndpoint(String method, String path, String body, String role, int status) {
	}

	/**
	 * The result of a sign-in.
	 *
	 * @param authorizeUri    the Discord authorization URI the app redirected to
	 * @param authorizeParams its query parameters
	 * @param preLoginSession the session cookie before the callback
	 * @param session         the session cookie after the callback
	 * @param location        where the callback redirected
	 * @param attributes      the attributes (never the value) of the
	 *                        {@code SESSION} cookie the callback set, or
	 *                        {@code null} when it set none
	 * @author mcawful
	 */
	private record Login(String authorizeUri, Map<String, String> authorizeParams, String preLoginSession,
			String session, String location, String attributes) {
	}
}
