# NEXT.md: strutvane-tooling, branch `fix/refuse-unversioned`

Facts here are checked against git and the gate output; anything the coordinator has not re-run
is *(agent-reported)*.

## Why
With `RELEASE_ENABLED=true`, merging a feature PR into a never-versioned add-on would stage its
`0.0.0` as `latest`: the only version below it on npm is the `0.0.0-reserved.N` placeholder, so
"never move latest backwards" doesn't catch it (lesson in hub HANDOFF §5, 2026-12-09).

## Done
- `canonical/.github/scripts/publish-if-new.mjs`, version first, checked before any npm call and
  again in the pure `decide()`; both are green skips, never failures:
  - `0.0.0` and any `0.0.0-*` / `0.0.0+*` (`isPlaceholderVersion`);
  - pending changesets: top-level `*.md` in `.changeset/` except `README.md`; ids that pre mode
    lists in `pre.json` `changesets` count as consumed; an unreadable `pre.json` consumes nothing
    (fails closed). Sub-folders such as `.changeset/pre/` are ignored.
- 409 handling, trusted publishing, provenance and the dist-tag logic are unchanged.
- `release.yml` header comment mentions the new skips.
- Tests in `scripts/publish-if-new.test.mjs` (pure + end-to-end with the fake npm).

## Next
1. Coordinator: re-run the gate 3x, review, merge the PR.
2. Then `npm run sync` into the package repos (each repo's own PR). Note: on `main` today the
   archived repos (cli, contracts, core, devkit) and logs hold pending changesets, so after sync
   their release job would skip until `changeset version` runs there.

## How to verify
```bash
npm ci
npm run ci
```
