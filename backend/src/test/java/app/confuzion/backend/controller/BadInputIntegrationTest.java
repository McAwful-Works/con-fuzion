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

import static app.confuzion.backend.controller.ReportControllerIntegrationTest.as;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowable;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Function;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.context.annotation.Import;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

import com.jayway.jsonpath.JsonPath;

import app.confuzion.backend.TestcontainersConfiguration;
import app.confuzion.backend.model.entity.Event;
import app.confuzion.backend.model.record.EventResponse.LocationVisibility;
import app.confuzion.backend.model.record.EventResponse.Status;
import app.confuzion.backend.repository.EventRepository;
import tools.jackson.databind.json.JsonMapper;

/**
 * Bad input against the real database: what it can't store is a 400 before it
 * gets there, what it can is stored as sent, and a constraint that does fail
 * logs nothing of the row.
 *
 * @author mcawful
 */
@Tag("integration")
@SpringBootTest(properties = "con-fuzion.rate-limiter.token.capacity=10000")
@Import(TestcontainersConfiguration.class)
@ExtendWith(OutputCaptureExtension.class)
class BadInputIntegrationTest {
	/**
	 * Text with the one character Postgres can't store: at the start, in the
	 * middle, at the end and alone.
	 */
	private static final List<String> NULS = List.of("\0meetup", "meet\0up", "meetup\0", "\0\0");

	/**
	 * Text in several scripts, with emoji, one of them joined from several code
	 * points.
	 */
	private static final String SCRIPTS = "コスプレ Зал نلتقي נפגש ไทย 👩🏽‍🎤📸";

	/**
	 * Writes bodies.
	 */
	private static final JsonMapper JSON = JsonMapper.builder().build();

	/**
	 * The {@link WebApplicationContext}.
	 */
	@Autowired
	private WebApplicationContext webApplicationContext;

	/**
	 * The {@link JdbcTemplate}, to seed rows.
	 */
	@Autowired
	private JdbcTemplate jdbcTemplate;

	/**
	 * The {@link EventRepository}, for a row that breaks a constraint.
	 */
	@Autowired
	private EventRepository eventRepository;

	/**
	 * The {@link MockMvc}, with the security filter chain.
	 */
	private MockMvc mockMvc;

	/**
	 * The seeding helpers.
	 */
	private EventFixtures fixtures;

	/**
	 * The signed-in user.
	 */
	private UUID me;

	/**
	 * Builds the {@link MockMvc} and seeds the user.
	 */
	@BeforeEach
	void setUp() {
		mockMvc = MockMvcBuilders.webAppContextSetup(webApplicationContext).apply(springSecurity()).build();
		fixtures = new EventFixtures(jdbcTemplate);
		me = fixtures.user("Me");
		for (var role : List.of("MODERATOR", "ADMIN"))
			jdbcTemplate.update("INSERT INTO user_role (user_id, role) VALUES (?, ?)", me, role);
	}

	/**
	 * Tests that a NUL is a 400 in every text field and search that reaches the
	 * database, and that the same request without it is accepted.
	 */
	@Test
	void testANulIsABadRequestEverywhere() throws Exception {
		var event = "/api/events/" + fixtures.event(me).publicId();
		for (var field : List.of("title", "location", "tag", "description")) {
			assertRefusesNul(201, text -> json(post("/api/events"), event(Map.of(field, text))));
			assertRefusesNul(200, text -> json(patch(event), event(Map.of(field, text))));
		}
		var circle = "/api/circles/" + fixtures.circle(me).publicId();
		assertRefusesNul(200, text -> json(patch(circle), Map.of("name", text + " crew")));
		assertRefusesNul(201, text -> json(post("/api/circles"), Map.of("name", text)));
		for (var search : List.of("/api/events", "/api/people", "/api/admin/users"))
			assertRefusesNul(200, text -> get(search).param("q", text));

		var target = fixtures.user("Target");
		assertRefusesNul(204, text -> json(post("/api/reports"),
				Map.of("targetType", "USER", "targetId", target.toString(), "reason", "SPAM", "note", text)));
		var report = jdbcTemplate.queryForObject("SELECT id FROM report WHERE reporter_id = ?", Long.class, me);
		assertRefusesNul(200, text -> json(post("/api/admin/reports/" + report + "/resolve"),
				Map.of("resolution", "DISMISSED", "resolutionNote", text)));
		for (var action : List.of("hide", "cancel"))
			assertRefusesNul(204,
					text -> json(post(event.replace("/api", "/api/admin") + "/" + action), Map.of("reason", text)));
		assertRefusesNul(204, text -> json(post("/api/admin/users/" + target + "/suspend"),
				Map.of("until", Instant.now().plus(1, ChronoUnit.DAYS).toString(), "reason", text)));
		assertRefusesNul(204,
				text -> json(post("/api/admin/bans"), Map.of("discordId", "100000000000002170", "reason", text)));
		assertRefusesNul(204, text -> json(delete("/api/push/subscriptions"), Map.of("endpoint", text)));
	}

	/**
	 * Tests that text in any script, with emoji, is stored and returned as sent,
	 * that a description keeps its line breaks, and that both searches find it.
	 */
	@Test
	void testEveryScriptIsStoredAsSent() throws Exception {
		var description = SCRIPTS + "\r\n\t" + SCRIPTS;
		var created = content(
				json(post("/api/events"), event(
						Map.of("title", SCRIPTS, "location", SCRIPTS, "tag", "🎭 ไทย", "description", description))),
				201);
		assertThat(JsonPath.<Map<String, Object>>read(created, "$.body")).containsEntry("title", SCRIPTS)
				.containsEntry("location", SCRIPTS).containsEntry("tag", "🎭 ไทย")
				.containsEntry("description", description);
		assertThat(JsonPath.<List<String>>read(content(get("/api/events").param("q", "👩🏽‍🎤"), 200),
				"$.body.events[*].title")).containsExactly(SCRIPTS);

		assertThat(
				JsonPath.<String>read(content(json(post("/api/circles"), Map.of("name", SCRIPTS)), 201), "$.body.name"))
				.isEqualTo(SCRIPTS);
		var friend = fixtures.user(SCRIPTS);
		fixtures.friends(me, friend);
		assertThat(content(get("/api/people").param("q", "コスプレ Зал"), 200)).contains(friend.toString());
	}

	/**
	 * Tests that times the database would see as equal, or can't hold, are 400s on
	 * create and edit, and that times one microsecond apart are stored.
	 */
	@Test
	void testTimesTheDatabaseCannotTakeAreBadRequests() throws Exception {
		var start = Instant.now().plus(1, ChronoUnit.DAYS).truncatedTo(ChronoUnit.SECONDS);
		var edit = "/api/events/" + fixtures.event(me).publicId();
		for (var times : List.of(Map.of("startsAt", start, "endsAt", start.plusNanos(999)),
				Map.of("startsAt", start.plusNanos(999), "signupOpensAt", start),
				Map.of("startsAt", Instant.MAX.minusSeconds(1), "endsAt", Instant.MAX),
				Map.of("startsAt", Instant.MIN.plusSeconds(1), "signupOpensAt", Instant.MIN))) {
			assertBadRequest(json(post("/api/events"), event(times)));
			assertBadRequest(json(patch(edit), event(times)));
		}

		var apart = Map.of("startsAt", start, "endsAt", start.plusNanos(1000), "signupOpensAt", start.minusNanos(1000));
		var created = content(json(post("/api/events"), event(apart)), 201);
		for (var time : apart.entrySet())
			assertThat(Instant.parse(JsonPath.read(created, "$.body." + time.getKey()))).isEqualTo(time.getValue());
	}

	/**
	 * Tests that a constraint violation is logged with the constraint's name and
	 * nothing of the row, whether Hibernate logs it or the exception is printed, as
	 * a job's failure is. A batch doesn't quote its values either.
	 *
	 * @param output the captured log
	 */
	@Test
	void testAConstraintViolationDoesNotLogTheRow(CapturedOutput output) {
		var event = new Event();
		event.setPublicId(UUID.randomUUID());
		event.setHostId(me);
		event.setStatus(Status.PUBLISHED);
		event.setTitle("Unlogged title");
		event.setLocationText("Unlogged location");
		event.setStartsAt(Instant.now().truncatedTo(ChronoUnit.SECONDS));
		event.setEndsAt(event.getStartsAt());
		event.setTimeZone("UTC");
		event.setLocationVisibility(LocationVisibility.VIEWERS);
		event.setUpdatedAt(event.getStartsAt());
		var circle = new Object[] { me, "Unlogged circle" };

		var check = catchThrowable(() -> eventRepository.saveAndFlush(event));
		var duplicate = catchThrowable(() -> jdbcTemplate
				.batchUpdate("INSERT INTO circle (owner_id, name) VALUES (?, ?)", List.of(circle, circle)));
		check.printStackTrace();
		duplicate.printStackTrace();

		assertThat(check).isInstanceOf(DataIntegrityViolationException.class);
		assertThat(duplicate).isInstanceOf(DataIntegrityViolationException.class);
		assertThat(output.getAll()).contains("SqlExceptionHelper", "event_ends_after_start", "circle_owner_name_key")
				.doesNotContain("Unlogged", "unlogged", "Failing row", me.toString());
	}

	/**
	 * Checks that a request is a 400 with each of {@link #NULS} as its text, and is
	 * accepted with plain text.
	 *
	 * @param accepted the status with plain text
	 * @param request  builds the request with a text
	 */
	private void assertRefusesNul(int accepted, Function<String, MockHttpServletRequestBuilder> request)
			throws Exception {
		for (var text : NULS)
			assertBadRequest(request.apply(text));
		content(request.apply("meetup"), accepted);
	}

	/**
	 * Checks that a request is a 400 in the error envelope.
	 *
	 * @param request the request
	 */
	private void assertBadRequest(MockHttpServletRequestBuilder request) throws Exception {
		ErrorEnvelopeAssert.assertError(mockMvc, signedIn(request), HttpStatus.BAD_REQUEST);
	}

	/**
	 * Performs a request, checks its status and returns its body.
	 *
	 * @param request the request
	 * @param status  the expected status
	 * @return the body
	 */
	private String content(MockHttpServletRequestBuilder request, int status) throws Exception {
		var response = mockMvc.perform(signedIn(request)).andReturn().getResponse();
		assertThat(response.getStatus()).isEqualTo(status);
		return response.getContentAsString(StandardCharsets.UTF_8);
	}

	/**
	 * Signs a request in as the user, with both roles granted and in effect, and
	 * the CSRF token.
	 *
	 * @param request the request
	 * @return the request
	 */
	private MockHttpServletRequestBuilder signedIn(MockHttpServletRequestBuilder request) {
		return request.with(as(me, "ROLE_MODERATOR", "ROLE_ADMIN")).with(csrf());
	}

	/**
	 * Adds a JSON body to a request.
	 *
	 * @param request the request
	 * @param body    the body
	 * @return the request
	 */
	private static MockHttpServletRequestBuilder json(MockHttpServletRequestBuilder request, Map<String, ?> body) {
		return request.contentType(MediaType.APPLICATION_JSON).content(JSON.writeValueAsString(body));
	}

	/**
	 * Returns a valid event body with some fields changed.
	 *
	 * @param changes the fields to set
	 * @return the body
	 */
	private static Map<String, Object> event(Map<String, ?> changes) {
		var body = new HashMap<String, Object>();
		body.put("title", "Photo walk");
		body.put("location", "Hall B");
		body.put("startsAt", Instant.now().plus(1, ChronoUnit.DAYS).toString());
		body.put("timeZone", "UTC");
		body.put("locationVisibility", "VIEWERS");
		body.put("audience", List.of(Map.of("type", "FRIENDS")));
		changes.forEach((field, value) -> body.put(field, value.toString()));
		return body;
	}
}
