# A7s Analytics setup and local iteration

[简体中文](growth.zh-CN.md)

## Existing site

Open the existing site's local preview. Run the scan from the FreeStack repository.

```sh
pnpm growth site --target ../existing-site
```

The local scan identifies the framework, probable tracking for common vendors
and candidate layouts or actions to inspect. Check the reported files, the
deployed domain, the current consent gate, and the actual success handlers. A
partial scan needs follow-up in the editor. Keep the existing tag, event names,
proxy, settings, business copy and history. A7s Analytics can run alongside the old tool.
History imports are optional and use the site's own Settings → Import history.

Review an event table and the primary funnel with the owner before editing. For
a document editor the table might look like this.

| Event | Confirmed action | Properties |
| --- | --- | --- |
| `draft_created` | The server persisted a draft and returned success. | None |
| `draft_exported` | The complete export reached the browser. | None |

Primary funnel for the example: landing page `/` → `draft_created` →
`draft_exported`. Use the site's existing names for equivalent actions.
Use an operation id that survives the site's retries as a **local** dedupe key.
Keep keys, document contents, identifiers, contact details and payment
payloads out of tracking calls and URLs. Check the A7s Analytics script's page and
referrer collection against the site's routing and consent policy.

A refusal can end the workflow without writing files.

```sh
pnpm growth site --target ../existing-site --decision skip
```

Once the owner confirms the exact hostname, events and funnel, reuse an
authorized A7s Analytics site's public install tag and matching storage setting. Check
for an existing site in the approved workspace first. For a new site the
owner can complete the prefilled dashboard registration on an isolated
deployed hostname. Localhost is for preview, fixture assertions and test
builds.

For a site without A7s Analytics, create one adapter in its existing framework.

```sh
pnpm growth site --target ../existing-site --decision authorize \
  --domain preview.example.org --site-key s_REPLACE_WITH_PUBLIC_SITE_KEY --cookieless true \
  --events draft_created,draft_exported --landing / --tag-file public/starter-a7s.mjs
```

Use the frontend's normal module import path for the chosen adapter. Call
`start(consentGranted)` once from the shared browser entry after that site's
consent gate. Call `track('draft_created', localOperationKey)` only in the
approved success handler. The adapter caps the payload at the approved name.
It suppresses the same event and operation key for the lifetime of the
document. For resumable flows, call from the original committed transition and
keep the key in the site's own operation state across refreshes. The page
should start fresh with collection disabled when a visitor withdraws consent.
The adapter checks HTTPS and exact hostname and uses the configured cookieless
setting. For a registered alias, explicitly choose that exact hostname.

The diagnosis reports candidate mount locations without printing their keys.

| Status | Owner action |
| --- | --- |
| `single_static_tag` | Compare the tag with the authorized site's Install page. Supply its exact public key and Cookieless setting. Verify one script in the rendered head before wiring events into the same tag. |
| `duplicate_a7s_tags` | Inspect the listed templates and keep one approved installation per rendered page. Keep the site's consent gate and other analytics. |
| `conflicting_a7s_configuration` | Match the authorized hostname and public key against A7s Analytics Install. Review the listed locations and conflicting fields, then rerun diagnosis. |
| `a7s_configuration_unverified` | Resolve dynamic environment variables, proxy paths or conditional templates. Verify the rendered head with consent enabled and disabled before reusing a tag. |

A matching `reuse_existing_a7s` writes no files. For example, use the exact
public key from the approved Install page in this command:

```sh
pnpm growth site --target ../existing-site --decision authorize \
  --domain preview.example.org --site-key s_REPLACE_WITH_PUBLIC_SITE_KEY --cookieless true
```

Preserve CSP, consent, storage mode and any proxy. For framework placement
and historical imports, use the [official setup guide](https://a7s.ai/agent.md).

Run the existing project's checks. The CLI only adds its adapter and does not
patch custom pages. Repeating it preserves the adapter. To turn off an adapter
created by FreeStack, pass `--decision disable --tag-file public/starter-a7s.mjs`.
For a custom or pre-existing tag, update its own consent and deployment
configuration with the site owner's approval. Open the prefilled funnel from
the local output only if the owner confirmed it. The owner can save it in the
dashboard. Site creation and funnel saving need separate grants and plan slots.

## Generated product

Preview the sample first. The local owner settings are available through the
A7s Analytics link in the developer preview. The module defaults to collection off. To
prepare an isolated deployment from the `a7s-builder` checkout, select `--add a7s`
if the project omitted the module, then run:

```sh
pnpm growth site --target ../my-product --decision authorize \
  --domain preview.example.org --site-key s_REPLACE_WITH_PUBLIC_SITE_KEY --cookieless true
```

For previous generated projects, review and add the `A7S_DOMAIN` binding to
their existing Cloudflare config when upgrading the analytics code. Existing
files take precedence during incremental generation. Use the same
`analytics.domain`, site key and cookieless setting from the approved
environment. `--decision disable` switches collection off in the config.
Use separate registrations for each environment. Review how the deployed
app handles consent before enabling. Full collection data and read
credentials stay outside the distributed product.

When setup reports `a7s_module_required`, run
`pnpm create:starter --target ../my-product --add a7s`, preview and authorize
again. `existing_configuration_requires_review` lists mismatched fields.
Compare those fields with the authorized A7s Analytics site. An intentional change of
registration requires reviewing and updating the old settings before retrying.

| Funnel step | When it counts | Properties |
| --- | --- | --- |
| Landing page `/` | The official script sees a page view. | Script defaults |
| `demo_sample_ready` | The browser displays a successful prebuilt preview response, once per result. | `mode=demo`, enum `feature` |
| `asset_download_success` | After full verified bytes are handed to the browser, once per asset in that preview. | `mode=demo`, enum `asset` |

The archive and assets keep their existing event and fields. Failed or
cancelled attempts contribute zero. Refresh alone opens no result and
replays zero custom events. Prebuilt results contribute to Demo usage
only. For a product with live generation, approve a distinct event emitted
after the live result is available. Keep any existing business-specific
name and count only the intended operation. The product's own `/agent.md`
documents its optional API.

## Check real event receipt

Use the authorized isolated deployed hostname. Record a baseline, complete a
sample action once, then repeat the same download and refresh. Wait for
collection to catch up. Allow at least 30 seconds between identical Stats
API queries because answers may be cached. The same result after 30 seconds
can still reflect ingestion delay. In A7s Analytics use the Events view or
the [Stats API](https://a7s.ai/docs/api.md): count `metric=events` filtered
by the event name. This reports occurrences. The dashboard funnel uses
visitor counts. When testing with an automated browser, review the filtered
other-bot visits in `ai-readers` separately. A collection HTTP 202 confirms
acceptance, while a zero in the human/AI event buckets can coexist with an
other-bot visit. A filtered other-bot visit does not give the number of
events that browser sent. Check the install status independently via the
site's Install page.

Use `pnpm growth read-event --config /path/to/local-read.json` for the two
aggregate readbacks. The local JSON contains `read: "authorized"`, the
internal `siteId`, its approved `domain`, an `event` name and `from`/`to`
calendar dates. Copy the exact API site ID, preserving its case and any
`st_` prefix present. The CLI matches one authorized registration by ID and
hostname and checks the site, dates and timezone in both Stats responses.
`invalid_site_id` indicates a value that cannot be used as a single URL path
segment. If the site is missing or ambiguous, verify both values for the
authorized registration before retrying.

A built-in event returns `prebuilt_sample` or `asset_delivery`.
Other event names without a supplied meaning return `unclassified`. The
response includes `cacheWindowSeconds` for planning the next readback. Provide
an authorized workspace Stats API key through
`A7S_STATS_API_KEY` in the local environment. A wrong site, missing grant or
quota limit is reported as such. Repeat after the provided retry interval
when applicable. Share only sanitized count and version evidence.

## Draft local fixes from real behavior data

Run on demand with the owner's existing local agent. The owner can configure
a recurrence in that agent if it already supports scheduling. Runs pause
with the machine. The agent runs locally without a new background service or a model hosted by FreeStack. Review the latest owner-confirmed **live** revision
first. Use complete days in the site time zone and the same instrumentation
through each comparison. An approved, owner-local example config:

```json
{
  "read": "authorized",
  "siteId": "ExampleOpaqueSiteId",
  "domain": "preview.example.org",
  "landing": "/",
  "activation": "demo_sample_ready",
  "eventMeaning": "prebuilt_sample",
  "minimumLandingViews": 100,
  "targetEventsPerLandingView": 0.2,
  "from": "2026-12-06",
  "to": "2026-12-10",
  "lastRelease": {
    "ownerConfirmed": true,
    "revision": "f17e000",
    "date": "2026-12-04",
    "days": 3
  }
}
```

Keep this config and the API key in the owner's local environment, outside
tracked files. The key can read its whole workspace. The workflow only matches
and queries the approved site. Omit `lastRelease` when nothing shipped.
Run `pnpm growth cmo --config /path/to/local-goal.json`. Use
`eventMeaning: "asset_delivery"` with `asset_download_success` for an export
goal. Samples and exports each have their own comparisons and suggestions. If the
measurement has already been independently verified, `eventVerified: true`
allows a zero in a complete, adequately sized window to inform the proposal.

For a real generation goal, approve a distinct event emitted exclusively
after the live provider confirms a usable result. From the site's existing
authorized tracker, emit a marker only at that verified transition. Keep the
operation ID local and deduplicate retries in the site's success handler.

```js
window.a7s?.('studio_render_completed', { real_completion_v1: true })
```

Set `activation: "studio_render_completed"`, `eventMeaning: "real_completion"`
and `realCompletion: { "ownerVerified": true, "verifiedFrom": "2026-12-01" }`
in the local CMO config. Use the first complete day with the audited hook and
marker. The local `read-event` command accepts the same provenance settings
with `event` in place of `activation`. Both queries require the marker key and
exclude rows carrying `mode`, including legacy demo rows. Omit that marker
entirely from demo, export and unknown paths. Windows before verification or
beyond raw retention cannot support a live comparison. If the API refuses
the provenance query, check the filters and retention before proceeding.

A result with 200 landing pageviews and 20 preview occurrences measures
0.10 events per view against a 0.20 goal. These independent totals are a
signal for inspection rather than a sequential conversion rate. If the
old page hides the trial action at the bottom, preview it near the product
description and review the one change. The CMO waits for complete windows and
enough sample before proposing another change after a release. Keep the actual
site aggregates private. Use sanitized counts if the owner authorizes sending
them to an existing model.

### Preview and draft

Have the local agent edit a dedicated `cmo/…` branch of an isolated private test
checkout, run its local preview and show the diff. Keep customer data, analytics
output and tool credentials out of the change, tests and logs. Use the test
repository's approved `pnpm test` command to check the candidate. The base
branch should already be available locally at the authorized remote revision.
The local draft config contains `base`, `head`, and, for the optional draft
step, `repo` as the exact GitHub owner/name, `environment: "isolated-test"`,
`draft: "authorized"` and `reviewedRevision` set to the complete SHA checked
by the preview. Confirm the repository's existing CI is suitable for test
changes before pushing to it.

For an internal acceptance draft, add optional `draftTitle` and `draftBody`
fields to the same local config. For example:

```json
{
  "draftTitle": "[Internal acceptance · synthetic data · do not deploy] Sample preview label",
  "draftBody": "Internal acceptance only. Synthetic data. Do not deploy.\n\nThe isolated preview and local tests passed."
}
```

```sh
pnpm growth preview --target ../private-test-checkout --config /path/to/local-draft.json
pnpm growth draft --target ../private-test-checkout --config /path/to/local-draft.json
```

The draft step checks the exact private repository and current GitHub
write permission, reruns tests, checks the base, pushes only the selected
preview revision and reads back the draft. A rerun on the same branch reads
the existing pull request, including a closed one, so you can recover after
an interruption without creating another draft. An open draft retains its
original title and body. The site owner decides what gets published and
records the live revision for the next comparison.

## Reproduce with test data

Run `pnpm test` from the FreeStack repository. The fixtures use a minimal old HTML site with
Google Analytics and existing copy, an empty generated project, mocked A7s Analytics
aggregates and a local Git repository with a simulated GitHub response. They
exercise skip, conflicting configuration, missing credentials, permission
and quota failures, retries, bot classification and post-release comparison.
The CMO fixture moves the existing sample CTA, verifies the HTML diff, runs
the fixture's real test command and recovers its single simulated draft after
an interrupted response. It does not create a GitHub PR.

Run the generated full preset's `pnpm test:e2e` to replay sample and download
actions with a local stub. Real provider or deployment evidence requires the
authorized isolated setup above.
