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

import static org.hamcrest.Matchers.containsString;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotEquals;
import static org.hamcrest.Matchers.matchesPattern;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.forwardedUrl;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.time.ZonedDateTime;
import java.time.format.DateTimeFormatter;
import java.util.HexFormat;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Import;
import org.springframework.http.HttpHeaders;
import org.springframework.test.context.junit.jupiter.web.SpringJUnitWebConfig;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;
import org.springframework.web.servlet.config.annotation.EnableWebMvc;

/**
 * Tests for {@link SpaWebConfig} against the sample SPA in
 * {@code src/test/resources/static}: the fallback, the cache headers, and that
 * {@code /api} is never answered with the SPA shell.
 *
 * @author mcawful
 */
@SpringJUnitWebConfig(SpaWebConfigTest.TestConfig.class)
class SpaWebConfigTest {
	/**
	 * A bare MVC context with only the {@link SpaWebConfig} in it.
	 *
	 * @author mcawful
	 */
	@Configuration
	@EnableWebMvc
	@Import(SpaWebConfig.class)
	static class TestConfig {
	}

	/**
	 * The {@link WebApplicationContext}.
	 */
	@Autowired
	private WebApplicationContext webApplicationContext;

	/**
	 * The {@link MockMvc}.
	 */
	private MockMvc mockMvc;

	/**
	 * Builds the {@link MockMvc}.
	 */
	@BeforeEach
	void setup() {
		mockMvc = MockMvcBuilders.webAppContextSetup(webApplicationContext).build();
	}

	/**
	 * Tests that the root and client-side routes serve the shell, revalidated.
	 *
	 * @param path the request path
	 */
	@ParameterizedTest
	@ValueSource(strings = { "/index.html", "/onboarding", "/events/123/edit", "/events/" })
	void routesServeIndexWithNoCache(String path) throws Exception {
		mockMvc.perform(get(path)).andExpect(status().isOk())
				.andExpect(content().string(containsString("test-spa-shell")))
				.andExpect(header().string("Cache-Control", "no-cache"));
	}

	/**
	 * Tests that the root is sent to the shell.
	 */
	@Test
	void rootForwardsToIndex() throws Exception {
		mockMvc.perform(get("/")).andExpect(forwardedUrl("/index.html"));
	}

	/**
	 * Tests that the service worker is served as itself, revalidated.
	 */
	@Test
	void serviceWorkerIsNotCached() throws Exception {
		mockMvc.perform(get("/sw.js")).andExpect(status().isOk()).andExpect(content().string(containsString("\"sw\"")))
				.andExpect(header().string("Cache-Control", "no-cache"));
	}

	/**
	 * Tests that hashed assets are cached for a year and marked immutable.
	 */
	@Test
	void hashedAssetsAreImmutable() throws Exception {
		mockMvc.perform(get("/assets/app-abc123.js")).andExpect(status().isOk())
				.andExpect(header().string("Cache-Control", "max-age=31536000, public, immutable"));
	}

	/**
	 * Tests that a missing file is a 404 and never the HTML shell.
	 *
	 * @param path the request path
	 */
	@ParameterizedTest
	@ValueSource(strings = { "/assets/missing-abc.js", "/missing.js", "/assets/nope/x.css", "/application.properties",
			"/logback.xml", "/db/migration/x.sql", "/static/index.html", "/%2e%2e/application.properties" })
	void missingFilesAreNotFound(String path) throws Exception {
		mockMvc.perform(get(path)).andExpect(status().isNotFound());
	}

	/**
	 * Tests that {@code /api} paths are never answered with the SPA shell, so they
	 * reach the generic JSON 404 handler.
	 *
	 * @param path the request path
	 */
	@ParameterizedTest
	@ValueSource(strings = { "/api", "/api/", "/api/x", "/api/events/42", "/%61pi/x" })
	void apiPathsAreNeverShadowed(String path) throws Exception {
		mockMvc.perform(get(path)).andExpect(status().isNotFound()).andExpect(content().string(""));
	}

	/**
	 * Tests that a non-GET request to a client route isn't served the shell.
	 */
	@Test
	void postToRouteIsRejected() throws Exception {
		mockMvc.perform(post("/onboarding")).andExpect(status().isMethodNotAllowed());
	}

	/**
	 * Reads the {@code ETag} header of a response.
	 *
	 * @param path the request path
	 * @return the header value
	 */
	private String etagOf(String path) throws Exception {
		MvcResult result = mockMvc.perform(get(path)).andExpect(status().isOk()).andReturn();
		return result.getResponse().getHeader(HttpHeaders.ETAG);
	}

	/**
	 * Tests that every file outside {@code /assets/} has a content {@code ETag} (a
	 * SHA-256 of its bytes) and no {@code Last-Modified}.
	 *
	 * @param path the request path
	 */
	@ParameterizedTest
	@ValueSource(strings = { "/index.html", "/sw.js", "/push-sw.js", "/manifest.webmanifest", "/plans",
			"/events/123/edit" })
	void filesAreCheckedByContent(String path) throws Exception {
		mockMvc.perform(get(path)).andExpect(status().isOk())
				.andExpect(header().string(HttpHeaders.ETAG, matchesPattern("\"[0-9a-f]{64}\"")))
				.andExpect(header().doesNotExist(HttpHeaders.LAST_MODIFIED))
				.andExpect(header().string("Cache-Control", "no-cache"));
	}

	/**
	 * Tests that the ETag is the SHA-256 of the file's bytes, so the same bytes
	 * give the same ETag in any build, and that a client route gets the ETag of
	 * {@code index.html}.
	 */
	@Test
	void etagIsTheHashOfTheBytes() throws Exception {
		var bytes = Files.readAllBytes(Path.of("src/test/resources/static/index.html"));
		var expected = "\"" + HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes)) + "\"";
		assertEquals(expected, etagOf("/index.html"));
		assertEquals(expected, etagOf("/plans"));
		assertNotEquals(expected, etagOf("/sw.js"));
	}

	/**
	 * Tests that the root, which forwards to the shell, ends up with the shell's
	 * ETag and no date.
	 */
	@Test
	void rootGetsTheShellEtag() throws Exception {
		var shell = etagOf("/index.html");
		mockMvc.perform(get("/")).andExpect(forwardedUrl("/index.html"));
		mockMvc.perform(get("/index.html")).andExpect(header().string(HttpHeaders.ETAG, shell))
				.andExpect(header().doesNotExist(HttpHeaders.LAST_MODIFIED));
	}

	/**
	 * Tests that a matching {@code If-None-Match} gets a 304, also in the weak form
	 * a compressing proxy sends back, and a list that contains it.
	 *
	 * @param path the request path
	 */
	@ParameterizedTest
	@ValueSource(strings = { "/index.html", "/sw.js", "/push-sw.js", "/manifest.webmanifest", "/plans" })
	void matchingEtagGets304(String path) throws Exception {
		var etag = etagOf(path);
		mockMvc.perform(get(path).header(HttpHeaders.IF_NONE_MATCH, etag)).andExpect(status().isNotModified());
		mockMvc.perform(get(path).header(HttpHeaders.IF_NONE_MATCH, "W/" + etag)).andExpect(status().isNotModified());
		mockMvc.perform(get(path).header(HttpHeaders.IF_NONE_MATCH, "\"other\", W/" + etag))
				.andExpect(status().isNotModified());
	}

	/**
	 * Tests that a different {@code If-None-Match} gets the file.
	 */
	@Test
	void otherEtagGetsTheFile() throws Exception {
		mockMvc.perform(get("/index.html").header(HttpHeaders.IF_NONE_MATCH, "\"0000\"")).andExpect(status().isOk())
				.andExpect(content().string(containsString("test-spa-shell")));
	}

	/**
	 * Tests that an {@code If-Modified-Since} alone, even one far in the future (a
	 * browser that saw a newer release), gets the file and not a 304. This is the
	 * rollback case: it fails when the files are checked by date.
	 *
	 * @param path the request path
	 */
	@ParameterizedTest
	@ValueSource(strings = { "/index.html", "/sw.js", "/push-sw.js", "/manifest.webmanifest", "/plans" })
	void ifModifiedSinceAloneGets200(String path) throws Exception {
		var future = DateTimeFormatter.RFC_1123_DATE_TIME.format(ZonedDateTime.now().plusYears(10));
		mockMvc.perform(get(path).header(HttpHeaders.IF_MODIFIED_SINCE, future)).andExpect(status().isOk())
				.andExpect(header().exists(HttpHeaders.ETAG));
	}

	/**
	 * Tests that a hashed asset is still revalidated by date, not by content, and
	 * keeps its year-long cache.
	 */
	@Test
	void assetsKeepTheirCacheHeaders() throws Exception {
		mockMvc.perform(get("/assets/app-abc123.js")).andExpect(status().isOk())
				.andExpect(header().string("Cache-Control", "max-age=31536000, public, immutable"))
				.andExpect(header().exists(HttpHeaders.LAST_MODIFIED));
	}
}
