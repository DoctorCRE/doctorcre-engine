# Partner sign-in

The Engine owns the App's Google sign-in. Better Auth runs in the Engine with a private PostgreSQL session store. The App origin owns the browser interaction and serves the protected pages through the Engine's partner entry point. Sign-in requires a provisioned identity linked to an account partner. Use the dedicated auth database role for sessions and keep schema ownership and provisioning separate. [Auth schema](../schema/partner-auth.sql), [session management migration](../schema/add-partner-session-last-seen.sql), [auth grants](../schema/partner-auth-permissions.sql), [shared function privileges](../schema/restrict-shared-definer-execute.sql)

## Keep one session per browser context

Use a separate browser profile for each partner. A private window can provide a separate temporary context. Tabs within one profile share the partner session. Changing accounts in one tab affects the whole context. Keep the App session and related local data scoped to the issuing origin, including when staging and production are open in the same browser.

The Google subject links to the provisioned partner. Google must establish control of the account used for a first link. A first link based on a verified Gmail address or verified Workspace domain can bind the account to the designated partner. Another address with a verified claim alone lacks the same account assurance. [First Google link](../schema/allow-first-google-link.sql)

Reauthentication establishes freshness for that same partner and session. A cancelled or wrong-account flow leaves the existing session's freshness intact. Sign-out ends the current session, including its device's subscription where applicable. A partner can revoke their other sessions without losing their current one.

## Serve pages and partner calls through the App

Resolve partner identity through the App session. Forwarded actor labels do not establish authority. Users should be able to distinguish a signed-out session from an unavailable sign-in service. Jobs and intake have their own credentials and audiences, independent of partner browser access.

The Engine runs Better Auth because its callback can bind reauthentication to the current App session and keep App revocation independent of other identity-provider applications. Keep authorization and session secrets out of browser diagnostic captures.

## Connect Claude through the App origin

Consent starts on the matching App origin and uses its Google-backed partner session. Use environment-specific issuer and resource origins and separate auth stores. Revoking a connector grant ends the connector's access under that grant. The connector continues to observe the record and mailbox limits of the consenting partner. [Own Claude](own-claude.md), [OAuth storage](../schema/add-own-claude-oauth.sql)

## Automated verification signs in read-only

A Studio job with the `agent_verify` identity can request a one-time sign-in link for a partner's view through the jobs door. The link works once, within one minute, and opens a 30-minute read-only session on the App origin. That session reads every screen and API as the partner. It may sign itself out and can change nothing else. Reauthentication and Claude consent treat it as signed out. Settings lists it as an automated verification sign-in that the partner can revoke. [Read-only sessions](../schema/add-agent-verify-session.sql)

## Rehearsal records on staging

Use the [staging rehearsal setup](../schema/staging-sign-in-fixtures.sql) after provisioning or refreshing the staging database. Use the designated actor and a caller-generated run ID so cleanup addresses the exact synthetic fixtures. Clean up by that run ID even if the prepare response timed out. Verify the sign-in, page and record navigation, sign-out and the cleanup receipt. This rehearsal belongs on staging.

For the signed-in browser smoke, keep an approved Playwright storage state outside the checkout and point `E2E_ENGINE_STORAGE_STATE` to it. From `app/` run:

```sh
./node_modules/.bin/playwright test --config=tests/staging/playwright.config.ts --project=staging-engine
```

Use the signed-in staging workflow when the candidate must be deployed first. Check the source at `/app-release` before exercising it. The Google round trip needs a partner to choose the intended account. Keep bodies, session material, recordings and screenshots out of captured evidence.
