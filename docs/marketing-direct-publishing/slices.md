# Slices

Six slices, all `kind: feature`. [slices.yaml](slices.yaml) is the machine-readable source; titles there are exact. Issue numbers are filled in when the coordinator files the sub-issues of [#2172](https://github.com/DoctorCRE/doctorcre-engine/issues/2172).

| ID  | Slice                                                                                                        | Steps                                             | Lane            | Depends on | Proof                                                           |
| --- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------- | --------------- | ---------- | --------------------------------------------------------------- |
| E1  | Database keeps one publisher per social account, personal-only X accounts and prepared uploads               | DP-7, DP-8 (table), DP-9 (schema), DP-11 (action) | `schema-intake` | —          | Database tests                                                  |
| E2  | Post intake routes each post by its account's cut-over time and refuses text that crosses the brand firewall | DP-7, DP-8, DP-9                                  | `schema-intake` | E1         | Unit and database tests                                         |
| E3  | Partners connect, check and disconnect LinkedIn, Meta and X accounts with sealed tokens                      | DP-1..DP-6                                        | `sign-in`       | —          | Unit, database and fake-provider tests; local Worker drive      |
| E4  | LinkedIn, Facebook, Instagram and X adapters check, prepare and send every drawn post format                 | DP-11..DP-16                                      | `adapters`      | —          | Unit and fake-platform tests                                    |
| E5  | The Engine prepares, claims, sends and records each due direct post exactly once                             | DP-10, DP-16, DP-17                               | `publisher`     | E2, E3, E4 | Database and fake-platform tests; replay on the integrated head |
| A1  | Partners see each social account's connection and publisher and connect or disconnect it in Marketing        | DP-18                                             | `app-accounts`  | —          | App unit and browser tests                                      |

## E1 · Database

`schema/add-direct-publishing.sql` (new) and the same change in `schema/next.sql`:

- `post_blotato_before_engine_publishes_from` trigger on `post`; `social_account_one_publisher` trigger on `social_account`.
- `platform_format`: delete `('x','video')`, insert `('facebook','photo_set')`. The migration deletes first and fails loudly if any X video post exists; the coordinator's pre-dispatch metadata check (see [verification](verification.md#before-dispatch)) expects none.
- `social_account.x_owned_by_partner` and foreign key `social_account_x_personal`.
- `post.x_reply_to` with `post_x_reply_to_check` and `post_reply_only_on_x`.
- `post_handoff_action_check` gains `'prepare'`.
- `brand_term` with select only for `engine`.

Also: `engine/marketing/schema.test.ts` (rules), `engine/ontology/catalog.test.ts` (rewind the new objects), `engine/next-database.test.ts` (grants), and the database drawing pages listed in the YAML.

## E2 · Intake routing and firewall

New `engine/marketing/cut-over.ts`, `engine/marketing/brand-firewall.ts`, `engine/marketing/platforms/rules.ts`, each with tests. `engine/post-intake.ts` drops the `external_publisher` input, routes with `publisherFor`, accepts `x_reply_to`, runs the firewall and platform rules after the identifier scan, and extends `REFUSALS`. `studio/marketing/weekly.ts` stops sending `external_publisher`.

## E3 · Sign-in and tokens

New `engine/marketing/social-token.ts` (seal, open, KV, `freshToken`), `engine/marketing/oauth-providers.ts` (PKCE, authorize URLs, state check, token exchange and refresh per provider), `engine/marketing/sign-in.ts` (router `socialSignIn`), each with tests. One `partnerApi.route("/api/engine", socialSignIn)` line in `engine/worker.ts`. `wrangler.jsonc` gains `kv_namespaces` with `SOCIAL_TOKENS` at the top level and under `env.staging`.

## E4 · Platform adapters

New `engine/marketing/platforms/adapter.ts` (the shared `prepare`, `mediaReady` and `send` types and the refused-or-unconfirmed result), `linkedin.ts`, `meta.ts` and `x.ts`, each with tests against a fake `fetch`.

## E5 · Publisher

New `engine/marketing/direct-publisher.ts` (`nextAction`, `runDirectPublisher`) with tests; `engine/worker-entry.ts` calls it after review close beside `runPublisher`. This slice integrates E2's rules and firewall, E3's `freshToken` and E4's adapters.

## A1 · Accounts tab

New `app/src/ui/marketing-accounts.tsx` and `app/src/ui/marketing-accounts-model.ts` with `app/test/marketing-accounts-model.test.ts`; the tab, schema and read in `app/src/ui/marketing.tsx`; failure labels in `app/src/ui/marketing-review.tsx`; one labelled block in `app/css/marketing.css`; cases in `app/test/marketing.browser.ts`; an **Accounts** section in `docs/screens/marketing.md`.
