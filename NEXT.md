# NEXT.md: strutvane-tooling, branch `ci/macos-not-blocking`

Facts here are checked against git and the gate output; anything the coordinator has not re-run
is *(agent-reported)*.

## Why
GitHub's free plan runs at most five macOS jobs at a time across the org (shared by ~40 repos),
and macOS arm64 capacity was constrained in December 2026: macOS jobs queued for hours or were
cancelled with 0 steps ("The job was not acquired by Runner of type hosted even after multiple
attempts" / "Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer
queue times"). Since "Protect main" requires `verify (macos-latest, node 24)`, every PR waited.
Evidence and numbers: hub `docs/research/2026-12-29-macos-ci-runners.md`.

## Done (on this branch)
- `canonical/.github/workflows/ci.yml` (library) and `canonical/app-template/.github/workflows/ci.yml`:
  - `verify` matrix is Linux + Windows × Node 24/26; steps read the Node version from `env.NODE`.
  - new `verify-macos` job, name `verify (macos-latest, node 24)` (the currently required check
    name), same steps through a YAML anchor (`&verify-steps` / `*verify-steps`). Runs when
    `github.workflow == 'Release'`, on `schedule`, on `workflow_dispatch`, and on pushes to main
    where `RELEASE_ENABLED` is not `true`. Skipped on pull requests: a job skipped by `if` reports
    success, so PRs stop waiting under today's ruleset.
  - new `passed` job (`ci passed`): `if: always()`, needs every gate, runs
    `.github/scripts/check-gates.mjs` with `SKIPPABLE` = `verify-macos` only when macOS isn't due.
  - nightly `schedule` (`23 0 * * *`) + `nightly-report` job (issues: write only) that opens or
    comments on "Nightly CI failed on main".
- `canonical/.github/scripts/check-gates.mjs` (new, synced to library + app-template) and
  `scripts/check-gates.test.mjs`.
- `release.yml` header: macOS is required in the release run; the fallback is a re-run, never a
  skip; the workflow name must stay "Release" (tested).
- tooling's own `.github/workflows/ci.yml`: the same split + `ci passed`.
- `scripts/workflows.test.mjs`, `scripts/manifest.test.mjs`, README, RELEASE-READINESS template.

## Next
1. Coordinator: review, gate 3x, CI green on the PR (its own CI proves the anchor syntax on GitHub).
2. Merge, then `npm run sync` into every target (one PR per repo; auth#46 is superseded by that sync).
3. The lead changes the ruleset (step in the PR body): require `ci passed` instead of the three
   `verify (…, node 24)` checks. Before that, the old names still work.
4. Watch the first nightly run in a few repos; check the issue it opens on a red run.

## How to verify
```bash
npm ci
npm run ci
```
