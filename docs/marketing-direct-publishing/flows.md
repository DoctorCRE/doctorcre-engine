# Flows

Every step has a stable ID. "Social account" always means a `next.social_account` row; "account" alone means a national account ([glossary](../glossary.md)). Times are UTC instants unless a step says Central time. Every new Engine module named here is new at the pin unless [current state](current-state.md) says otherwise.

Shared state:

| State               | Where                                                                       | Written by              | Read by                        |
| ------------------- | --------------------------------------------------------------------------- | ----------------------- | ------------------------------ |
| Sealed token        | KV `SOCIAL_TOKENS`, key `social_token:<social_account_id>`                  | DP-3, DP-6              | DP-1, DP-4, DP-6, DP-10        |
| Sign-in state       | KV `SOCIAL_TOKENS`, key `sign_in_state:<sha256-hex of state>`, 600 s expiry | DP-2                    | DP-3 (read once, then deleted) |
| Sign-in record      | `next.social_sign_in` (exists at the pin)                                   | DP-3                    | DP-1                           |
| Cut-over time       | `next.social_account.engine_publishes_from` (exists at the pin)             | reviewed SQL only (D-7) | DP-1, DP-7                     |
| Publisher of a post | `next.post.external_publisher`: `'blotato'` or null for the Engine          | DP-7                    | DP-10, DP-17                   |
| Prepared media      | `next.post_handoff` row with `action = 'prepare'`                           | DP-11                   | DP-10, DP-12..DP-15            |
| Brand words         | `next.brand_term` (new)                                                     | reviewed SQL only       | DP-8                           |

## DP-1 Partner reads the social accounts

`GET /api/engine/marketing/accounts` (router `socialSignIn` in `engine/marketing/sign-in.ts`, mounted on `partnerApi` under `/api/engine`).

Refusals, in order: `503 {"error":"database_unavailable"}` without `DATABASE`; `503 {"error":"social_sign_in_unavailable"}` without `SOCIAL_TOKENS`; `422 {"error":"unauthenticated"}` when the session names no partner (same as `/marketing/syncs`).

`200`:

```json
{
	"accounts": [
		{
			"id": "00000000-0000-4000-8000-000000000101",
			"platform": "linkedin",
			"handle": "example-partner-a",
			"owner": {
				"id": "00000000-0000-4000-8000-000000000091",
				"slug": "partner_a",
				"name": "Example Partner A",
				"kind": "person"
			},
			"publisher": { "direct_from": "2027-01-04T06:00:00+00:00" },
			"connection": {
				"state": "connected",
				"signed_in_at": "2026-12-28T16:00:00+00:00",
				"expires_at": "2027-02-26T16:00:00+00:00",
				"signed_in_by": { "slug": "partner_a", "name": "Example Partner A" },
				"scopes": ["openid", "profile", "w_member_social"]
			},
			"can_connect": true
		}
	]
}
```

- Every social account is listed, ordered by platform (`linkedin`, `facebook`, `instagram`, `x`), then lower-case handle, then `id`. `owner.slug` is null for a company owner.
- `publisher.direct_from` is `engine_publishes_from` as text, or null.
- `connection` comes from the newest `social_sign_in` row and one `SOCIAL_TOKENS.list({ prefix: "social_token:" })`. `state` is `not_connected` when no token key exists for the social account (all other fields then null and `scopes` `[]`); otherwise `expired` when `expires_at <= now()`, `expiring` when `expires_at <= now() + 10 days`, else `connected`.
- `can_connect` is true when the signed-in partner owns the social account, or the owner is a company and the partner is an account partner.
- The response never carries a token, a sealed value or a KV key.

## DP-2 Partner starts a connection

The App navigates to `GET /marketing/accounts/:id/connect`, which the Engine mounts under `/api/engine`. [Connect route](../../engine/marketing/sign-in.ts)

Refusals, in order: `404 {"error":"not_found"}` when `:id` is not a UUID (before any binding is read); `503 {"error":"social_sign_in_unavailable"}` without `DATABASE_WRITER`, `SOCIAL_TOKENS` or `SOCIAL_TOKEN_KEY`; `422 {"error":"unauthenticated"}`; `404 {"error":"not_found"}` for an unknown social account; `403 {"error":"not_your_account"}` when `can_connect` would be false; `503 {"error":"social_sign_in_unavailable"}` when the provider's client ID or secret is missing.

Provider by platform: `linkedin` → `linkedin`; `facebook` and `instagram` → `meta`; `x` → `x`.

Steps:

1. Draw 32 random bytes; `state` is their base64url (43 characters). For `x`, draw 32 more; `code_verifier` is their base64url and `code_challenge = pkceChallenge({ verifier })`, the base64url SHA-256 of the verifier (RFC 7636 S256).
2. Seal the record `{ social_account_id, user_id, provider, code_verifier, expires_at }` (`code_verifier` null except for X; `expires_at` now + 600 s) with DP-5's format and associated data `sign_in_state:<sha256-hex(state)>`, and put it at that key with `expirationTtl: 600`.
3. `302` to `authorizeUrl({ provider, client_id, redirect_uri, state, code_challenge })`, where `redirect_uri` is `${PARTNER_APP_ORIGIN}/api/engine/marketing/sign-in/<provider>/callback`.

`authorizeUrl` (in `engine/marketing/oauth-providers.ts`) builds the query with `URLSearchParams` in the order `response_type=code`, `client_id`, `redirect_uri`, `scope`, `state`, then for X only `code_challenge`, `code_challenge_method=S256`:

| Provider   | Authorize URL                                     | `scope`                                                                                                                  |
| ---------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `linkedin` | `https://www.linkedin.com/oauth/v2/authorization` | `openid profile w_member_social`                                                                                         |
| `meta`     | `https://www.facebook.com/v25.0/dialog/oauth`     | `pages_show_list,pages_read_engagement,pages_manage_posts,instagram_basic,instagram_content_publish,business_management` |
| `x`        | `https://x.com/i/oauth2/authorize`                | `tweet.read tweet.write users.read media.write offline.access`                                                           |

## DP-3 The provider sends the partner back

`GET /api/engine/marketing/sign-in/:provider/callback?code=&state=[&error=]`.

Refusals before any binding is read: `404 {"error":"not_found"}` for a provider other than `linkedin`, `meta`, `x`; `400 {"error":"invalid_state"}` when `state` is missing or does not match `^[A-Za-z0-9_-]{43}$`. Then `503 {"error":"social_sign_in_unavailable"}` without `DATABASE_WRITER`, `SOCIAL_TOKENS` or `SOCIAL_TOKEN_KEY`; `422 {"error":"unauthenticated"}`.

Steps:

1. Read and delete `sign_in_state:<sha256-hex(state)>`. A missing record, a record that will not open, or `checkSignInState({ record, provider, user_id, now })` other than `ok` gives `400 {"error":"invalid_state"}`. `checkSignInState` returns `{ result: "expired" }` when `expires_at <= now`, else `{ result: "wrong_provider" }`, else `{ result: "wrong_user" }`, else `{ result: "ok", social_account_id, code_verifier }`, in that order.
2. An `error` query value (the partner declined) → `302 /marketing?tab=accounts&sign_in=cancelled`.
3. Exchange `code` at the provider's token endpoint (LinkedIn `https://www.linkedin.com/oauth/v2/accessToken`; Meta `https://graph.facebook.com/v25.0/oauth/access_token` then the long-lived exchange; X `https://api.x.com/2/oauth2/token` with HTTP Basic client authentication and `code_verifier`). Any failure → `302 ...&sign_in=failed`.
4. Missing a required scope from DP-2's list in the grant → `302 ...&sign_in=missing_permission`.
5. Identify the social account:
   - LinkedIn: `sub` from `https://api.linkedin.com/v2/userinfo`.
   - X: `data.id` and `data.subscription_type` from `https://api.x.com/2/users/me?user.fields=subscription_type`; `long_posts` is true for `Premium` and `PremiumPlus`.
   - Meta: `GET /me/accounts?fields=id,access_token,instagram_business_account`. The page whose `id` equals the Facebook social account's `platform_account_id`, or whose `instagram_business_account.id` equals the Instagram social account's, is the one. Its page access token, which does not expire, is the token for the Facebook social account **and** for the Instagram social account linked to it when both exist in `social_account` with the same owner.
   - When the social account's `platform_account_id` is null, it is set to the identified ID (existing grant). When it is set and differs, or no Meta page matches → `302 ...&sign_in=wrong_account` and nothing is saved.
6. For each identified social account, in one database transaction as the partner: seal the token (DP-5), put it at `social_token:<id>`, and insert `social_sign_in (social_account_id, platform_account_id, signed_in_by_user_id, signed_in_at, expires_at, scopes)` with `expires_at` = `refresh_expires_at ?? access_expires_at` (null for Meta and for X, whose refresh chain has no fixed end).
7. `302 /marketing?tab=accounts&sign_in=connected`.

`sign_in` values: `connected`, `cancelled`, `failed`, `missing_permission`, `wrong_account`. No response or redirect carries a provider error body.

## DP-4 Partner disconnects

`POST /api/engine/marketing/accounts/:id/disconnect`.

Refusals: `404 {"error":"not_found"}` for a non-UUID `:id` (before any binding); `503 {"error":"social_sign_in_unavailable"}` without `DATABASE`, `SOCIAL_TOKENS` or `SOCIAL_TOKEN_KEY`; `422 {"error":"unauthenticated"}`; `404` for an unknown social account; `403 {"error":"not_your_account"}`.

Deletes `social_token:<id>` and returns `200 {"disconnected":true}`, also when no token was stored. No row is written; `social_sign_in` is history. Provider-side revocation is not attempted. Due Engine posts for that social account then fail with `needs_sign_in` (DP-10).

## DP-5 Sealing a token

`engine/marketing/social-token.ts`.

- Key: `SOCIAL_TOKEN_KEY`, standard base64 of exactly 32 bytes, imported as AES-GCM 256.
- Sealed value: `v1.<base64url 12-byte IV>.<base64url ciphertext with its 16-byte tag>`. A fresh random IV for every seal.
- Associated data: UTF-8 `social_token:<social_account_id>` for tokens and `sign_in_state:<sha256-hex>` for sign-in states, so a value moved to another key does not open.
- Token plaintext, JSON in this key order:

  ```json
  {"provider":"linkedin","access_token":"…","refresh_token":null,"access_expires_at":"2027-02-01T15:00:00Z","refresh_expires_at":null,"scopes":["openid","profile","w_member_social"],"platform_account_id":"example-member-a","long_posts":false}
  ```

- `sealToken({ key, social_account_id, token })` → `Promise<string>`.
- `openToken({ key, social_account_id, sealed })` → `Promise<SocialToken>`; throws `TokenRejected` (an `Error` subclass whose `name` is `"TokenRejected"`) for a wrong version prefix, wrong part count, a key that is not 32 bytes, a failed tag check (tampered value, wrong key, or wrong social account) or plaintext that is not a token. The error carries no part of the value.
- `loadToken(env, id)`, `saveToken(env, id, token)`, `dropToken(env, id)` wrap the KV calls. Nothing logs a token, a sealed value or a refresh token.

## DP-6 Keeping a token fresh

`freshToken(env, connection, social_account_id)` in `engine/marketing/social-token.ts`, called by the publisher before opening its post transaction.

1. Load and open the token. None → `NeedsSignIn`.
2. Return it when `access_expires_at` is null or more than 5 minutes away.
3. Without a `refresh_token` (LinkedIn personal profiles) → `NeedsSignIn`.
4. Otherwise claim the refresh in a short transaction: take `pg_advisory_xact_lock(hashtextextended('social_token ' || social_account_id, 0))`, check hashed `save_receipt` rows for `(social_account_id, refresh_token)` against a 30-second cooldown, insert the next attempt receipt if clear, and commit before calling the provider. Reload from KV: if already refreshed, return it; if another worker holds the cooldown, throw `RefreshInFlight` so the post waits for the next minute's run.
5. Refresh outside any transaction: X `POST https://api.x.com/2/oauth2/token` `grant_type=refresh_token`; LinkedIn `POST https://www.linkedin.com/oauth/v2/accessToken` `grant_type=refresh_token`. Seal and save the new token, including X's rotated refresh token.
6. A refresh refused with `invalid_grant` drops the token (DP-4's effect) and throws `NeedsSignIn`. Any other refresh failure throws `NeedsSignIn` and keeps the token so a later run after the 30-second cooldown can retry.

## DP-7 Each post gets one publisher

`publisherFor({ engine_publishes_from, scheduled_at })` in `engine/marketing/cut-over.ts` returns `"direct"` when `engine_publishes_from` is not null and `engine_publishes_from <= scheduled_at`, else `"blotato"`.

Post intake (`POST /intake/posts`, `engine/post-intake.ts`) reads the social account `for share`, calls `publisherFor`, and inserts `external_publisher` as `'blotato'` or null. The `external_publisher` input field is removed; the studio weekly job stops sending it.

Database rules (`schema/add-direct-publishing.sql`, mirrored in `schema/next.sql`):

| Rule                                                                                                                                                                 | Constraint name                             | Refuses                                                                                                                                                                                  |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Existing                                                                                                                                                             | `post_engine_publishes_from`                | An Engine post (`external_publisher is null`, status `scheduled` or `publishing`) scheduled before its social account's `engine_publishes_from`, or on a social account with none        |
| New trigger on `post` (insert, or update of `status` or `external_publisher`) for `external_publisher = 'blotato'` and status `drafted`, `scheduled` or `publishing` | `post_blotato_before_engine_publishes_from` | A Blotato post scheduled at or after its social account's `engine_publishes_from`. The social account row is read `for share`, as the existing trigger does                              |
| New trigger on `social_account` before update of `engine_publishes_from`                                                                                             | `social_account_one_publisher`              | A new value that would leave a `drafted`, `scheduled` or `publishing` Blotato post at or after it, or such an Engine post before it (or any such Engine post when the new value is null) |

Intake maps `post_blotato_before_engine_publishes_from` to `422 {"error":"after_engine_publishes_from"}` through the existing `REFUSALS` table; the existing `post_engine_publishes_from` mapping (`before_engine_publishes_from`) stays.

Moving a cut-over time with live posts in the way therefore needs those posts cancelled first; the database never lets both publishers hold the same minute.

## DP-8 Brand firewall

`brandFirewall({ platform, text, brand: { company_terms, x_handles } })` in `engine/marketing/brand-firewall.ts` returns finding strings, in input order, without duplicates:

- On `x`: `company_term:<term>` for each company term found case-insensitively in the NFC-normalized text with no letter or digit (Unicode `\p{L}\p{N}`) directly before or after it.
- On every other platform: `x_handle:<handle>` for each X handle (leading `@` stripped) found case-insensitively as `@handle` (no `[A-Za-z0-9_]` before the `@`) or after `x.com/` or `twitter.com/`, with no `[A-Za-z0-9_]` after it.

`readBrandTerms(db)` builds `brand`: `company_terms` are every `brand_term.term` ordered by term, then the handles of social accounts owned by a company party ordered by handle; `x_handles` are the handles of every `x` social account ordered by handle.

Where it runs:

- Intake, after the existing identifier scan: findings → `422 {"error":"brand_firewall","findings":[…]}` and nothing is saved.
- The publisher, on the final text version (DP-10): findings → the post fails with reason `brand_firewall`.

`brand_term` (new): `term text primary key`, check `term ~ '^\S(.*\S)?$' and char_length(term) <= 80`. The Engine role may only select it. Its rows are the brokerage's brand words, applied by reviewed SQL outside this repository.

## DP-9 Platform rules

Database (new in `schema/add-direct-publishing.sql`):

- `platform_format` loses `('x', 'video')` and gains `('facebook', 'photo_set')`. The existing `post_platform_format_fkey` then refuses an X video post at intake (`format_not_offered`).
- `social_account` gains `x_owned_by_partner boolean generated always as (case when platform = 'x' then true end) stored` and the foreign key `social_account_x_personal (owner_party_id, x_owned_by_partner) references app_user (id, is_account_partner)`. An X social account owned by a company or by a person who is not an account partner is refused.
- `post` gains `x_reply_to text` with checks `post_x_reply_to_check` (`x_reply_to ~ '^[0-9]{1,19}$'`) and `post_reply_only_on_x` (`x_reply_to is null or platform = 'x'`). Intake accepts an optional `x_reply_to` and maps both constraints to `invalid_post`.

`platformRefusals({ platform, format, text, media_count, long_posts })` in `engine/marketing/platforms/rules.ts` returns refusal codes in this order:

| Code                | When                                                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `text_too_long`     | X: `xWeightedLength(text)` over 280, or over 25,000 when `long_posts`. LinkedIn over 3,000, Instagram over 2,200, Facebook over 63,206 code points of the NFC text |
| `too_many_hashtags` | Instagram: more than 30 matches of `#[\p{L}\p{N}_]+`                                                                                                               |
| `too_few_images`    | `photo_set` with fewer than 2 media                                                                                                                                |
| `too_many_images`   | X with more than 4 media                                                                                                                                           |

`xWeightedLength(text)`: NFC-normalize; each `https?://\S+` counts 23; every other code point counts 1 inside U+0000–U+10FF, U+2000–U+200D, U+2010–U+201F or U+2032–U+2037, and 2 otherwise.

Intake never reads tokens, so it runs `platformRefusals` with `long_posts: true` (the 25,000 upper bound for X); refusals → `422 {"error":"platform_rules","refusals":[…]}`. The publisher runs it again on the final text with the token's `long_posts`, so a 281-character X post on a social account without long posts fails there with `text_too_long` (DP-10).

## DP-10 The publisher's minute

`runDirectPublisher(env, at?, fetcher?)` in `engine/marketing/direct-publisher.ts`, called from `scheduled()` in `engine/worker-entry.ts` after `runReviewClose`, beside the unchanged `runPublisher`. It returns at once without `DATABASE_WRITER`.

It reads candidates in pages ordered by `scheduled_at, id`. Each candidate has `external_publisher is null` and either status `scheduled` with `scheduled_at <= now + 60 minutes` or status `publishing`. For each, in its own transaction stamped `{ job: "publisher" }`, it decides with the pure function:

`nextAction({ external_publisher, status, scheduled_at, now, has_media, prepared, media_ready, signed_in })` →

1. `external_publisher` not null → `"skip"`.
2. `publishing`: `"fail:delivery_unconfirmed"` from `scheduled_at + 30 minutes`, else `"wait"`.
3. Any status other than `scheduled` → `"skip"`.
4. Before `scheduled_at - 60 minutes` → `"wait"`.
5. Media not yet prepared: `"prepare"` when signed in; otherwise `"fail:needs_sign_in"` from `scheduled_at`, else `"wait"`.
6. Before `scheduled_at` → `"wait"`.
7. Not signed in → `"fail:needs_sign_in"`.
8. Media not ready: `"fail:media_not_ready"` from `scheduled_at + 15 minutes`, else `"wait"`.
9. → `"claim"`.

`signed_in` is true when `freshToken` returns a token; missing `SOCIAL_TOKENS` or `SOCIAL_TOKEN_KEY` counts as not signed in. `prepared` is whether a `post_handoff` row with `action = 'prepare'` exists. `media_ready` is true once prepared, except on Instagram where it is the container's `status_code = 'FINISHED'` (DP-14).

A `"fail:<reason>"` action, and a claimed post whose final text has `brandFirewall` findings or `platformRefusals` codes, updates the post to `publishing` and then to `failed` with that reason (`brand_firewall`, or the first refusal code) in the same transaction. The existing `post_status_moves` trigger allows exactly this path.

`"claim"` is its own committed transaction: `update post set status = 'publishing' where id = $1 and status = 'scheduled'`; zero rows means another run claimed it, and this run stops. The send happens after that commit (DP-12..DP-15) and its result is saved in a new transaction.

## DP-11 Preparing media

From `scheduled_at - 60 minutes`, when review has closed and the text is final, `"prepare"` uploads or registers the post's media and inserts `post_handoff (post_id, action = 'prepare', text_version = <latest version>, external_id = '{"ids":[…]}')`. The `post_handoff_action_check` constraint gains `'prepare'`.

| Platform  | Prepare                                                                                                                                                                                                                                                                             | `ids`                                            |
| --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| LinkedIn  | Images API (`photo`, `photo_set`), Documents API (`document`) or Videos API (`video`): `initializeUpload`, then PUT the bytes read from R2 `POST_MEDIA` (video: every upload part, then `finalizeUpload`)                                                                           | The image, document or video URNs in media order |
| Facebook  | `photo`, `photo_set`: `POST /{page-id}/photos` with `url` (presigned, 24 h) and `published=false` for each. `video` (a Reel): `POST /{page-id}/video_reels` `upload_phase=start`, then `POST https://rupload.facebook.com/video-upload/v25.0/{video_id}` with the `file_url` header | Photo IDs, or the one video ID                   |
| Instagram | `POST /{ig-user-id}/media` with `instagramContainer(...)`: `photo` one container; `photo_set` one `carousel_item` per photo, then one `carousel` container with the caption; `video` one `reel` container                                                                           | The one publishable container ID                 |
| X         | `POST https://api.x.com/2/media/upload` with `{"media": <base64>, "media_category": "tweet_image"}` per photo                                                                                                                                                                       | The media IDs                                    |

A prepare call the platform refuses (any `4xx`, or an Instagram container that reaches `ERROR` or `EXPIRED`) fails the post with reason `media_refused`. A network error or `5xx` leaves the post scheduled; the next minute prepares again, and an unused upload or container simply expires on the platform.

## DP-12 LinkedIn send

`POST https://api.linkedin.com/rest/posts` with `Authorization: Bearer`, `LinkedIn-Version: 202609`, `X-Restli-Protocol-Version: 2.0.0` and the body from `linkedinPostBody({ author, text, format, media_ids })` in `engine/marketing/platforms/linkedin.ts`:

- `author` `urn:li:person:<platform_account_id>`.
- `commentary` is the text with each of `\ | { } @ [ ] ( ) < > # * _ ~` preceded by a backslash, so it posts exactly as written.
- Keys in order: `author`, `commentary`, `visibility: "PUBLIC"`, `distribution: {"feedDistribution":"MAIN_FEED","targetEntities":[],"thirdPartyDistributionChannels":[]}`, `content` (omitted for text), `lifecycleState: "PUBLISHED"`, `isReshareDisabledByAuthor: false`.
- `content`: `photo` and `video` `{"media":{"id":…}}`; `document` `{"media":{"title":<first line of the text, at most 100 code points, unescaped>,"id":…}}`; `photo_set` `{"multiImage":{"images":[{"id":…},…]}}`.

`201` → `published` with `platform_post_id` from the `x-restli-id` header and `published_at` = the response time.

## DP-13 Facebook send

`engine/marketing/platforms/meta.ts`, Graph `https://graph.facebook.com/v25.0`, the Page token.

- `text`, `photo`, `photo_set`: `POST /{page-id}/feed` with `facebookFeedBody({ message, media_fbids })` = `{"message":…}` plus `"attached_media":[{"media_fbid":…},…]` when there are prepared photo IDs. `platform_post_id` is the returned `id`.
- `video`: `POST /{page-id}/video_reels` with `upload_phase=finish`, `video_id`, `video_state=PUBLISHED` and `description` = the text. `platform_post_id` is the video ID.

## DP-14 Instagram send

Graph `https://graph.facebook.com/v25.0` with the Page token of the linked Page.

`instagramContainer({ kind, caption, video_url, image_url, children })` returns, key order as shown:

| `kind`          | Body                                                                    |
| --------------- | ----------------------------------------------------------------------- |
| `photo`         | `{"image_url":…,"caption":…}`                                           |
| `carousel_item` | `{"image_url":…,"is_carousel_item":true}`                               |
| `carousel`      | `{"media_type":"CAROUSEL","children":"<id>,<id>,…","caption":…}`        |
| `reel`          | `{"media_type":"REELS","video_url":…,"caption":…,"share_to_feed":true}` |

Before claiming, the publisher reads `GET /{container-id}?fields=status_code`: `FINISHED` is ready; `IN_PROGRESS` waits (DP-10 step 8); `ERROR` or `EXPIRED` fails the post with `media_refused`. The send is `POST /{ig-user-id}/media_publish` with `{"creation_id":…}`; `platform_post_id` is the returned `id`.

## DP-15 X send

`engine/marketing/platforms/x.ts`, `POST https://api.x.com/2/tweets` with the user token and `xPostBody({ text, media_ids, reply_to })` = `{"text":…}` plus `"media":{"media_ids":[…]}` when there are prepared media and `"reply":{"in_reply_to_tweet_id":…}` when the post has `x_reply_to`. `201` → `platform_post_id` = `data.id`. X posts are standalone; there is no thread chaining.

## DP-16 Outcomes

| Send result                     | Post                                            | Reason                                                                    |
| ------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------- |
| `2xx` with an ID                | `published`, `platform_post_id`, `published_at` | —                                                                         |
| `4xx` (including `429`)         | `failed`                                        | `<platform>_refused_<status>`, for example `x_refused_403`                |
| Network error, timeout or `5xx` | stays `publishing`                              | Then `delivery_unconfirmed` at `scheduled_at + 30 minutes` (DP-10 step 2) |

The Engine never sends a post twice. A retry is a new post. A response body is never stored or logged; the reason carries only the platform and the status.

## DP-17 Blotato keeps its posts

`runPublisher` in `engine/marketing/bridge.ts` is unchanged and still selects only `external_publisher = 'blotato'` posts. With DP-7, every post scheduled before an account's cut-over, and every post on an account without one, stays Blotato's, so Phase 1 publishing does not change until reviewed SQL sets `engine_publishes_from`.

## DP-18 Accounts tab in Marketing

`app/src/ui/marketing.tsx` appends `{ id: "accounts", label: "Accounts" }` to `tabs` and reads `/api/engine/marketing/accounts` the first time the tab opens.

Pure helpers in `app/src/ui/marketing-accounts-model.ts`:

- `accountsFor({ accounts, view })`: **Mine** keeps the partner's own and company-owned social accounts; an owner view keeps that owner's; **All partners** keeps all. Order as served.
- `connectionBadge({ connection, now })` → `{ tone, label }`: `connected` `ok` "Connected"; `expiring` `warn` "Sign in again by Mon Feb 22" (Central date of `expires_at`); `expired` `danger` "Sign-in expired"; `not_connected` `quiet` "Not connected".
- `publisherLine({ direct_from, now })`: null → "Posts through Blotato"; future → "Blotato until Mon Jan 4, then posts directly"; past or now → "Posts directly since Mon Jan 4" (Central dates).
- `signInNotice(value)`: `connected` "Account connected."; `cancelled` "Sign-in cancelled. Nothing changed."; `failed` "The sign-in did not finish. Try again."; `missing_permission` "Posting permission was not granted. Connect again and allow posting."; `wrong_account` "That sign-in belongs to a different profile or Page. Sign in as the account shown here."; anything else null.

`app/src/ui/marketing-accounts.tsx` shows one card per social account: platform and handle, the owner outside **Mine**, the badge, the publisher line, and who signed in when. In **Mine**, when `can_connect`, the card offers **Connect** (`not_connected`) or **Sign in again** (otherwise) as a link to DP-2, and **Disconnect** behind an inline confirmation that says direct posts stop until the account is connected again. Other views are read only. A `sign_in` query value is shown once as a status line and removed with `history.replaceState`. A finished disconnect shows "Account disconnected." the same way and reloads the list.

`app/src/ui/marketing-review.tsx` labels the new failure reasons: `needs_sign_in` "Failed: the account needed a new sign-in"; `delivery_unconfirmed` "Failed: we could not confirm it went out. Check the platform before posting again."; `brand_firewall` "Failed: it crossed the brand firewall"; `media_not_ready` "Failed: the video was still processing"; `media_refused` "Failed: the platform refused the media"; `<platform>_refused_<status>` "Failed: <Platform> refused it"; a refusal code from DP-9 "Failed: " plus its words.

## Access and security boundaries

- Only `partnerApi` routes (signed-in partner door) and the cron touch tokens. Studio and `/intake` never do.
- Tokens and sign-in states are sealed at rest (DP-5); the KV namespace is bound only to the Engine Worker.
- `SOCIAL_TOKEN_KEY`, `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET`, `META_APP_ID`, `META_APP_SECRET`, `X_CLIENT_ID` and `X_CLIENT_SECRET` are Worker secrets, never in `wrangler.jsonc` and not in `secrets.required`, so a deploy never waits on them; each route answers `503 social_sign_in_unavailable` until they exist.
- A sign-in state is single use, expires after 10 minutes, and is bound to the partner who started it and to the provider.
