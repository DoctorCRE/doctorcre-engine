# Glossary

Brokerage terms follow the [repository glossary](../glossary.md). In particular, "account" alone means a national account; this drawing always says **social account**.

| Term                 | Meaning                                                                                                                                                                          |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Social account       | One `next.social_account` row: a platform, an owner party (a partner or a company) and a handle.                                                                                 |
| Account partner      | An `app_user` whose `is_account_partner` is true. Only account partners own X social accounts (DP-9).                                                                            |
| Direct publishing    | The Engine itself sending a post to the platform's API, as opposed to handing it to Blotato.                                                                                     |
| Blotato bridge       | `engine/marketing/bridge.ts`: hands `external_publisher = 'blotato'` posts to Blotato's scheduler and reads back the result. Unchanged here.                                     |
| Publisher of a post  | `post.external_publisher`: `'blotato'` for the bridge, null for the Engine. Set once at intake by `publisherFor`.                                                                |
| Cut-over time        | `social_account.engine_publishes_from`. Posts scheduled at or after it are the Engine's; earlier ones, or all posts when it is null, are Blotato's. Set only by reviewed SQL.    |
| Connection           | A sealed token for a social account in `SOCIAL_TOKENS`. States in the Accounts tab: `connected`, `expiring` (10 days or less left), `expired`, `not_connected`.                  |
| Sign-in record       | One `social_sign_in` row: who signed in for a social account, when, the expiry and the granted scopes. History; never deleted.                                                   |
| Sign-in state        | The short-lived sealed record that ties an OAuth callback to the partner, provider and social account that started it.                                                           |
| Sealed value         | `v1.<iv>.<ciphertext>`: AES-256-GCM under `SOCIAL_TOKEN_KEY` with associated data naming its KV key.                                                                             |
| PKCE                 | Proof Key for Code Exchange (RFC 7636). X requires it: the Engine sends `code_challenge` = base64url SHA-256 of a secret `code_verifier` and later proves it holds the verifier. |
| Provider             | The sign-in service: `linkedin`, `meta` (Facebook Pages and linked Instagram accounts) or `x`.                                                                                   |
| Page token           | The Facebook Page access token Meta returns for a Page the partner manages. It does not expire and also publishes to the Instagram account linked to that Page.                  |
| Long posts           | An X social account whose sign-in reported `Premium` or `PremiumPlus`; it may post up to 25,000 weighted characters.                                                             |
| Weighted length      | X's count: each URL 23, most Latin and punctuation characters 1, every other character 2 (DP-9).                                                                                 |
| Brand firewall       | DP-8. Company and brokerage words stay off X; X handles stay off every other platform.                                                                                           |
| Brand term           | One `brand_term` row: a brokerage brand word or domain.                                                                                                                          |
| Review close         | One hour before a post's time, after which its text cannot change (existing `post_text_before_review_closes`).                                                                   |
| Prepare              | Uploading or registering a post's media from review close on, recorded as a `post_handoff` row with `action = 'prepare'`.                                                        |
| Container            | Instagram's unpublished media object, created during prepare and published with `media_publish`.                                                                                 |
| Claim                | Moving a post from `scheduled` to `publishing` in its own committed transaction, which only one run can win.                                                                     |
| Delivery unconfirmed | A claimed post with no clear answer 30 minutes after its time. It is marked failed and never resent.                                                                             |
| Reel                 | Short vertical video on Instagram, and on Facebook for every `video` post (Q2).                                                                                                  |
| Dry run              | A post-deploy check on a real social account that uploads or prepares without publishing (see [verification](verification.md#after-deploy)).                                     |
