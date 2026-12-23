---
name: 'release-checklist'
description: 'Use when cutting a BabyPanda release — version bump, tagging, or publishing. Covers the tag-triggered GitHub release workflow, the CLI binary smoke test, and the separate web deploy.'
disable-model-invocation: false
---

# Cutting a release

Releases are tag-triggered: pushing a tag matching `v*.*.*` runs `.github/workflows/release.yml`, which builds the CLI binary, smoke-tests `./packages/cli/bin/babypanda help`, and publishes a GitHub release. Web deploys are separate: pushes to `main` touching `packages/web/**` run `deploy-web.yml` (GitHub Pages).

## Steps

1. Start from a clean, up-to-date `main`; confirm the working tree is clean.
2. Verify locally before tagging:
   ```bash
   bun install
   bun run type-check
   bun run lint
   bun test            # per package dir or root
   bun run compile
   ./packages/cli/bin/babypanda help   # smoke test
   ```
3. Bump the version. Confirm which manifest carries the release version (root `package.json` and `packages/cli/package.json`) and bump it there.
4. Commit the version bump, then tag and push:
   ```bash
   git tag v<version>
   git push origin v<version>
   ```
5. Watch `release.yml` in GitHub Actions; confirm the smoke test passes and the GitHub release is published.

## Don'ts

- Don't tag without a local green verification run.
- Don't hand-edit the GitHub release; the workflow creates it.
- Don't forget: web changes deploy via `deploy-web.yml` on `main`, not the tag.
