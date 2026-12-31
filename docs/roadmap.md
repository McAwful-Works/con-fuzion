# Roadmap

The coordinator session keeps this file up to date. GitHub Milestones and Issues are the source of truth;
this file is a one-glance summary. Issues for M2–M7 are written as each milestone approaches. Status values: `todo` · `in progress` · `in review` · `done`.

| Milestone | Work package | Status | Issue / PR |
|---|---|---|---|
| **Setup** | Dev workflow: CLAUDE.md files, agents, skills, hooks, docs, CI checks | done | McAwful-Works/con-fuzion#1 |
| | Repo public, `main`/release rulesets, CodeQL, trunk-based releases (D-007, D-009) | done | #14, #16, #20 |
| **M0** Foundation | Backend build tooling: wrapper jar, Spring Boot 4, Gradle 9, JDK 25 toolchain, Spotless, coverage gate, backend CI | done | #7 → #19 |
| | Backend runtime foundation: Flyway, Valkey sessions, per-user rate limits, safe error bodies, docker-compose | done | #8 → #21 |
| | Frontend scaffold: Vite + React + TS PWA, Tailwind, Vitest, lint, asset check, frontend CI | done | #9 → #15 |
| **M1** Discord auth | API contract for `/api/me` and `/api/me/guilds`, D-010 error envelope, bulk PUT | done | #10 → #25 |
| | Discord sign-in, user upsert, guild sync, CSRF, sessions (+ `open-in-view` off) | done | #11 → #28, #29 |
| | Sign-in and onboarding screens (+ failed-sign-in message, generated logout, case-insensitive sort) | done | #12 → #27, #30 |
| | Serve the built PWA from the backend jar | done | #13 → #24 |
| | Playwright end-to-end tests against the jar with a fake Discord | done | #31 → #32 |
| **M2** Social + events | API contracts: social graph (D-011) and events (D-012) | done | #34 → #41, #35 → #42 |
| | Backend social: invite links, people search, circles, block cutoff (+ blocks keep other invites) | done | #36 → #47, #49 |
| | Backend events: create/edit/cancel, the one visibility rule, feed | done | #37 → #50 |
| | Frontend social: friends, QR invites, invite accept page, circles, blocking | done | #38 → #45 |
| | Frontend events: feed + Hosting, create/edit with audience picker, event detail | done | #39 → #48 |
| | End-to-end tests for M2 flows (block break check) | done | #40 → #51 |
| | Fixes found along the way: e2e rate limits; session-ID race on sign-in (500s for up to 14 days) | done | #43, #44 → #46 |
| **M3** FCFS RSVP | API contract: joining, the waitlist, attendees, spots, My schedule (D-013) | done | #53 → #57 |
| | Backend: atomic claim, waitlist, auto-promotion, block cutoff, capacity edits, My schedule, `/spots`, join limit (split in three) | done | #54 → #59, #60, #61 |
| | Frontend: join/leave, waitlist, live spots, host attendee list, My schedule | done | #55 → #58 |
| | End-to-end tests for M3 flows (capacity-guard break check) | done | #56 → #62 |
| **M4** Notifications | API contract: offers, the inbox, push subscriptions (D-014) | done | #64 → #71 |
| | Backend offers: a deadline, accept and decline, the expiry job, capacity raises send offers | done | #65 → #76 |
| | Backend inbox: event-change and cancel triggers, friend-accepted, 1-hour reminders, block cleanup | done | #66 → #75 |
| | Backend Web Push: VAPID keys and subscriptions, then the sender (split in two) | done | #67 → #79, #80 |
| | Frontend: offers with a countdown and the offer window, then the inbox and unread badge (split in two) | done | #68 → #73, #74 |
| | Frontend: push opt-in and service worker push handler, then the install hint (split in two) | done | #69 → #77, #78 |
| | End-to-end tests for M4 flows (expiry-job break check) | done | #70 → #81 |
| **M5** Safety & admin | API contract: roles, reports, moderation, the insert-only audit log (D-015) | done | #83 → #90 |
| | Backend: roles from `user_role` behind the Discord MFA gate, refused sign-ins, the audit log reader, maintenance mode | done | #84 → #92 |
| | Backend: reports and the moderation queue, then hide, unhide and moderator cancel (split in two) | done | #85 → #93, #94 |
| | Backend: user search and suspensions, then bans (split in two) | done | #86 → #96, #99 |
| | Frontend: report sheet, the 2FA note, hidden, refused and maintenance states | done | #87 → #91 |
| | Frontend: the admin area: queue and report detail, then search and suspend, then bans, roles and the audit log (split in three) | done | #88 → #95, #97, #98 |
| | End-to-end tests for M5 flows (hidden-event break check) | done | #89 → #100 |
| **M5.5** UI redesign | D-017 and the approved mockups in `docs/design/` | done | #111 → #125 |
| | Option A design tokens, fonts and dark mode (ink text on coral, lighter dark-mode control borders) | done | #112 → #126 |
| | App shell and the five-place navigation (old routes redirect) | done | #113 → #127 |
| | Backend: spots left and "why you can see this" on events, then Discover search and filters (`security`) | done | #114 → #130, #115 → #132 |
| | Frontend: the event card and Discover (split in two), then My plans | done | #116 → #137, #142; #117 → #148 |
| | Frontend: the event page and the time-zone picker | done | #118 → #133, #119 → #131 |
| | Frontend: host a meetup (split in three: layout, preview, details and when; spots and audience; the phone steps) | done | #120 → #141, #144, #146 |
| | Frontend: welcome and onboarding (split in two), moderation (split in two), cover photos by tag (CSS placeholders until the owner adds licensed photos) | done | #122 → #139, #143; #123 → #140, #145; #124 → #149 |
| | Frontend: People, then the Inbox and You (split in three) | done | #121 → #147, #152, #153 |
| | Polish found in the post-M5.5 screenshot run: the filter chips' scrollbar, and a fallback for broken server icons | done | #155 → #156 |
| | Fix found along the way: sign-in redirect loop when a session ends while the app is open | done | #128 → #129 |
| **M5.6** Calendar | D-018 and the round 4 mockups in `docs/design/` | done | #157 → #161 |
| | A month calendar in My plans (split in two: the shared month grid, then the view) | done | #158 → #162, #163 |
| | Pick the start date on a calendar when hosting (plans grouped by the meetup's time zone) | done | #159 → #165 |
| | Add to calendar: .ics and a Google Calendar link (`security`) | done | #160 → #164 |
| **Before M6** Manual test and fixes | D-019: the art rule means no generative-AI images; code-built graphics are allowed | done | #167 → #169 |
| | App icons rendered by a committed script, so the app can be installed | done | #168 → #170 |
| | A session whose user no longer exists ends and answers 401 (`security`) | done | #171 → #178 |
| | Pages centred on wide screens, each new page opened at its top (`security`) | done | #172 → #180 |
| | Host form: the date on Review, the leave prompt, errors, calendar days; then the Edit form after a failed refetch | done | #173 → #179, #181 → #184 |
| | Inbox and offline wording: answered offers, friend names, counts, a meetup opened offline | done | #174 → #187, #189 → #190 |
| | Moderation: why an event is hidden, then Unsuspend, Hide or Unhide by state and one scrollbar (both `security`) | done | #185 → #186, #176 → #188 |
| | The Security check on `main`: two old test-report findings ignored (`security`) | done | #183 |
| | Inbox start times in the event's time zone, and no "Accept before…" on an answered offer | done | #175 → #194 |
| | The event page keeps room for the spot counts (without it, end-to-end test 43 failed at random), then warns that an event is full before they do | done | #191, #193 → #195; #196 → #197 |
| | A failed background refetch of `/me` (other than maintenance's 503) keeps the open page and what's typed in it (`security`) | done | #182 → #199 |
| | Owner decisions: removed guests, audit log names, card times, "You" or "Settings" | done | #177 |
| | An Inbox entry for someone the host removes (`security`) | done | #201 → #207 |
| | The audit log's IDs link to the Users search (`security`) | done | #202 → #206 |
| | "You" is the page's name everywhere | done | #203 → #205 |
| **M6** AWS deploy | Container image: multi-stage `Dockerfile`, non-root, image build and Trivy scan in CI | done | #102 → #108 |
| | Terraform bootstrap (state, GitHub OIDC roles), then the account baseline (CloudTrail, GuardDuty, alarms, budget) (split in two) | done | #103 → #109, #110 |
| | The bootstrap runbook before its first apply, and the budget's gross cost (`security`) | done | #209 → #211 |
| | The hooks cover AWS, Terraform and the GitHub API (`security`) | done | #210 → #212 |
| | From the codebase review: privacy choices hold against concurrent changes, and invites show a generic avatar (`security`) | done | #214 → #220 |
| | From the codebase review: sign-in fails closed, and the API docs need a session (`security`) | done | #215 → #219 |
| | From the codebase review: bad input is a 400, pushes stop at sign-out, and an ended event can't be cancelled (`security`) | done | #217 → #218 |
| | From the codebase review: roles are checked on every request, and the audit log hides reports about the reader (`security`) | done | #216 → #226 |
| | From the codebase review: one `SIGN_IN_REFUSED` row per Discord ID and cause per hour (owner, 2026-12-04; `security`) | done | #227 → #231 |
| | From the codebase review: an event in a time zone the browser doesn't know no longer breaks the app | done | #228 → #232 |
| | From the codebase review: an action tapped offline fails at once instead of running later | done | #229 → #233 |
| | From the codebase review: failed refetches keep the page, edits start from a fresh copy, ended meetups aren't "cancelled" | done | #230 → #240 |
| | From the codebase review: a stalled push service can't stop the jobs, and pushes expire when their moment passes (`security`) | done | #235 → #241 |
| | From the codebase review: the reminder job skips busy meetups, promotions write in one statement, and Inbox reads can't deadlock | done | #236 → #239 |
| | From the codebase review: push on this device means the server pushes here, and only to the person signed in (`security`) | done | #237 → #238 |
| | From the reviews of #238 and #240: a host's event page loads once, the edit form can't hang, and push isn't shown on when unconfirmed | done | #242 → #244 |
| | The container's base images refreshed, Ubuntu's updates installed on every image build (owner, 2026-12-30), and Dependabot watching the `Dockerfile` (`security`) | done | #252 → #253 |
| | From the codebase review: a note says when a new version of the app is ready, and only a tap reloads it (D-020; owner, 2026-12-30) | done | #257 → #261 |
| | From the codebase review: My plans says when it shows a saved copy on a slow connection | done | #258 → #263 |
| | From the codebase review: the sign-in cookie lasts 30 days, not until the browser closes (owner, 2026-12-30; `security`) | done | #259 → #264 |
| | From the codebase review: a rolled-back release reaches browsers that saw the newer one | done | #260 → #262 |
| | From the codebase review: each page has its own title, and a link moves the focus to the new page | done | #266 → #271 |
| | From the codebase review: a press never loses the keyboard's place, while it saves or once its button is gone | done | #267 → #272, #274 |
| | From the codebase review: usable at 400% zoom, on a phone held sideways and in high contrast | done | #269 → #273 |
| | From the codebase review: screen readers hear joins, offers and what a confirmation does | done | #268 → #276 |
| | From the codebase review: names and titles can't scramble the text around them | done | #270 → #277, #278 |
| | Network, Aurora, Valkey and the secret containers (waits on the owner applying `infra/bootstrap`) | todo | #104 |
| | ECS, the ALB, CloudFront, WAF, certificates and alarms | todo | #105 |
| | Client IP behind CloudFront, Valkey TLS and logging for AWS | todo | #106 |
| | Build, push and deploy to staging and prod, and the first-deploy runbook | todo | #107 |
| **M7** Polish + launch gates | accessibility, account deletion, the 90-day purge of ended events and their RSVPs (owner, 2026-12-01), donation links, artist assets (including icons to replace #170's), legal pages, load test, security pass, a manual push check on staging (a real iPhone from the Home Screen, plus Chrome and Firefox, with the production VAPID keys), and the new version note on that iPhone (Refresh with a half-filled meetup asks first), and an accessibility check by hand of what no test shows (a screen reader, with the steps in #276; right-to-left names in Safari and Firefox; Windows high contrast themes; a phone with a notch held sideways; and a form field with the keyboard open on a real Android phone) | todo | — |
