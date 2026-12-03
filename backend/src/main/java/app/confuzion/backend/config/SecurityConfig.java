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

import java.io.IOException;
import java.net.http.HttpClient;
import java.time.Duration;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.http.converter.FormHttpMessageConverter;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.AuthenticationException;
import org.springframework.security.oauth2.client.OAuth2AuthorizedClient;
import org.springframework.security.oauth2.client.endpoint.RestClientAuthorizationCodeTokenResponseClient;
import org.springframework.security.oauth2.client.http.OAuth2ErrorResponseErrorHandler;
import org.springframework.security.oauth2.client.registration.ClientRegistrationRepository;
import org.springframework.security.oauth2.client.web.DefaultOAuth2AuthorizationRequestResolver;
import org.springframework.security.oauth2.client.web.OAuth2AuthorizationRequestCustomizers;
import org.springframework.security.oauth2.client.web.OAuth2AuthorizedClientRepository;
import org.springframework.security.oauth2.core.OAuth2AuthenticationException;
import org.springframework.security.oauth2.core.http.converter.OAuth2AccessTokenResponseHttpMessageConverter;
import org.springframework.security.oauth2.core.user.OAuth2User;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.access.intercept.AuthorizationFilter;
import org.springframework.security.web.authentication.logout.HttpStatusReturningLogoutSuccessHandler;
import org.springframework.security.web.csrf.CookieCsrfTokenRepository;
import org.springframework.security.web.csrf.CsrfFilter;
import org.springframework.security.web.csrf.CsrfToken;
import org.springframework.security.web.header.HeaderWriterFilter;
import org.springframework.security.web.header.writers.ReferrerPolicyHeaderWriter.ReferrerPolicy;
import org.springframework.security.web.savedrequest.NullRequestCache;
import org.springframework.security.web.util.matcher.AnyRequestMatcher;
import org.springframework.web.client.RestClient;

import app.confuzion.backend.repository.UserRoleRepository;
import app.confuzion.backend.service.DiscordOAuth2UserService;
import jakarta.servlet.DispatcherType;
import jakarta.servlet.Filter;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import tools.jackson.databind.json.JsonMapper;

/**
 * Spring Security: Discord sign-in, sessions, CSRF and security headers
 * ({@code docs/security.md}).
 * <ul>
 * <li>Deny by default. {@code /api/admin} routes need MODERATOR or ADMIN, as
 * listed, and the rest of {@code /api/admin} is denied: signed out is a 401,
 * signed in without the role a 403 (D-015). A session's MODERATOR or ADMIN
 * counts only while {@code user_role} still holds it
 * ({@link StoredRolesFilter}).</li>
 * <li>Public: health, the OAuth endpoints, and {@code GET} or {@code HEAD} of
 * anything outside {@code /api} except the API docs. That is only ever the SPA
 * (its shell, assets and deep links), and {@code /error}, which answers a
 * direct request with a 404. The API docs are springdoc's {@code /v3/api-docs}
 * (and {@code /v3/api-docs/swagger-config}), {@code /v3/api-docs.yaml},
 * {@code /swagger-ui.html} and {@code /swagger-ui/**}.</li>
 * <li>An unauthenticated {@code /api} request gets a 401 and a failed CSRF
 * check a 403, never a redirect. Both go through {@code /error}, so the body is
 * the standard error envelope (D-010).</li>
 * <li>CSRF: the {@code XSRF-TOKEN} cookie, echoed in the {@code X-XSRF-TOKEN}
 * header on every mutation.</li>
 * <li>Discord access tokens are used once, at login, and never stored: there is
 * no authorized-client store and the principal carries only our user ID.</li>
 * </ul>
 *
 * @author mcawful
 */
@Configuration(proxyBeanMethods = false)
public class SecurityConfig {
	/**
	 * The path the SPA's "Sign in with Discord" button links to, followed by the
	 * registration ID.
	 */
	public static final String AUTHORIZATION_BASE_URI = "/api/oauth2/authorization";

	/**
	 * The OAuth redirect (callback) path pattern.
	 */
	public static final String LOGIN_PROCESSING_URL = "/api/login/oauth2/code/*";

	/**
	 * The single-session logout path ({@code POST}, with CSRF). It answers 204.
	 */
	public static final String LOGOUT_URL = "/api/auth/logout";

	/**
	 * Where a failed sign-in lands: the SPA sign-in page, which shows an error.
	 */
	public static final String LOGIN_FAILURE_URL = "/welcome?login=failed";

	/**
	 * Where a refused sign-in (a ban or a suspension) lands: the same page with one
	 * neutral message that says neither which (D-015 rule 5).
	 */
	public static final String LOGIN_REFUSED_URL = "/welcome?login=refused";

	/**
	 * The moderator role, as {@code hasRole} names it ({@code ROLE_MODERATOR}).
	 */
	public static final String MODERATOR = "MODERATOR";

	/**
	 * The admin role, as {@code hasRole} names it ({@code ROLE_ADMIN}).
	 */
	public static final String ADMIN = "ADMIN";

	/**
	 * The Content-Security-Policy.
	 */
	private static final String CONTENT_SECURITY_POLICY = "default-src 'self'; img-src 'self' https://cdn.discordapp.com; "
			+ "connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";

	/**
	 * The Permissions-Policy. The camera is for QR scanning.
	 */
	private static final String PERMISSIONS_POLICY = "camera=(self), geolocation=(), microphone=()";

	/**
	 * One year, the HSTS max age.
	 */
	private static final long HSTS_MAX_AGE_SECONDS = Duration.ofDays(365).toSeconds();

	/**
	 * The connect and read timeout for every call to Discord at login, the token
	 * exchange included.
	 */
	private static final Duration DISCORD_TIMEOUT = Duration.ofSeconds(5);

	/**
	 * Builds the security filter chain.
	 *
	 * @param http                         the {@link HttpSecurity}
	 * @param clientRegistrationRepository the {@link ClientRegistrationRepository}
	 * @param userService                  the {@link DiscordOAuth2UserService}
	 * @param userRoleRepository           the {@link UserRoleRepository}, to check
	 *                                     a session's roles
	 * @param jsonMapper                   the {@link JsonMapper}, for the
	 *                                     maintenance response
	 * @param maintenance                  whether maintenance mode is on
	 *                                     ({@code con-fuzion.maintenance})
	 * @return the {@link SecurityFilterChain}
	 * @throws Exception when the configuration fails
	 */
	@Bean
	SecurityFilterChain securityFilterChain(HttpSecurity http,
			ClientRegistrationRepository clientRegistrationRepository, DiscordOAuth2UserService userService,
			UserRoleRepository userRoleRepository, JsonMapper jsonMapper,
			@Value("${con-fuzion.maintenance:false}") boolean maintenance) throws Exception {
		var authorizationRequestResolver = new DefaultOAuth2AuthorizationRequestResolver(clientRegistrationRepository,
				AUTHORIZATION_BASE_URI);
		authorizationRequestResolver
				.setAuthorizationRequestCustomizer(OAuth2AuthorizationRequestCustomizers.withPkce());

		var csrfTokenRepository = CookieCsrfTokenRepository.withHttpOnlyFalse();
		csrfTokenRepository.setCookieCustomizer(cookie -> cookie.secure(true).sameSite("Lax"));

		http.authorizeHttpRequests(authorize -> authorize
				// /error renders the envelope for 401s and 403s; "/" forwards to the SPA shell.
				.dispatcherTypeMatchers(DispatcherType.ERROR, DispatcherType.FORWARD).permitAll()
				// ActuatorAccessFilter keeps every actuator endpoint except health
				// loopback-only.
				.requestMatchers("/api/actuator/**").permitAll()
				.requestMatchers(AUTHORIZATION_BASE_URI + "/**", LOGIN_PROCESSING_URL).permitAll()
				// Admin (D-015): ADMIN-only routes, then the moderator routes, and every other
				// /api/admin route is denied. A role is granted only with Discord MFA on. The
				// {captures} need a character, where * would also match an empty segment.
				.requestMatchers(HttpMethod.POST, "/api/admin/bans").hasRole(ADMIN)
				.requestMatchers(HttpMethod.DELETE, "/api/admin/bans/{discordId}").hasRole(ADMIN)
				.requestMatchers(HttpMethod.GET, "/api/admin/users/{userId}/roles").hasRole(ADMIN)
				.requestMatchers(HttpMethod.PUT, "/api/admin/users/{userId}/roles").hasRole(ADMIN)
				.requestMatchers(HttpMethod.DELETE, "/api/admin/users/{userId}/roles").hasRole(ADMIN)
				.requestMatchers(HttpMethod.GET, "/api/admin/audit").hasRole(ADMIN)
				.requestMatchers(HttpMethod.GET, "/api/admin/reports", "/api/admin/reports/{reportId}",
						"/api/admin/users")
				.hasAnyRole(MODERATOR, ADMIN)
				.requestMatchers(HttpMethod.POST, "/api/admin/reports/{reportId}/resolve",
						"/api/admin/events/{eventId}/hide", "/api/admin/events/{eventId}/unhide",
						"/api/admin/events/{eventId}/cancel", "/api/admin/users/{userId}/suspend",
						"/api/admin/users/{userId}/unsuspend")
				.hasAnyRole(MODERATOR, ADMIN).requestMatchers("/api/admin", "/api/admin/**").denyAll()
				.requestMatchers("/api/**").authenticated()
				// The API docs aren't part of the SPA, so they need a session too.
				.requestMatchers("/v3/api-docs/**", "/v3/api-docs.yaml", "/swagger-ui/**", "/swagger-ui.html")
				.authenticated()
				// Everything else outside /api is the SPA. Controllers must map under /api, or
				// this rule makes a
				// GET of theirs public.
				.requestMatchers(HttpMethod.GET, "/**").permitAll().requestMatchers(HttpMethod.HEAD, "/**").permitAll()
				.anyRequest().authenticated())
				.oauth2Login(oauth2 -> oauth2.loginPage("/")
						.authorizationEndpoint(
								endpoint -> endpoint.authorizationRequestResolver(authorizationRequestResolver))
						.loginProcessingUrl(LOGIN_PROCESSING_URL)
						.tokenEndpoint(endpoint -> endpoint.accessTokenResponseClient(tokenResponseClient()))
						.userInfoEndpoint(endpoint -> endpoint.userService(userService))
						.authorizedClientRepository(new NoTokenStore()).successHandler(SecurityConfig::onLoginSuccess)
						.failureHandler(SecurityConfig::onLoginFailure))
				.logout(logout -> logout.logoutUrl(LOGOUT_URL)
						.logoutSuccessHandler(new HttpStatusReturningLogoutSuccessHandler(HttpStatus.NO_CONTENT)))
				.csrf(csrf -> csrf.spa().csrfTokenRepository(csrfTokenRepository))
				.addFilterAfter(loadCsrfToken(), CsrfFilter.class)
				// Authorization, and everything after it, sees only the roles still stored.
				.addFilterBefore(new StoredRolesFilter(userRoleRepository), AuthorizationFilter.class)
				.requestCache(cache -> cache.requestCache(new NullRequestCache()))
				.exceptionHandling(exceptions -> exceptions.authenticationEntryPoint(
						(request, response, e) -> response.sendError(HttpStatus.UNAUTHORIZED.value())))
				.sessionManagement(sessions -> sessions.sessionFixation(fixation -> fixation.changeSessionId()))
				.headers(headers -> headers.contentSecurityPolicy(csp -> csp.policyDirectives(CONTENT_SECURITY_POLICY))
						// Sent on every response: browsers ignore it over plain HTTP, and behind the
						// ALB the
						// request's own scheme isn't a reliable signal.
						.httpStrictTransportSecurity(hsts -> hsts.includeSubDomains(true)
								.maxAgeInSeconds(HSTS_MAX_AGE_SECONDS).requestMatcher(AnyRequestMatcher.INSTANCE))
						.referrerPolicy(referrer -> referrer.policy(ReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN))
						.permissionsPolicyHeader(permissions -> permissions.policy(PERMISSIONS_POLICY)));
		// Maintenance mode sits just after the header writer, so its 503 carries the
		// security headers, and before everything that could answer or act first: the
		// CSRF check (a 403), sign-in and logout, and authorization (a 401 or 403). So
		// every /api request gets the same 503, signed in or not, and none reaches the
		// database. The session is only loaded lazily, so it isn't read either.
		if (maintenance)
			http.addFilterAfter(new MaintenanceFilter(jsonMapper), HeaderWriterFilter.class);
		return http.build();
	}

	/**
	 * Creates the {@link RestClient} for Discord's API, with timeouts so a slow
	 * Discord can't hold a login open.
	 *
	 * @return the {@link RestClient}
	 */
	@Bean
	RestClient discordRestClient() {
		return RestClient.builder().requestFactory(discordRequestFactory()).build();
	}

	/**
	 * Creates the client for the token exchange. Its {@link RestClient} is set up
	 * as Spring Security sets up its own (the same converters and error handler),
	 * with the timeouts added.
	 *
	 * @return the {@link RestClientAuthorizationCodeTokenResponseClient}
	 */
	private static RestClientAuthorizationCodeTokenResponseClient tokenResponseClient() {
		var errorHandler = new OAuth2ErrorResponseErrorHandler();
		var client = new RestClientAuthorizationCodeTokenResponseClient();
		client.setRestClient(RestClient.builder().requestFactory(discordRequestFactory())
				.configureMessageConverters(converters -> converters.addCustomConverter(new FormHttpMessageConverter())
						.addCustomConverter(new OAuth2AccessTokenResponseHttpMessageConverter()))
				.defaultStatusHandler(HttpStatusCode::isError, (request, response) -> errorHandler
						.handleError(request.getURI(), request.getMethod(), response))
				.build());
		return client;
	}

	/**
	 * Creates the request factory for calls to Discord: the JDK's client, which
	 * follows no redirects, with timeouts.
	 *
	 * @return the {@link JdkClientHttpRequestFactory}
	 */
	private static JdkClientHttpRequestFactory discordRequestFactory() {
		var requestFactory = new JdkClientHttpRequestFactory(
				HttpClient.newBuilder().connectTimeout(DISCORD_TIMEOUT).build());
		requestFactory.setReadTimeout(DISCORD_TIMEOUT);
		return requestFactory;
	}

	/**
	 * Sends a new user to onboarding and everyone else to the home page.
	 *
	 * @param request        the {@link HttpServletRequest}
	 * @param response       the {@link HttpServletResponse}
	 * @param authentication the new {@link Authentication}
	 * @throws IOException when the redirect fails
	 */
	static void onLoginSuccess(HttpServletRequest request, HttpServletResponse response, Authentication authentication)
			throws IOException {
		var firstLogin = authentication.getPrincipal() instanceof OAuth2User user
				&& Boolean.TRUE.equals(user.getAttribute(DiscordOAuth2UserService.FIRST_LOGIN_ATTRIBUTE));
		response.sendRedirect(firstLogin ? "/onboarding" : "/");
	}

	/**
	 * Sends a sign-in refused for a ban or a suspension to its neutral page, and
	 * every other failed sign-in to the usual one. Neither says why.
	 *
	 * @param request   the {@link HttpServletRequest}
	 * @param response  the {@link HttpServletResponse}
	 * @param exception the {@link AuthenticationException}
	 * @throws IOException when the redirect fails
	 */
	static void onLoginFailure(HttpServletRequest request, HttpServletResponse response,
			AuthenticationException exception) throws IOException {
		var refused = exception instanceof OAuth2AuthenticationException oauth
				&& DiscordOAuth2UserService.SIGN_IN_REFUSED.equals(oauth.getError().getErrorCode());
		response.sendRedirect(refused ? LOGIN_REFUSED_URL : LOGIN_FAILURE_URL);
	}

	/**
	 * Returns a filter that loads the CSRF token on every request, so the
	 * {@code XSRF-TOKEN} cookie is set before the SPA's first mutation (Spring
	 * otherwise loads it lazily).
	 *
	 * @return the {@link Filter}
	 */
	private static Filter loadCsrfToken() {
		return (request, response, chain) -> {
			if (request.getAttribute(CsrfToken.class.getName()) instanceof CsrfToken token)
				token.getToken();
			chain.doFilter(request, response);
		};
	}

	/**
	 * An {@link OAuth2AuthorizedClientRepository} that stores nothing, so the
	 * Discord access and refresh tokens are dropped once the login's user lookup
	 * has used them. Spring's default would keep them in memory or in the session.
	 *
	 * @author mcawful
	 */
	static final class NoTokenStore implements OAuth2AuthorizedClientRepository {
		/**
		 * Always finds nothing.
		 *
		 * @param <T>                  the client type
		 * @param clientRegistrationId the registration ID
		 * @param principal            the principal
		 * @param request              the {@link HttpServletRequest}
		 * @return {@code null}
		 */
		@Override
		public <T extends OAuth2AuthorizedClient> T loadAuthorizedClient(String clientRegistrationId,
				Authentication principal, HttpServletRequest request) {
			return null;
		}

		/**
		 * Discards the client and its tokens.
		 *
		 * @param authorizedClient the {@link OAuth2AuthorizedClient}
		 * @param principal        the principal
		 * @param request          the {@link HttpServletRequest}
		 * @param response         the {@link HttpServletResponse}
		 */
		@Override
		public void saveAuthorizedClient(OAuth2AuthorizedClient authorizedClient, Authentication principal,
				HttpServletRequest request, HttpServletResponse response) {
			// Intentionally empty: tokens are never stored.
		}

		/**
		 * Has nothing to remove.
		 *
		 * @param clientRegistrationId the registration ID
		 * @param principal            the principal
		 * @param request              the {@link HttpServletRequest}
		 * @param response             the {@link HttpServletResponse}
		 */
		@Override
		public void removeAuthorizedClient(String clientRegistrationId, Authentication principal,
				HttpServletRequest request, HttpServletResponse response) {
			// Intentionally empty: nothing is stored.
		}
	}
}
