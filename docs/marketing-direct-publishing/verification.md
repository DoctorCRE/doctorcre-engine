# Verification

## How to verify the drawing

1. From the repository root, extract and run the Bash block in [current state](current-state.md#source-inventory). It must print `48 probes ran` and exit 0.

   ```sh
   awk '/^`{4}sh$/{f=1;next} f&&/^`{4}$/{f=0;exit} f' docs/marketing-direct-publishing/current-state.md > probe.sh
   bash probe.sh
   ```

2. Run the three probe negative controls with `DRAWING=<modified copy> bash probe.sh`. Each must exit 1 with the message below.
3. Run the three behavior negative controls below against the pinned schema; on the integrated head every control must be refused with the named constraint or error.
4. Load the replay fixture with `fixture_events` from the pinned adapter, once against a populated base checkout (it must stop at the first missing module) and once against an empty candidate (every `$state` resolves and every successor routes).
5. Render `views/*.mmd` with `@mermaid-js/mermaid-cli@11.4.2` (`layout: "elk"`, `htmlLabels: false`) and confirm zero node or label overlaps, zero connectors through nodes, and zero connector crossings.
6. Check the Foreman files: `slices.yaml` titles are unique and each sits in exactly one lane of `foreman-plan.yaml`; lane file sets are disjoint; every existing path is a blob at `base`; `depends_on` is acyclic.

## Gate 1 probe record

Run on 2026-12-05 against `56b8e5de12b6d11dc5ccac1e4edc6670b6ca623c`.

### Base run (exit 0)

```console
K-sign-in-table present (expected present) schema/next.sql
K-token-outside-db present (expected present) schema/next.sql
K-cutover-column present (expected present) schema/next.sql
K-engine-direction present (expected present) schema/next.sql
K-external-publisher present (expected present) schema/next.sql
K-status-moves present (expected present) schema/next.sql
K-post-grant present (expected present) schema/next.sql
K-account-grant present (expected present) schema/next.sql
K-handoff-actions present (expected present) schema/next.sql
K-x-video-offered present (expected present) schema/next.sql
K-facebook-formats present (expected present) schema/next.sql
K-instagram-jpeg present (expected present) schema/next.sql
K-review-close present (expected present) schema/next.sql
K-partner-key present (expected present) schema/next.sql
K-failed-says-why present (expected present) schema/next.sql
K-bridge-blotato-only present (expected present) engine/marketing/bridge.ts
K-bridge-unconfirmed present (expected present) engine/marketing/bridge.ts
K-bridge-cron present (expected present) engine/worker-entry.ts
K-review-close-cron present (expected present) engine/worker-entry.ts
K-studio-blotato present (expected present) studio/marketing/weekly.ts
K-studio-firewall present (expected present) studio/marketing/weekly.ts
K-intake-publisher-field present (expected present) engine/post-intake.ts
K-intake-cutover-refusal present (expected present) engine/post-intake.ts
K-intake-strict present (expected present) engine/post-intake.ts
K-cron-every-minute present (expected present) wrangler.jsonc
K-media-signer present (expected present) engine/post-media.ts
K-media-url-day present (expected present) engine/post-media.ts
K-meta-insights-token present (expected present) engine/marketing/meta-sync.ts
K-graph-version present (expected present) engine/marketing/meta-sync.ts
K-sync-mount present (expected present) engine/worker.ts
K-app-tabs present (expected present) app/src/ui/marketing.tsx
K-app-failed-label present (expected present) app/src/ui/marketing-review.tsx
K-replay-adapter present (expected present) .claude/skills/verify-engine/replay.py
N-kv-binding absent (expected absent) wrangler.jsonc
N-sign-in-mount absent (expected absent) engine/worker.ts
N-direct-cron absent (expected absent) engine/worker-entry.ts
N-prepare-action absent (expected absent) schema/next.sql
N-blotato-direction absent (expected absent) schema/next.sql
N-account-guard absent (expected absent) schema/next.sql
N-x-personal absent (expected absent) schema/next.sql
N-reply-column absent (expected absent) schema/next.sql
N-brand-term absent (expected absent) schema/next.sql
N-intake-routing absent (expected absent) engine/post-intake.ts
N-intake-firewall absent (expected absent) engine/post-intake.ts
N-intake-platform-rules absent (expected absent) engine/post-intake.ts
N-app-accounts-tab absent (expected absent) app/src/ui/marketing.tsx
N-app-unconfirmed-label absent (expected absent) app/src/ui/marketing-review.tsx
N-screen-accounts absent (expected absent) docs/screens/marketing.md
48 probes ran
```

### Probe negative control 1 · Inverted expectation (exit 1)

`N-kv-binding` changed from `absent` to `present`.

```console
N-kv-binding absent (expected present) wrangler.jsonc
48 probes ran
```

The other 47 rows printed as in the base run.

### Probe negative control 2 · Missing fence (exit 1)

The ` ```text ` block deleted.

```console
Expected one closed probe table
```

### Probe negative control 3 · Dropped row (exit 1)

The `K-engine-direction` row deleted, fence kept.

```console
Probe IDs missing, duplicated, extra or reordered
```

## Behavior negative controls

### NC-1 · A corrupted or wrongly keyed token is refused

Replay rows `token.tampered` (one ciphertext byte flipped), `token.wrong_account` (sealed for another social account) and `token.wrong_key` (another 32-byte key) must each return `raised TokenRejected`, while `token.open` returns the token. E3's `engine/marketing/social-token.test.ts` repeats them with a missing part and a short key. At the pin the module does not exist: the fixture stops with `Candidate module is missing: 'engine/marketing/cut-over.ts'` before any row runs, and `engine/marketing/social-token.ts` is absent too.

### NC-2 · A company-owned X account and an X video post are refused, and NC-3 · No post is held by both publishers

Both run as one rolled-back script on a disposable PostgreSQL 18 database built the way [the Foreman contract](../../.foreman/contract.yaml) builds `engine_verify` (`schema/business.sql`, then `schema/next.sql` in schema `next`), plus `schema/add-direct-publishing.sql` on the integrated head. Partner A's slug is read from the schema's own `is_account_partner` expression, so the script names no real partner.

```sql
begin;
set local search_path = next, public;
set local engine.job = 'publisher';
insert into party (id, kind, name) values
	('00000000-0000-4000-8000-000000000091', 'person', 'Example Partner A'),
	('00000000-0000-4000-8000-000000000094', 'company', 'Example Brokerage');
-- The first slug the schema's generated is_account_partner accepts, read from the catalog.
insert into app_user (id, slug)
select '00000000-0000-4000-8000-000000000091', (regexp_match(pg_get_expr(d.adbin, d.adrelid), '''([a-z]+)'''))[1]
from pg_attrdef d join pg_attribute a on (a.attrelid, a.attnum) = (d.adrelid, d.adnum)
where d.adrelid = 'app_user'::regclass and a.attname = 'is_account_partner';
insert into social_account (id, platform, owner_party_id, handle, engine_publishes_from) values
	('00000000-0000-4000-8000-000000000101', 'linkedin', '00000000-0000-4000-8000-000000000091', 'example-partner-a', '2027-01-04T06:00:00Z'),
	('00000000-0000-4000-8000-000000000104', 'x', '00000000-0000-4000-8000-000000000091', 'partner_a_x', null);
create temporary table control (id text, statement text);
insert into control values
	('NC-2a company-owned X account', $$insert into social_account (platform, owner_party_id, handle) values ('x', '00000000-0000-4000-8000-000000000094', 'example_brokerage_x')$$),
	('NC-2b X video post', $$insert into post (social_account_id, platform, format, scheduled_at, external_publisher) values ('00000000-0000-4000-8000-000000000104', 'x', 'video', '2027-01-07T15:00:00Z', 'blotato')$$),
	('NC-3a Blotato post after cut-over', $$insert into post (social_account_id, platform, format, scheduled_at, external_publisher) values ('00000000-0000-4000-8000-000000000101', 'linkedin', 'text', '2027-01-07T15:00:00Z', 'blotato')$$),
	('NC-3b Engine post before cut-over', $$insert into post (social_account_id, platform, format, scheduled_at) values ('00000000-0000-4000-8000-000000000101', 'linkedin', 'text', '2027-01-03T15:00:00Z')$$),
	('NC-3c cut-over moved across a Blotato post', $$insert into post (social_account_id, platform, format, scheduled_at, external_publisher) values ('00000000-0000-4000-8000-000000000101', 'linkedin', 'text', '2027-01-02T15:00:00Z', 'blotato'); update social_account set engine_publishes_from = '2027-01-01T06:00:00Z' where id = '00000000-0000-4000-8000-000000000101'$$);
do $$
declare
	c record;
	refused text;
begin
	for c in select * from control loop
		begin
			execute c.statement;
			raise notice '% -> saved', c.id;
		exception when others then
			get stacked diagnostics refused = constraint_name;
			raise notice '% -> refused %', c.id, coalesce(nullif(refused, ''), sqlstate);
		end;
	end loop;
end $$;
rollback;
```

| Control                                    | At the pin (2026-12-05)              | Integrated head                                     |
| ------------------------------------------ | ------------------------------------ | --------------------------------------------------- |
| NC-2a company-owned X account              | saved                                | refused `social_account_x_personal`                 |
| NC-2b X video post                         | saved                                | refused `post_platform_format_fkey`                 |
| NC-3a Blotato post after cut-over          | saved                                | refused `post_blotato_before_engine_publishes_from` |
| NC-3b Engine post before cut-over          | refused `post_engine_publishes_from` | refused `post_engine_publishes_from`                |
| NC-3c cut-over moved across a Blotato post | saved                                | refused `social_account_one_publisher`              |

Pin output:

```console
NC-2a company-owned X account -> saved
NC-2b X video post -> saved
NC-3a Blotato post after cut-over -> saved
NC-3b Engine post before cut-over -> refused post_engine_publishes_from
NC-3c cut-over moved across a Blotato post -> saved
```

NC-3 also has a publisher half: replay row `publisher.skip_blotato` returns `skip`, and E5's database test proves a Blotato post is never selected and two concurrent runs send an Engine post once.

## Foreman plan record

- `foreman-plan.yaml` parses with exactly the twelve keys; `base` is `56b8e5de12b6d11dc5ccac1e4edc6670b6ca623c`, equal to `origin/main` when checked; every drawing path exists; lanes `schema-intake`, `sign-in`, `adapters`, `app-accounts`, `publisher`; `integration.projection_check: repository_check`.
- `slices.yaml`: six unique titles, all `kind: feature`, every proof `{ kind: test }` or `{ kind: drive, not_drivable: null }`, each slice in exactly one lane, E1 before E2 inside `schema-intake`, `depends_on` acyclic (E1 → E2 → E5; E3 → E5; E4 → E5). Cross-lane file overlaps: none across 51 files. No protected path (`.foreman/`, `.github/workflows/`, the verify skill). Existing files, each a blob at `base`: `schema/next.sql`, `engine/marketing/schema.test.ts`, `engine/ontology/catalog.test.ts`, `engine/next-database.test.ts`, `docs/new-database.md`, `docs/database/.tbls.yml`, `docs/database/tables/README.md`, `docs/database/tables/next.social_account.md`, `docs/database/tables/next.post.md`, `docs/database/tables/next.post_handoff.md`, `docs/database/tables/next.platform_format.md`, `docs/database/tables/viewpoint-social-accounts.md`, `docs/database/tables/viewpoint-marketing-posts.md`, `engine/post-intake.ts`, `engine/post-intake.test.ts`, `studio/marketing/weekly.ts`, `studio/marketing/marketing.test.ts`, `engine/worker.ts`, `wrangler.jsonc`, `engine/worker-entry.ts`, `app/src/ui/marketing.tsx`, `app/src/ui/marketing-review.tsx`, `app/test/marketing.browser.ts`, `app/css/marketing.css`, `docs/screens/marketing.md`. All other listed files are new.
- `replay-fixture.json` loads through `fixture_events` of `.claude/skills/verify-engine/replay.py` as tracked at `base`: with an empty candidate, 52 events, `observations` equal to the 52 `stage.step` rows in order, every `$state` input resolves to a key of `replay-starting-state.json`, and every successor routes. With the base checkout as candidate it stops before any row with `Candidate module is missing: 'engine/marketing/cut-over.ts'`, so the fixture cannot pass on the pin. Its ten modules are each owned by one slice: `cut-over.ts`, `brand-firewall.ts`, `platforms/rules.ts` (E2); `social-token.ts`, `oauth-providers.ts`, `sign-in.ts` (E3); `platforms/linkedin.ts`, `platforms/meta.ts`, `platforms/x.ts` (E4); `direct-publisher.ts` (E5).
- Every expected call result below was produced by running the fixture's `call` rows against a scratch reference of the drawn contracts, not by hand.

## Render record

Rendered on 2026-12-05 with `@mermaid-js/mermaid-cli@11.4.2`, chrome-headless-shell 157, `layout: "elk"`, `htmlLabels: false`, white background, then given fixed `width`/`height` from the view box, `role="img"` and a `<title>`. The check loads each SVG in the same browser and measures node boxes, edge-label boxes and connector paths sampled every 3 px: node overlaps, labels over nodes or other labels, connectors entering any node box by more than 2 px other than at their ends, and pairwise connector crossings. A control graph (three sources fully connected to three targets) reports nine crossings, so the check can fail.

| View                    | Nodes | Edges | Problems |
| ----------------------- | ----- | ----- | -------- |
| `01-overview`           | 13    | 13    | 0        |
| `02-oauth-and-cutover`  | 18    | 17    | 0        |
| `03-platform-pipelines` | 16    | 21    | 0        |
| `04-lanes-and-slices`   | 11    | 13    | 0        |

## Synthetic replay scenario

`replay-fixture.json` replays on the integrated head with `replay-starting-state.json`: Partner A (signed in) and Partner B, four social accounts (Partner A's LinkedIn cut over on 2027-01-04 06:00 UTC, Partner B's LinkedIn not cut over, Partner A's Instagram cut over a week later, Partner A's X), a token sealed with a made-up key, a pending X sign-in state, brand words for `Example Brokerage`, and one post at 2027-01-07 15:00 UTC. `now` is 2027-01-07 14:00 UTC unless a row sets it. Expected results, derived from [flows](flows.md):

| Row                                 | Step  | Expected result                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| cutover.never                       | DP-7  | `blotato`                                                                                                                                                                                                                                                                                                                                                                                                                      |
| cutover.before                      | DP-7  | `blotato`                                                                                                                                                                                                                                                                                                                                                                                                                      |
| cutover.at                          | DP-7  | `direct`                                                                                                                                                                                                                                                                                                                                                                                                                       |
| cutover.after                       | DP-7  | `direct`                                                                                                                                                                                                                                                                                                                                                                                                                       |
| token.open                          | DP-5  | `{"provider":"linkedin","access_token":"example-access-token-a","refresh_token":null,"access_expires_at":"2027-02-01T15:00:00Z","refresh_expires_at":null,"scopes":["openid","profile","w_member_social"],"platform_account_id":"example-member-a","long_posts":false}`                                                                                                                                                        |
| token.tampered                      | DP-5  | `raised TokenRejected`                                                                                                                                                                                                                                                                                                                                                                                                         |
| token.wrong_account                 | DP-5  | `raised TokenRejected`                                                                                                                                                                                                                                                                                                                                                                                                         |
| token.wrong_key                     | DP-5  | `raised TokenRejected`                                                                                                                                                                                                                                                                                                                                                                                                         |
| signin.pkce                         | DP-2  | `E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM`                                                                                                                                                                                                                                                                                                                                                                                  |
| signin.x_authorize                  | DP-2  | `https://x.com/i/oauth2/authorize?response_type=code&client_id=example-x-client&redirect_uri=https%3A%2F%2Fapp.example.test%2Fapi%2Fengine%2Fmarketing%2Fsign-in%2Fx%2Fcallback&scope=tweet.read+tweet.write+users.read+media.write+offline.access&state=ZXhhbXBsZS1zdGF0ZS1mb3ItcGFydG5lci1hLTAwMDE&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256`                                    |
| signin.linkedin_authorize           | DP-2  | `https://www.linkedin.com/oauth/v2/authorization?response_type=code&client_id=example-linkedin-client&redirect_uri=https%3A%2F%2Fapp.example.test%2Fapi%2Fengine%2Fmarketing%2Fsign-in%2Flinkedin%2Fcallback&scope=openid+profile+w_member_social&state=ZXhhbXBsZS1zdGF0ZS1mb3ItcGFydG5lci1hLTAwMDE`                                                                                                                           |
| signin.state_ok                     | DP-3  | `ok`                                                                                                                                                                                                                                                                                                                                                                                                                           |
| signin.state_wrong_user             | DP-3  | `wrong_user`                                                                                                                                                                                                                                                                                                                                                                                                                   |
| signin.state_wrong_provider         | DP-3  | `wrong_provider`                                                                                                                                                                                                                                                                                                                                                                                                               |
| signin.state_expired                | DP-3  | `expired`                                                                                                                                                                                                                                                                                                                                                                                                                      |
| signin.callback_unknown_provider    | DP-3  | `404`, body `{"error":"not_found"}`                                                                                                                                                                                                                                                                                                                                                                                            |
| signin.callback_no_state            | DP-3  | `400`, body `{"error":"invalid_state"}`                                                                                                                                                                                                                                                                                                                                                                                        |
| signin.callback_unavailable         | DP-3  | `503`, body `{"error":"social_sign_in_unavailable"}`                                                                                                                                                                                                                                                                                                                                                                           |
| signin.connect_bad_id               | DP-2  | `404`, body `{"error":"not_found"}`                                                                                                                                                                                                                                                                                                                                                                                            |
| signin.connect_unavailable          | DP-2  | `503`, body `{"error":"social_sign_in_unavailable"}`                                                                                                                                                                                                                                                                                                                                                                           |
| signin.disconnect_bad_id            | DP-4  | `404`, body `{"error":"not_found"}`                                                                                                                                                                                                                                                                                                                                                                                            |
| signin.accounts_unavailable         | DP-1  | `503`, body `{"error":"database_unavailable"}`                                                                                                                                                                                                                                                                                                                                                                                 |
| rules.x_long_text                   | DP-9  | `["text_too_long"]`                                                                                                                                                                                                                                                                                                                                                                                                            |
| rules.x_long_post_allowed           | DP-9  | `[]`                                                                                                                                                                                                                                                                                                                                                                                                                           |
| rules.x_url_weight                  | DP-9  | `[]`                                                                                                                                                                                                                                                                                                                                                                                                                           |
| rules.x_five_photos                 | DP-9  | `["too_many_images"]`                                                                                                                                                                                                                                                                                                                                                                                                          |
| rules.linkedin_one_photo_set        | DP-9  | `["too_few_images"]`                                                                                                                                                                                                                                                                                                                                                                                                           |
| rules.instagram_hashtags            | DP-9  | `["too_many_hashtags"]`                                                                                                                                                                                                                                                                                                                                                                                                        |
| rules.linkedin_document             | DP-9  | `[]`                                                                                                                                                                                                                                                                                                                                                                                                                           |
| firewall.x_company_term             | DP-8  | `["company_term:Example Brokerage"]`                                                                                                                                                                                                                                                                                                                                                                                           |
| firewall.linkedin_x_handle          | DP-8  | `["x_handle:partner_a_x"]`                                                                                                                                                                                                                                                                                                                                                                                                     |
| firewall.clean                      | DP-8  | `[]`                                                                                                                                                                                                                                                                                                                                                                                                                           |
| linkedin.document_body              | DP-12 | `{"author":"urn:li:person:example-member-a","commentary":"Lease terms \\(2027\\) explained \\#dental\nSee the slides.","visibility":"PUBLIC","distribution":{"feedDistribution":"MAIN_FEED","targetEntities":[],"thirdPartyDistributionChannels":[]},"content":{"media":{"title":"Lease terms (2027) explained #dental","id":"urn:li:document:D4EXAMPLE001"}},"lifecycleState":"PUBLISHED","isReshareDisabledByAuthor":false}` |
| linkedin.photo_set_body             | DP-12 | `{"author":"urn:li:person:example-member-a","commentary":"Practice tour","visibility":"PUBLIC","distribution":{"feedDistribution":"MAIN_FEED","targetEntities":[],"thirdPartyDistributionChannels":[]},"content":{"multiImage":{"images":[{"id":"urn:li:image:C4EXAMPLE001"},{"id":"urn:li:image:C4EXAMPLE002"}]}},"lifecycleState":"PUBLISHED","isReshareDisabledByAuthor":false}`                                            |
| meta.facebook_photos                | DP-13 | `{"message":"Two new practices in Harbor City","attached_media":[{"media_fbid":"900000000000001"},{"media_fbid":"900000000000002"}]}`                                                                                                                                                                                                                                                                                          |
| meta.instagram_reel                 | DP-14 | `{"media_type":"REELS","video_url":"https://media.example.test/reel.mp4","caption":"Practice tour in 30 seconds","share_to_feed":true}`                                                                                                                                                                                                                                                                                        |
| meta.instagram_carousel             | DP-14 | `{"media_type":"CAROUSEL","children":"17900000000000001,17900000000000002,17900000000000003","caption":"Front desk, operatory, lab"}`                                                                                                                                                                                                                                                                                          |
| x.text_body                         | DP-15 | `{"text":"Field note: ask about the build-out allowance first."}`                                                                                                                                                                                                                                                                                                                                                              |
| x.reply_body                        | DP-15 | `{"text":"Here is the chart.","media":{"media_ids":["1880000000000000001"]},"reply":{"in_reply_to_tweet_id":"1870000000000000002"}}`                                                                                                                                                                                                                                                                                           |
| publisher.skip_blotato              | DP-10 | `skip`                                                                                                                                                                                                                                                                                                                                                                                                                         |
| publisher.too_early                 | DP-10 | `wait`                                                                                                                                                                                                                                                                                                                                                                                                                         |
| publisher.prepare                   | DP-10 | `prepare`                                                                                                                                                                                                                                                                                                                                                                                                                      |
| publisher.prepare_waits_for_sign_in | DP-10 | `wait`                                                                                                                                                                                                                                                                                                                                                                                                                         |
| publisher.prepared_waiting          | DP-10 | `wait`                                                                                                                                                                                                                                                                                                                                                                                                                         |
| publisher.claim                     | DP-10 | `claim`                                                                                                                                                                                                                                                                                                                                                                                                                        |
| publisher.media_processing          | DP-10 | `wait`                                                                                                                                                                                                                                                                                                                                                                                                                         |
| publisher.media_late                | DP-10 | `fail:media_not_ready`                                                                                                                                                                                                                                                                                                                                                                                                         |
| publisher.no_sign_in                | DP-10 | `fail:needs_sign_in`                                                                                                                                                                                                                                                                                                                                                                                                           |
| publisher.sending                   | DP-10 | `wait`                                                                                                                                                                                                                                                                                                                                                                                                                         |
| publisher.stuck                     | DP-10 | `fail:delivery_unconfirmed`                                                                                                                                                                                                                                                                                                                                                                                                    |
| publisher.drafted                   | DP-10 | `skip`                                                                                                                                                                                                                                                                                                                                                                                                                         |
| done.final                          | —     | `state`                                                                                                                                                                                                                                                                                                                                                                                                                        |

`x_long_text` is 281 code points of plain text; `x_url_weight` is 250 letters, a space and one 141-character URL (weighted 274, raw 392); `instagram_hashtags` carries 31 hashtags.

The full flows on a disposable database (sign-in with a fake provider, routing at intake, prepare, claim and send against fake platforms, the 30-minute sweep) are driven by the E1, E2, E3 and E5 database tests and the signed-in local Worker drive in the [verify-engine skill](../../.claude/skills/verify-engine/SKILL.md#drive-a-partner-door).

## Contract projection on the integrated head

Run these with the source probe on the integrated head; each must hold.

| Contract    | Assertion                                                                                                                                                                                                                                                                    |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Routes      | `engine/worker.ts` has exactly one `partnerApi.route("/api/engine", socialSignIn)`; `socialSignIn` answers only `GET /marketing/accounts`, `GET /marketing/accounts/:id/connect`, `POST /marketing/accounts/:id/disconnect` and `GET /marketing/sign-in/:provider/callback`. |
| Cron        | `engine/worker-entry.ts` calls `runDirectPublisher` once, after `runReviewClose`, each publisher with its own `.catch`; `engine/marketing/bridge.ts` is byte-identical to the pin.                                                                                           |
| Bindings    | `wrangler.jsonc` adds only `kv_namespaces` `SOCIAL_TOKENS` at the top level and under `env.staging`; `secrets.required` and `triggers` are unchanged.                                                                                                                        |
| Schema      | `schema/next.sql` contains every constraint named in DP-7, DP-8, DP-9 and DP-11, and `schema/add-direct-publishing.sql` produces the same objects from the pinned schema.                                                                                                    |
| No secrets  | `git grep -n -E "(access                                                                                                                                                                                                                                                     | refresh)_token\"?: ?\"[A-Za-z0-9]" -- engine studio app`finds only test fixtures with`example`values; no`console.*` call in the new modules receives a token, sealed value or response body. |
| Wire shapes | DP-1's response keys and DP-3's `sign_in` values match the App schema in `app/src/ui/marketing.tsx`.                                                                                                                                                                         |

## Before dispatch

The coordinator runs these before any builder starts:

- Production metadata (no record contents): `select count(*) from next.post where platform = 'x' and format = 'video'` is 0, so E1's delete of `('x','video')` applies; every `x` social account's owner is an account partner; the format of `platform_account_id` on LinkedIn personal social accounts (an OIDC `sub`, null, or something else to clear by reviewed SQL before sign-in).
- Create the two KV namespaces (D-19) and record their IDs on E3's issue.
- Register the three callback URLs in the LinkedIn, Meta and X developer apps for production and staging.

## After deploy

Before any `engine_publishes_from` is set, on the real social accounts and in this order, with nothing made public:

1. Each partner connects each social account from the Accounts tab; the tab shows **Connected** and the right expiry.
2. One staging run prepares, but does not send, a LinkedIn document, an Instagram Reel container and an X image; each `post_handoff` prepare row appears and the platform objects expire unused.
3. Reviewed SQL sets `engine_publishes_from` for one LinkedIn personal social account; the first post publishes once with its `platform_post_id`, and Blotato's queue holds nothing for that social account after the cut-over.
4. Then X, then Facebook and Instagram together, one reviewed SQL file each, as the owner's cut-over dates allow.
