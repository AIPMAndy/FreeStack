# Windows upgrade for existing Builder projects

Use a Builder checkout containing the [Issue #1](https://github.com/AIPMAndy/FreeStack/issues/1) fixes. The fixes apply to new projects. Updating the checkout fixes the generator's path handling for future runs. Running `--add` preserves most existing files and only updates selected shared contracts and dependencies. It will not migrate existing marketing tests, owner setup or Biome platform records.

## Update a copy first

1. Make a private backup of the project, including uncommitted edits. Keep credentials and local state out of Git and the comparison directory. Work on a copy or a review branch.
2. Generate a disposable reference with the updated Builder using the same modules and project name. Use `src/features/installed/*.ts` and `src/commerce/entry.ts` to check what you installed. A seven-module reference is shown below. For a launch studio use `--preset launch-assistant` and your original additions.
3. Compare the following **generated project paths**. Add missing helpers. For each existing file, compare against an untouched reference from your original Builder version first. Replace only unchanged files. Merge local edits by hand and stop on conflicts. Keep your homepage, site settings, metadata, routes, migrations and unrelated dependencies intact.

| Feature | Paths to review together |
| --- | --- |
| Built marketing checks | `tests/marketing/preview.mjs`, `tests/marketing/ssr-contracts.mjs`, `scripts/test.mjs` and `.github/workflows/ci.yml` |
| Media owner setup | `media/owner-setup.mjs`, `media/private-files.mjs`, `media/windows-private.mjs`, `media/owner-setup.md` and `tests/media/owner-contracts.mjs` |
| Deployment paths, including a secrets file on another drive | `scripts/secret-paths.mjs` and `scripts/deployment.mjs` (the owner setup also imports `scripts/secret-paths.mjs`) |
| Local linter | `pnpm-lock.yaml` in the generated project |

For custom CI, build first and set `STARTER_REQUIRE_MARKETING_SSR=true` when running `pnpm run test:marketing`. Without a build, local checks explicitly skip the HTTP test. Acceptance mode fails if the bundle is missing.

### Repair the lock without upgrading dependencies

Confirm that `package.json` pins `@biomejs/biome` to `2.6.11` and that the lockfile version is `9.0`. Copy only the missing entries from the reference lock for `@biomejs/cli-win32-x64` and `@biomejs/cli-android-arm64`. For **each** platform, merge the following three records, preserving the indentation and line endings of the existing lock.

- The `packages` entry with the complete `@2.6.11` suffix, integrity, engines, CPU and OS.
- The dependency name and version under `snapshots → @biomejs/biome@2.6.11 → optionalDependencies`.
- The platform's own `snapshots` entry with the `@2.6.11` suffix and `optional: true`.

Review the diff for duplicate keys and unrelated changes. Keep the project's own importer, Commerce SDK and other pins. If you use a different Biome version, use its matching package metadata. Install with the frozen lock in a clean copy without an old `node_modules` directory.

### Owner files

On Windows use NTFS and Windows PowerShell 5.1. The setup checks the Windows user SID and a protected ACL that grants access only to that user. Use a new private directory outside the repository. In **Properties → Security → Advanced**, verify the owner, disable inheritance and allow only your own account. Check each input file separately. Existing owner folders and active, legacy or pending credentials must also pass. If you cannot confirm ownership or access, stop. The command will not change existing permissions. Avoid links, junctions and shared folders. On macOS and Linux keep files at `0600` and private owner directories at `0700`.

## Local verification in PowerShell

Use Node 24, pnpm 10.34.5 and a clean shell with no service credentials. From the updated Builder checkout run the following. Use a fresh target on each run. The owner tests use generated fixture data and a simulated deployment. No cloud login or provider keys are needed.

```powershell
$ErrorActionPreference = 'Stop'
function Invoke-BuilderCheck {
    & pnpm @args
    if ($LASTEXITCODE -ne 0) { throw "pnpm failed with exit code $LASTEXITCODE" }
}
$env:CF_SEND_TELEMETRY = 'false'
$env:CLOUDFLARE_CF_FETCH_ENABLED = 'false'
$env:STARTER_COMMERCE_ACTIVE = 'false'
Invoke-BuilderCheck exec node --test scripts/windows.test.mjs scripts/marketing-preview.test.mjs
$target = Join-Path ([IO.Path]::GetTempPath()) ("Builder 示例 " + [guid]::NewGuid())
$modules = 'image,tts,media,marketing,commerce,agent-api,a7s'
Invoke-BuilderCheck create:starter --target $target --name demo-local --modules $modules --plan
if (Test-Path $target) { throw 'Plan unexpectedly created a project' }
Invoke-BuilderCheck create:starter --target $target --name demo-local --modules $modules
Invoke-BuilderCheck create:starter --target $target --add $modules
```

Expect zero writes on the final run. The generator checks also exercise the explicit `--preset launch-assistant` ZIP, a project without samples and a customized legacy project. Run the following in the reference and then again with `$target` set to your updated project copy. Omit checks for modules you did not install.

```powershell
Push-Location $target
try {
    Invoke-BuilderCheck install --frozen-lockfile
    Invoke-BuilderCheck run lint
    Invoke-BuilderCheck run typecheck
    Invoke-BuilderCheck run build
    Invoke-BuilderCheck run test:core
    Invoke-BuilderCheck run test:commerce
    $env:STARTER_COMMERCE_FIXTURE = (Get-Location).Path
    Invoke-BuilderCheck run test:media
    $env:STARTER_REQUIRE_MARKETING_SSR = 'true'
    Invoke-BuilderCheck run test:marketing
    Invoke-BuilderCheck run test:marketing
} finally {
    Remove-Item Env:STARTER_COMMERCE_FIXTURE, Env:STARTER_REQUIRE_MARKETING_SSR -ErrorAction SilentlyContinue
    Pop-Location
}
```

On Windows x64 confirm the ACL test runs. Both marketing runs must exercise the built HTTP routes, including the missing article's 404 and noindex response, and exit without leaving a preview listener. The seven-module example has no film sample, so the full film test skips. A launch studio needs local FFmpeg, ffprobe and Python 3 for that test. Review the final diff before applying the same changes to your working project.
