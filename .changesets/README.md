# Changesets

Add a Markdown card in `.changesets/<short-slug>.md` for any pull request that introduces a user-visible change (CLI behavior, templates, modules, website, or public docs).

Skip creating a changeset for internal-only refactoring, test-only additions, or CI maintenance that does not affect users.

## Card Format

```md
---
type: feat   # breaking | feat | fix | docs
bump: patch  # major | minor | patch
---

One complete English sentence summarizing the user-visible change.

Optional additional context, upgrade notes, or external contributor credit:
Thanks @handle (#12).
```

## Rules

1. **`type`** must be one of `breaking`, `feat`, `fix`, or `docs`.
2. **`bump`** must be one of `major`, `minor`, or `patch`.
   - `type: breaking` requires `bump: major`.
   - Any card with `bump: major` is grouped under **Breaking Changes**.
3. **First line of the body** must be a single, plain-spoken, complete English sentence ending with `.`, `!`, or `?` (validated with `Intl.Segmenter('en', { granularity: 'sentence' })`).
4. Separate any optional additional details from the first line with a blank line.
5. Credit external contributors at the end when applicable: `Thanks @handle (#12).`

## Prerelease (RC) to Stable Graduation

- Because preparing an RC (for example, `pnpm release:prepare --version 1.0.3-rc.1`) consumes the pending `.changesets/*.md` cards into the RC's `CHANGELOG.md` entry, graduating that RC to a stable release (`1.0.3`) requires adding **at least one new changeset card** before running `pnpm release:prepare` again.
- The generated stable release notes only include the newly added card(s), so add a summary card for the stable launch and repeat any breaking-change or upgrade notes introduced in the RC that users upgrading from the previous stable release should see.

## Commands

- Validate existing cards, version alignment, and `CHANGELOG.md`:
  ```sh
  pnpm release:check
  ```
- Preview the next release without modifying files:
  ```sh
  pnpm release:prepare --dry-run
  ```
- Prepare a release (consumes cards, bumps versions, prepends `CHANGELOG.md`):
  ```sh
  pnpm release:prepare
  ```
- Extract release notes for a specific tag:
  ```sh
  pnpm release:notes v1.0.2
  ```
