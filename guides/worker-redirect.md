# Upgrade an existing Worker's redirect handling

Back up your project. From a Builder checkout containing the upgrade, run
`pnpm create:starter --target ../my-app --plan`. Review **all** proposed changes.
Only exact v1.0.0 through v1.0.7 Worker configurations for the base, Commerce,
Media or both modules qualify for automatic flag insertion. If the plan matches
your project, repeat without `--plan` and inspect the diff. Repeat the preview
to check for zero pending writes.

For custom configurations, check the effective `worker.compatibilityFlags` in
`cloudflare.config.ts` yourself, even if a module updated the entrypoint or
bindings. Resolve any deliberate `no_fetch_redirect_error` setting first.
Before compatibility date `2026-12-22`, add `fetch_redirect_error` once, keeping
the date and all other flags. The stock array is
`['nodejs_compat', 'fetch_redirect_error']`.

Restart local development and run `pnpm build` in the app. Check the effective
date and flags in `.cloudflare/output/v1/workers/default/worker.config.json`.
Use the normal deployment approval process to update a running Worker.
