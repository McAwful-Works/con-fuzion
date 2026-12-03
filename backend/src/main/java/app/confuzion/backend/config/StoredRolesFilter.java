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
import java.util.Set;
import java.util.UUID;

import org.springframework.security.core.context.SecurityContext;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.util.function.SingletonSupplier;

import app.confuzion.backend.repository.UserRoleRepository;
import jakarta.servlet.Filter;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.ServletRequest;
import jakarta.servlet.ServletResponse;

/**
 * Keeps a session's {@code ROLE_MODERATOR} and {@code ROLE_ADMIN} only while
 * the user still holds that role in {@code user_role} (D-015). A role change
 * deletes the user's sessions, but a sign-in that read the roles before the
 * change can save its session after the purge, still holding the old role; this
 * takes that role away on every request.
 * <p>
 * The request sees the session's authentication minus each role the user no
 * longer holds. Nothing is added: a role granted since the sign-in waits for
 * the next one, as does the MFA rule. The session itself is left as it is, so a
 * role granted back counts again. The check runs once per dispatch (an error
 * dispatch after a refusal is a second one), only when something reads the
 * authentication and only when it holds one of the two roles, so a plain user's
 * session costs no query. Every {@code /api/admin} rule and every read of the
 * session's roles ({@code HttpUtil.isModerator}, {@code HttpUtil.isAdmin},
 * {@code /api/me}) sees the narrowed authentication. The principal's own
 * authorities aren't narrowed, so role checks read only the authentication's.
 * <p>
 * It runs on every dispatch, an error dispatch included, so no dispatch sees
 * the session's roles unchecked.
 *
 * @author mcawful
 */
final class StoredRolesFilter implements Filter {
	/**
	 * The authorities that come from {@code user_role}.
	 */
	private static final Set<String> GRANTED = Set.of("ROLE_" + SecurityConfig.MODERATOR,
			"ROLE_" + SecurityConfig.ADMIN);

	/**
	 * The {@link UserRoleRepository}.
	 */
	private final UserRoleRepository userRoleRepository;

	/**
	 * Creates the filter.
	 *
	 * @param userRoleRepository the {@link UserRoleRepository}
	 */
	StoredRolesFilter(UserRoleRepository userRoleRepository) {
		this.userRoleRepository = userRoleRepository;
	}

	/**
	 * Replaces the request's security context with one that is checked against
	 * {@code user_role} the first time it is read.
	 *
	 * @param request  the request
	 * @param response the response
	 * @param chain    the rest of the chain
	 * @throws IOException      when the chain fails
	 * @throws ServletException when the chain fails
	 */
	@Override
	public void doFilter(ServletRequest request, ServletResponse response, FilterChain chain)
			throws IOException, ServletException {
		var strategy = SecurityContextHolder.getContextHolderStrategy();
		var session = strategy.getDeferredContext();
		strategy.setDeferredContext(SingletonSupplier.of(() -> narrow(session.get())));
		chain.doFilter(request, response);
	}

	/**
	 * Returns the context with each granted role the user no longer holds taken
	 * out.
	 *
	 * @param context the session's context
	 * @return the same context when it holds no granted role, else a new one
	 */
	private SecurityContext narrow(SecurityContext context) {
		var authentication = context.getAuthentication();
		if (authentication == null
				|| authentication.getAuthorities().stream().noneMatch(held -> GRANTED.contains(held.getAuthority())))
			return context;
		var stored = userRoleRepository.findRoles(UUID.fromString(authentication.getName())).stream()
				.map(role -> "ROLE_" + role.name()).toList();
		var narrowed = SecurityContextHolder.getContextHolderStrategy().createEmptyContext();
		narrowed.setAuthentication(authentication.toBuilder()
				.authorities(authorities -> authorities.removeIf(
						held -> GRANTED.contains(held.getAuthority()) && !stored.contains(held.getAuthority())))
				// The builder marks the token authenticated: keep what it was.
				.authenticated(authentication.isAuthenticated()).build());
		return narrowed;
	}
}
