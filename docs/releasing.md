# Branching & releases

Con-Fuzion uses **trunk-based development with release tags** (decision D-009). There's one long-lived branch,
`main`, and it's always releasable.

## Day-to-day development
- Every change is a short-lived branch off `main`, covering one issue, ideally merged within a few days.
  Branch names follow `CLAUDE.md`: `feat/<scope>-<slug>`, `fix/…`, `chore/…`, `docs/…`, `research/…`.
- Every change reaches `main` through a **squash-merged PR**. The PR title becomes the commit, so it must be a valid
  Conventional Commit.
- Keep branches current by merging or rebasing `main` into them. Never merge one feature branch into another.
- **Unfinished work** merges only when it's harmless. If a feature spans several PRs, the early PRs leave it
  unreachable (no route or menu entry) until the last one wires it in. There's no flag framework and no long-lived
  feature branches.
- **API changes** keep working with the previous version of the app, because people switch only when they tap Refresh
  (D-020). Remove something in a later release than the one whose app stops using it.

## Versions
- Versions follow SemVer tags: `vMAJOR.MINOR.PATCH`. The project stays on `0.x` until the MVP launch, which is
  **`v1.0.0`**.
- Conventional Commits suggest the bump:
  - `feat` → minor
  - `fix` or `perf` → patch
  - `!` or `BREAKING CHANGE` → major (minor while on 0.x)

## Cutting a release (owner only)
1. Check that `main` is green and that its latest commit is what you want to ship.
2. Create the release: GitHub → Releases → *Draft a new release* → new tag `vX.Y.Z` on `main` →
   *Generate release notes* → Publish.
   Or from a terminal: `gh release create vX.Y.Z --target main --generate-notes`.
3. From M6 onward: merging to `main` deploys to **staging**, and publishing a `v*` tag deploys to **prod** through a
   GitHub environment with manual approval. Until M6, a tag only marks the version.

## Hotfixes
- **Normal case:** the fix lands on `main` through a PR, then you tag a new patch release from `main`.
- **When `main` holds unreleased work that mustn't ship yet:**
  1. Cut `release/X.Y` from the last tag: `git switch -c release/X.Y vX.Y.Z`, then push it. The push is expected to
     be **refused**: "Protect release branches" requires its status checks even when a branch is created, and it has
     no bypass, not even for an admin. So the owner first changes one setting: **Settings → Rules → Rulesets →
     Protect release branches → Require status checks to pass → Do not require status checks on creation**. Untested
     until then. Turn it back off once the branch exists: while it's on, anyone with write access could make one.
  2. Fix on `main` first, then open a PR into `release/X.Y` that cherry-picks the fix.
  3. Tag `vX.Y.(Z+1)` on `release/X.Y`.

  Release branches are temporary. Stop using them once `main` ships the next release. The ruleset refuses to delete
  them.

## Protection (GitHub rulesets)
| Ruleset | Applies to | Rules |
|---|---|---|
| Protect main | default branch | PR required (0 approvals, threads resolved), squash only, required checks `conventional-commit` + `gitleaks`, CodeQL with no high-or-worse alerts, no force-push, no deletion |
| Protect release branches | `release/*` | Same rules as `main` |
| Protect release tags | `v*` tags | Only repository admins can create, move or delete tags. The owner's login is one, so the `guard-bash` hook is what stops sessions |

Repository settings: squash merge only, PR title and body as the squash commit message, and head branches are
deleted after merge.

## What Claude sessions may do
- Create branches, push their own branch, and open PRs.
- **Never** merge, create tags or releases, push to `release/*`, or push tags. Sessions use the owner's GitHub login,
  so two different things stop them:
  - **GitHub** refuses a direct push to `main`, and to a `release/*` branch once it exists, whoever makes it.
  - **Only the `guard-bash` hook** and the deny rules in `.claude/settings.json` stop tags, releases and merges, because
    the owner's login is allowed to make them. The hook's test is `.claude/hooks/guard-bash.test.mjs`, which CI runs.
