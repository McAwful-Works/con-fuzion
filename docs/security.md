# Security model & per-PR checklist

Summary of the plan's section B11 (security) and B12 (admin). Reviewers (the `reviewer` agent and
`/security-review`) check diffs against the checklist at the bottom. PRs touching any of the areas below get the
`security` label.

## What we protect
| Asset | Why it matters |
|---|---|
| Sessions and accounts | Account takeover lets someone host or join meetups as another person |
| Server membership | Revealing which Discord servers someone is in can out them, so it's used only when the user marks a server discoverable |
| **Where and when people will be** | These are real in-person meetups, so location can be limited to confirmed attendees |
| Attendee and waitlist lists | Visible only to the host and confirmed attendees. Waitlist position is visible only to that user |
| Admin powers | Can hide events and ban users, so they're MFA-gated and audit-logged |
| Secrets | Discord client secret and VAPID private key |

## Threats → controls
| Threat | Control |
|---|---|
| Session theft or fixation | `HttpOnly; Secure; SameSite=Lax` cookie. Session ID rotated on login. Sessions in Valkey with a 14-day idle timeout (the 30-day absolute timeout isn't built yet: `docs/backlog.md`). "Log out everywhere". See [the session cookie](#the-session-cookie) |
| OAuth CSRF / code interception | Spring `state` + PKCE. Exact redirect URI |
| CSRF | `CookieCsrfTokenRepository` on all mutations |
| XSS | React escaping only. User text is plain text: no HTML or Markdown rendering, no `dangerouslySetInnerHTML`. Strict CSP |
| Text that reorders what’s around it (right-to-left names, U+202E) | The server removes U+202A to U+202E from titles, places, descriptions and circle names when saving. The app shows everything a person wrote apart from its own words; Discord names are stored as they are |
| IDOR / broken authorization | Deny by default. Explicit checks in every service method. Public UUIDs. 404 for invisible resources. Authorization matrix tests for events, RSVPs, offers and the security chain; one covering every endpoint × 7 actor types isn't built yet (`docs/backlog.md`) |
| Information leakage | Generic error bodies with a correlation ID. No exception text in responses. No bodies, cookies, tokens, or emails in logs |
| Spam / abuse / floods | Per-user rate limits (Valkey) on every API call. Signed-out requests, sign-in included, have no limit in the app yet: a per-IP limit for them comes with #106, generous enough for a venue behind one address (owner, 2026-12-04), and the WAF's rate rules with M6. The client IP comes from Tomcat's RemoteIpValve, never raw `X-Forwarded-For`; M6 must make CloudFront a trusted hop (plan B10). WAF rate rules. Caps (20 events per host per day, 10 reports per user per day). Single-use invites that expire after 24h. Blocks, reports, suspensions, bans |
| Harassment at meetups | Report → moderator queue. Block. Location hidden until confirmed. Hidden events. Bans by Discord ID that survive account deletion |
| Admin compromise | MODERATOR/ADMIN authority only when Discord `mfa_enabled=true`. Role changes purge sessions. Insert-only `audit_log`. The last ADMIN can't be removed |
| SSRF through push endpoints | The sender POSTs to URLs browsers give us, so a subscription must be `https` on one of four push service hosts (D-014 rule 13), checked on save and again before every send. No redirects, connect and request timeouts. Endpoints are never logged |
| Secret leakage | Secrets Manager → ECS. Hooks block writing or printing secret files. GitHub secret scanning + push protection, plus gitleaks in CI |
| Vulnerable code and dependencies | CodeQL default setup. Dependabot. The dependency gate keeps the dependency surface small |
| Infrastructure exposure | Private subnets for tasks, database, and cache. Least-privilege security groups. TLS everywhere. KMS encryption at rest. OIDC deploy role (no static AWS keys). CloudTrail + GuardDuty |

## Required HTTP headers
```
Content-Security-Policy: default-src 'self'; img-src 'self' https://cdn.discordapp.com; connect-src 'self';
                         object-src 'none'; base-uri 'self'; frame-ancestors 'none'
Strict-Transport-Security: max-age=31536000; includeSubDomains
X-Content-Type-Options: nosniff
Referrer-Policy: strict-origin-when-cross-origin
Permissions-Policy: camera=(self), geolocation=(), microphone=()
```

## The session cookie
The `SESSION` cookie has a `Max-Age` of 30 days (`server.servlet.session.cookie.max-age`, owner, 2026-12-30), so it
**outlives the browser window**. Without one, a browser may drop it when it closes and someone has to sign in with
Discord again the same evening. The cost, which the owner accepted: closing the browser on a shared computer no longer
signs the person out, so they must use sign-out there.

- **The 30 days are the cookie's, not the server's.** The server's limits are unchanged: 14 days without use, sign-out,
  "Log out everywhere", suspensions and bans end a session whatever the browser still holds. A cookie that outlives its
  session gets a 401. The server's own 30-day absolute limit isn't built yet (`docs/backlog.md`).
- **The cookie is written only when the session ID is new**: a new session, or the change at sign-in. It isn't written
  on ordinary requests, so it doesn't renew with use, and `SecurityConfigIntegrationTest` checks that. Every sign-in
  gets the full 30 days. Sign-out clears the cookie with the same `Path`, `HttpOnly`, `Secure` and `SameSite=Lax`.
- **Not built:** renewing the cookie on use and a "remember me" choice.
- The `XSRF-TOKEN` cookie is a session cookie and is out of this rule.

## VAPID keys (Web Push)
The server signs every push with a VAPID key pair (RFC 8292, D-014). The public key is served at `/api/push/key` and
browsers subscribe with it. The private key is a secret: only the owner generates and handles it, never Claude, and
tests make throwaway pairs at run time, so no key or key-shaped fixture is ever committed.

- **Config:** `CONFUZION_VAPID_PUBLIC_KEY` and `CONFUZION_VAPID_PRIVATE_KEY` (`con-fuzion.push.vapid.*`), from Secrets
  Manager in production. Both are base64url: the public key is the uncompressed P-256 point (87 characters), and the
  private key is the raw 32-byte scalar (43 characters). With neither set, push is off: `/api/push/key` is a 404 and
  nothing is sent. Setting only one, a malformed key or a mismatched pair stops startup, and the error never quotes a
  key.
- **The JWT's subject** is `con-fuzion.app.origin`, so production's origin must be the `https` one.
- **Generating a pair** (the owner, on a trusted machine, with OpenSSL 1.1 or later):
  ```sh
  openssl ecparam -name prime256v1 -genkey -noout -out vapid.pem
  # Public key: the last 65 bytes of the SubjectPublicKeyInfo
  openssl ec -in vapid.pem -pubout -outform DER | tail -c 65 | base64 | tr -d '\n=' | tr '/+' '_-'
  # Private key: the 32 bytes after the 7-byte SEC1 header
  openssl ec -in vapid.pem -outform DER | tail -c +8 | head -c 32 | base64 | tr -d '\n=' | tr '/+' '_-'
  ```
  Put both values in Secrets Manager, then delete `vapid.pem` and clear the terminal. Never paste the private key into
  chat, an issue, a commit or a log. `npx web-push generate-vapid-keys` prints the same format, if Node is at hand.
- **Rotating:** see [the incident runbook](runbooks/incident.md#2-rotate-secrets). Browsers subscribed with the old
  public key can't receive pushes signed by the new one, so each must subscribe again. Until the client notices a
  changed key (`docs/backlog.md`), that means the user turning push off and on again on the You page.

## Data minimization & retention
- OAuth scopes are `identify guilds` only. No email. Discord tokens aren't stored after the login sync.
- Ended events and their RSVPs are to be purged after 90 days. **Not built yet:** it comes with M7 (owner,
  2026-12-01), and until then nothing is deleted. Account deletion (also M7) removes the user and their RSVPs and
  cancels their hosted events. The ban record (Discord ID) is kept, and so are reports and the audit log, which hold
  IDs with no foreign keys plus moderators' and reporters' free text, with no retention limit in the MVP (D-015).

## Per-PR security checklist
- [ ] Every new endpoint requires authentication, unless it's explicitly public (only health and `/api/meta/support`).
- [ ] Every service method checks ownership or visibility. Invisible resources return 404.
- [ ] `/api/admin/**` checks roles on the server, and every admin action writes `audit_log`.
- [ ] DTOs validated (lengths, enums, ranges). No string-concatenated SQL.
- [ ] No exception or root-cause text in responses. No bodies, tokens, cookies, or emails logged.
- [ ] No user-controlled HTML rendering. CSP is unchanged or tightened.
- [ ] Discord server membership is used only where `discoverable = true`.
- [ ] Location and attendee data respect `location_visibility` and the attendee rules.
- [ ] No secrets in code, config, tests, or fixtures. New config values come from env or Secrets Manager.
- [ ] Outbound requests go only to allowlisted hosts, never follow redirects, and have timeouts.
- [ ] New dependencies are justified in the PR body.
- [ ] Authorization matrix test updated for new endpoints.
