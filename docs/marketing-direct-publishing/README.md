# Direct publishing: the Engine posts to LinkedIn, Facebook, Instagram and X

This is the Gate 1 drawing for [#2172](https://github.com/DoctorCRE/doctorcre-engine/issues/2172), Phase 2 Batch 2A of the marketing engine: publish scheduled posts straight to LinkedIn, Facebook, Instagram and X, one social account at a time, without disturbing the Blotato bridge that publishes everything today. It is reconciled against Engine `56b8e5de12b6d11dc5ccac1e4edc6670b6ca623c`.

Open [the blueprint](index.html) for the owner-facing diagrams and a preview of the new Accounts tab. The pages below are the engineering contract.

| Page                                               | What it covers                                                                                               |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| [Flows](flows.md)                                  | Steps `DP-1`..`DP-18`: inputs, outputs, wire shapes, saved fields, refusals, access                          |
| [Current state](current-state.md)                  | Pinned commit, keep-or-drop table, executable source probe, routes and jobs at the pin                       |
| [Slices](slices.md) and [slices.yaml](slices.yaml) | Six build slices, file ownership, dependencies, proofs                                                       |
| [Lanes](lanes.md)                                  | Five lanes, disjoint write sets, start and integration order                                                 |
| [Questions](questions.md)                          | Open owner decisions with recommended defaults                                                               |
| [Decisions](decisions.md)                          | Locked owner rulings and the architecture decisions this drawing makes                                       |
| [Glossary](glossary.md)                            | Terms and API nouns                                                                                          |
| [Verification](verification.md)                    | Probe record, negative controls, replay scenario, contract assertions, render checks                         |
| [Foreman plan](foreman-plan.yaml)                  | Large-plan index with [replay fixture](replay-fixture.json) and [starting state](replay-starting-state.json) |
| [Views](views/)                                    | Mermaid sources and rendered SVGs used by the blueprint                                                      |

## Goal

A partner connects each of their social accounts once. From the account's cut-over time on, the Engine publishes that account's posts itself: it uploads media ahead of time, sends each post exactly once at its minute, records the platform's post ID, and says plainly when something needs a person. Posts scheduled before the cut-over, and every account that has not cut over, keep going through Blotato exactly as today.

## Scope

1. **Connect accounts.** OAuth sign-in for LinkedIn (personal profiles), Meta (Facebook Pages and the Instagram professional accounts linked to them) and X (OAuth 2.0 with PKCE and `offline.access`). Tokens are sealed with AES-GCM under a Worker secret and kept only in the `SOCIAL_TOKENS` Workers KV namespace. The database keeps who signed in, when, the expiry and the granted scopes in the existing `social_sign_in` table.
2. **Route each post to one publisher.** The existing `social_account.engine_publishes_from` column decides: a post scheduled at or after it is the Engine's, anything earlier, or any post on an account with no cut-over time, is Blotato's. Post intake decides this, and the database refuses the wrong owner in both directions.
3. **Publish directly.** LinkedIn text, photo, several photos, PDF document and video; Facebook text, photo, several photos and Reel; Instagram photo, carousel and Reel; X text, photos and replies. Media is prepared from 60 minutes before the post's time. A post goes out once or is marked failed with a reason; the Engine never resends on its own.
4. **X rules.** X accounts belong only to an account partner (personal profiles). X takes no video. A two-way brand firewall keeps company and brokerage words off X and X handles off every other account.
5. **Accounts tab.** Marketing gains an **Accounts** tab: each social account's connection, who signed in, when it expires, which publisher posts it now, and Connect, Sign in again and Disconnect for the partner's own accounts.

## Non-goals

- Meta paid ads, ad creatives, budgets, spend controls and lead cost attribution (Batch 2B).
- The multi-channel Marketing hub, brand voice split, the X reply workspace and the community group workflow (Batch 2C).
- Retiring or changing the Blotato bridge. `engine/marketing/bridge.ts` keeps publishing every `external_publisher = 'blotato'` post.
- LinkedIn company pages publishing directly (question Q1), Facebook feed videos (question Q2), X Articles (no publishing API; decision D-12), sign-in reminder emails, and new readings from any platform.
- Setting a cut-over time from the App. It stays a reviewed data change (decision D-7).

## Success criteria

- Every slice criterion in [slices.yaml](slices.yaml) passes on the integrated head with `npm run check`.
- The 52-row [replay fixture](replay-fixture.json) returns every expected result in [verification](verification.md#synthetic-replay-scenario).
- The three negative controls fail as drawn: a tampered or wrongly keyed token is refused, a company-owned X account and an X video post are refused, and no post can be held by both publishers.
- After deploy, the coordinator runs the dry runs in [verification](verification.md#after-deploy) on real accounts before any `engine_publishes_from` is set.

## System boundaries

- **Engine Worker and `next` database.** One migration (`schema/add-direct-publishing.sql`) with additive, database-enforced rules; three partner routes and one callback; one cron step beside the Blotato bridge.
- **Workers KV `SOCIAL_TOKENS`.** Sealed tokens and short-lived sign-in states. Nothing else reads it. Tokens never reach PostgreSQL, a log line or a response.
- **R2 `post_media`.** Meta fetches media by the existing presigned URLs; LinkedIn and X receive bytes the Worker reads from the bucket.
- **App.** One new tab and readable failure reasons. The screen holds no publishing rule.
- **Studio.** The weekly job stops naming a publisher; the Engine decides.

All examples in this folder are made up. Partners appear as `Example Partner A` and `B` with slugs `partner_a` and `partner_b`, a company as `Example Brokerage`, and hosts end in `example.test`.
