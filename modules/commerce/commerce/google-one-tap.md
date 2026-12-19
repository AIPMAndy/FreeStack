# Add Google One Tap to email sign-in

[简体中文](google-one-tap.zh-CN.md) · [Commerce setup](setup.md)

One Tap is off by default. Enable it if you want visitors to sign in with a Google account on `/account` without a password or a trip to their inbox. Keep email links available for visitors who dismiss the prompt or cannot reach Google.

**Choosing a Google button.** With One Tap alone, the Google Identity Services (GIS) button opens a popup and returns the result to JavaScript. [Google’s platform table](https://developers.google.com/identity/gsi/web/guides/supported-browsers) requires redirect mode for the Sign in with Google button on iOS. The One Tap prompt has separate browser support.

If you have returning paid customers, serve iOS users or need explicit account linking, we recommend also enabling the site's existing redirect OAuth flow. It replaces the popup button and keeps the One Tap prompt. Both Google options use the same Google identity. Email sign-in can open a different account even with the same address. Use the original sign-in method to access previous purchases.

## 1. Find your site's origin

Use the intended HTTPS origin for a new site. On an existing Commerce site, check that you can sign in by email. Keep `STARTER_COMMERCE_ACTIVE=true`, the current database, mode, `STARTER_COMMERCE_ORIGIN` and mail settings.

From the generated project, run this read-only command with your Cloudflare profile.

```sh
pnpm run deploy --profile default --discover-url
```

The default deployment uses the exact `workers.dev` address in the returned `origin`, for example `https://my-store.my-team.workers.dev`. It must match `STARTER_COMMERCE_ORIGIN`. Copy the HTTPS scheme and host only. Leave out the trailing slash, `/account`, query and fragment.

## 2. Set up Google Auth Platform

Open [Google Auth Platform → Clients](https://console.cloud.google.com/auth/clients). Use the project selector at the top to select the site's project or choose **New project**. Use separate projects for testing and production. If Google Auth Platform is already configured, check the audience and continue to step 3.

For a new setup, click **Get started** and follow [Google's setup guide](https://support.google.com/cloud/answer/15544987?hl=en).

1. Under **App information**, enter the site name and choose a **User support email** you monitor.
2. Under **Audience**, choose **External** for a public site. **Internal** limits access to your organization. **Personal** allows only the creator and cannot be changed to External later.
3. Under **Contact information**, enter an email address for Google notices.
4. Under **Finish**, review the policy. If you agree, accept it, click **Continue**, then **Create**.

## 3. Register the site's address

1. In **Clients**, open the site's existing **Web application** client. To create one, click **Create client**, select **Web application** and enter a name.
2. Click the **upper Add URI** under **Authorized JavaScript origins**. Paste the exact origin from step 1. Add each additional origin on its own row.
3. Leave the lower **Authorized redirect URIs** section empty for a new One Tap client. Keep any existing entries on a shared client.
4. Click **Create** or **Save**. Copy the entire **Client ID**, including `.apps.googleusercontent.com`. One Tap needs neither the client secret nor Google's downloaded JSON file.

[Google's client settings](https://support.google.com/cloud/answer/15549257?hl=en) can take 5 minutes to a few hours to take effect.

**Testing.** [Google exempts basic sign-in](https://support.google.com/cloud/answer/15549945?hl=en) from the test user list and seven-day authorization expiry when the app requests only basic identity information. Additional OAuth scopes can change these rules.

**Public launch.** In [Audience](https://console.cloud.google.com/auth/audience), choose **Publish app** when ready and confirm **In production**. In [Branding](https://console.cloud.google.com/auth/branding), check the homepage, privacy policy, terms and authorized domains. Follow [Google's brand and domain verification steps](https://developers.google.com/identity/verification/authentication-verification) to display your app name or logo. Registering a JavaScript origin alone does not verify domain ownership.

## 4. Enable One Tap in your deployment

Set the flag in the terminal that runs the build and deployment, or in the actual CI deployment job. Putting it only in `.dev.vars` has no effect on the build.

```sh
export STARTER_COMMERCE_GOOGLE_ONE_TAP=true
```

Add `COMMERCE_GOOGLE_ID` with the full client ID to the **existing, complete** runtime JSON file referenced by `$SECRET_FILE`. Keep all other required entries. Store this file outside the repository with permissions `0600`. The site sends the client ID to browsers. Keep the rest of the file private.

Run the local check with the same build settings.

```sh
pnpm run deploy:check --profile default --secrets-file "${SECRET_FILE:?Set the path to your deployment JSON first}" && echo "Local check passed"
```

Confirm that `Bindings require` includes `COMMERCE_GOOGLE_ID` and the command prints **Local check passed** (exit code `0`). The script checks the file after the dry run prints its success message. It cannot verify Google's client settings. Once deployment is approved, use your usual release process with the same flag and updated file.

## 5. Check the deployed site

1. Open `/api/commerce/status` on the HTTPS site. Look for `"status": "ready"`, `"canEmail": true` and `googleOneTapClientId` matching your Web client ID.
2. While signed out, open `/account` and choose a Google account. If your browser hides the prompt, use the Google sign-in button. Confirm that the account dashboard opens and stays signed in after a reload.
3. Sign out and reopen `/account`. Dismiss the prompt if it appears, then sign in by email. The local HTTP preview does not enable One Tap.

If the [prompt stays hidden](https://developers.google.com/identity/gsi/web/guides/features), check browser permissions and the Google session. A recent dismissal can suppress it. For an origin error, compare the browser address to the registered origin and check that the ID belongs to that client. The status field `canGoogle` only indicates redirect OAuth.

**Optional redirect OAuth.** Set `STARTER_COMMERCE_GOOGLE=true`, supply `COMMERCE_GOOGLE_SECRET` alongside the client ID and register `<origin>/api/commerce/google/callback` under [Authorized redirect URIs](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid). Only this option lets users with a verified email account explicitly link a matching Google identity in account settings. Matching addresses never merge accounts automatically.
