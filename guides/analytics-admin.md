# Owner analytics

[简体中文](analytics-admin.zh-CN.md) · [Collection and consent](growth.md)

## Preview before setup

The full FreeStack preset includes the `a7s` module. If your project omitted it,
run `pnpm create:starter --target ../my-product --add a7s` from the `a7s-builder` checkout.
The generator preserves existing files. For projects created before owner analytics,
review and merge the `src/server.ts` and `cloudflare.config.ts` changes separately.

Open `/analytics-preview?lang=en` after signing in to the demo or using the
unprotected local preview. No Access application, workspace key or model credentials
are needed. This page always uses synthetic data, with network reads blocked by CSP.
Change the date range, select a chart metric, use the arrow keys on the curve, and
expand a channel row. Check the evidence before copying a task to a local agent.
Choose **Connect A7s Analytics**, enter your own hostname (for example,
`studio.example.org`) and select **Copy setup task**. The local draft task includes
the hostname, settings, secret names and test steps. Keep credentials, URL
parameters and email addresses out of the hostname field.
Choose **Skip for now** to close setup. The developer-only `/starter-owner` remains local.

All analytics pages accept `lang=en|zh|ja|ko|de|fr|es|pt`. The official demo
only shows the sample. On a small screen, open the menu to return to the studio.

## Authorize one owner

Keep the existing settings in `site.config.json`. Set `analytics.domain` to
the exact lowercase HTTPS hostname without a port or path. It supplies
`A7S_DOMAIN` even when collection is off. Add a top-level `analyticsAdmin`
object. Choose **one** sign-in method for this deployment.

* **Existing account.** If the Commerce account service is already active, use
  `{"enabled":true,"auth":"account","read":false}`. Sign in at `/account`
  with the designated address and select its personal account. The Worker checks
  the deployed Commerce origin and environment, the current browser session,
  personal ownership and the login fingerprint for the separately designated email.
  A team role, agent bearer token or another personal account cannot grant access.
* **Cloudflare Access.** Use
  `{"enabled":true,"auth":"access","team":"TEAM_SLUG","aud":"APPLICATION_AUD","read":false}`.
  Use the team subdomain alone and the application's 64-character hexadecimal
  audience tag. Configure one self-hosted application on the exact hostname
  covering `/admin` and `/api/admin/analytics` with the same AUD. Allow only
  the owner. Leave the public product and preview outside this application.
  The Worker checks the [Access application JWT](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/)
  against the team's public signing keys, issuer, audience, lifetime and email.
  It caches public keys for up to one minute.

Store **`A7S_OWNER_EMAIL`** as a Worker secret in the approved environment.
The settings generate `A7S_ADMIN_AUTH` and, for Access, `A7S_ACCESS_TEAM`
and `A7S_ACCESS_AUD`. Use a separate authorized deployment for each hostname.
No change to the existing login, billing or collection settings is required.

Open `/admin?lang=en` directly. Self-hosted sites configured for Access
also show **Owner sign-in** in the studio and sample preview.
Both the document and the read endpoint check authorization independently.
`GET /api/config` returns `canAdmin: true` only with a verified owner identity.
A public config request may lack the Access assertion. The Worker can also
verify the signed `CF_Authorization` cookie if present. Without either, enter via
`/admin`. A demo code grants no owner access. A 403 means the owner identity or
hostname did not pass verification. Sign out via the account or Access application.

## Read an existing site

1. Confirm the registered domain and exact case-sensitive API site ID.
   Keep the public installation key separate. Set `analyticsAdmin.siteId`
   (`A7S_SITE_ID`) and `analyticsAdmin.read` to `true`.
2. Choose an authorized read-only key under A7s Analytics Settings → API Keys.
   It reads the entire workspace. Supply it only as Worker secret
   **`A7S_STATS_API_KEY`**. Keep all secret values out of source files, logs,
   browser fields and agent tasks. No server collection key or share token is needed.
3. Run `pnpm typecheck` and `pnpm deploy:check` in the generated project.
   The second command is a local dry run. After an independently authorized
   deployment with the bindings, open `/admin`. Check the domain and time zone
   against A7s Analytics. Verify collection and consent separately using the [setup guide](https://a7s.ai/agent.md).

Set `read` to `false` and redeploy to stop reads while keeping owner setup.
Set `enabled` to `false` and redeploy to close owner access. Remove unneeded
Worker secrets and revoke unused keys separately. Collection has its own switch.
To terminate an Access session before its signed token expires, revoke it at the
identity provider and Access, and disable the owner binding if immediate Worker
denial is needed.

## Interpret the results

The Worker calls only the [read API](https://a7s.ai/docs/api.md). It requires one
matching site across ID and domain and rechecks the site, range and timezone
on each report. Only 7, 14 or 30 completed days are allowed. Comparisons use
the preceding equal-length window. Every read checks site membership. Complete
reports may be reused in the same Worker isolate for 30 seconds. One cold report
uses up to 19 API calls shared with the workspace quota. There is no polling.
Respect the retry countdown. A missing section or a dash means unavailable.
Shorten the period if raw events have expired. Daily unique counts are estimates.

* **Visitors receiving files** uses `top.visitors` over the whole period
  filtered by `event:is:asset_download_success` and `lens=human`. The Worker
  hides inconsistent or unavailable results. The daily curve is never added
  to estimate people. [Cookieless identifiers](https://a7s.ai/docs/privacy-options.md)
  rotate at UTC midnight, so the same person can be counted on multiple days.
* **File deliveries** counts occurrences after a complete file reaches the browser.
  Saving locally cannot be confirmed. **Preset previews** counts `demo_sample_ready`.
  People, AI requests, visitors referred by AI and other bot visits have separate
  meanings. Revenue appears only with a reported net USD amount and `hasRevenue`.
* **Verified live results** requires a non-demo deployment, an audited success
  handler and `analyticsAdmin.verifiedFrom` (`A7S_LIVE_VERIFIED_FROM`), the first
  complete verified local date in `YYYY-MM-DD`. The whole period must qualify.
  The Worker reads `studio_render_completed` with `real_completion_v1` present and
  `mode` absent. See [the provenance contract](growth.md). Setup adds no events.
* **What to try** compares file deliveries per 100 human views across the top
  three channels by visitors. It flags a gap only with at least two channels with
  100+ views and positive deliveries, a complete report and a low ratio below 80%
  of the high one. The relative gap is one minus the lower ratio divided by the
  higher one, using unrounded counts. If people received files but no human
  previews were recorded, check event rollout dates and consent before testing
  channel changes. The leading session entry for each channel is context, not
  proof that the entry caused delivery. Inspect the page and mobile action first.
  Only approved static paths and standard dimension labels are shown. No raw
  referrers, visitor identifiers or customer details are sent to the browser.

Copying includes the displayed aggregate evidence. Review before sharing it with
any agent. The dashboard never runs an agent, publishes content, creates sites or
funnels, or calls a paid model.

## Local checks

Run `pnpm test` from the FreeStack repository for synthetic signed Access tokens, personal sessions
and Stats API doubles. In a newly generated project with `a7s` installed, run
`pnpm install --frozen-lockfile`, `pnpm typecheck`, `pnpm deploy:check` and
`pnpm exec playwright test tests/admin.spec.ts`. Set `STUDIO_TEST_CHROME=true`
to use an isolated installed Chrome and `ANALYTICS_SCREENSHOTS` to an external
directory for screenshots. Browser tests exercise the real local demo gate and
offline preview. The owner view uses intercepted local responses. These checks
do not verify a live identity provider, deployment or production data.
