# Decisions

## Owner rulings carried into this drawing

Confirmed by the owner before this drawing (2026-12-04 and 2026-12-05) and not reopened here.

| #   | Ruling                                                                                                                                                                                                                                                                                                                   | Drawing reference                                                 |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- |
| O-1 | Batch 2A publishes directly to LinkedIn (personal profiles and company pages; text, image, PDF document, video), Facebook Pages (text, photo, several photos, video, Reel), Instagram professional accounts linked to a Facebook Page (photo, carousel, Reel, prepared 60 minutes early) and X (personal profiles only). | DP-9..DP-15; Q1 and Q2 hold the two parts a platform gate decides |
| O-2 | Cut-over is staged per social account through the existing `social_account.engine_publishes_from`. With it null, or before it, the Blotato bridge handles the post unchanged; from it on, the Engine does, and the bridge skips it.                                                                                      | DP-7, DP-17                                                       |
| O-3 | Meta Business Verification is done. Meta app IDs, tokens and secrets stay out of this repository and are named only by Worker secret.                                                                                                                                                                                    | DP-2, DP-3, access boundaries                                     |
| O-4 | X is personal-profile only and never a company page; it is standalone-first, not threads-first; it takes single posts, images, replies and long text within X's rules; it takes no video; a two-way firewall keeps company and brokerage branding off X and personal X branding off company and brokerage channels.      | DP-8, DP-9, DP-15                                                 |
| O-5 | OAuth tokens are encrypted at rest with AES-GCM under the Worker secret `SOCIAL_TOKEN_KEY`, kept in Workers KV `SOCIAL_TOKENS`, never logged, never in PostgreSQL and never returned by an API.                                                                                                                          | DP-5                                                              |
| O-6 | Paid ads (Batch 2B), the multi-channel hub, voice split, X reply workspace and community group work (Batch 2C), and retiring the Blotato bridge are out of scope.                                                                                                                                                        | README non-goals                                                  |

## Architecture decisions

**D-1 Tokens live in Workers KV, sealed.** `SOCIAL_TOKENS` holds `social_token:<social_account_id>` and `sign_in_state:<sha256-hex>`. The value is `v1.<iv>.<ciphertext>` with AES-256-GCM, a random 12-byte IV and associated data naming the key, so a value copied to another social account does not open. Why: the schema comment at `schema/next.sql:2880` and the owner ruling put tokens outside the database the old system also reads; Workers KV is the Cloudflare store the Worker already can bind; WebCrypto AES-GCM needs no package. Checked: Cloudflare Secrets Store (account-level, not per-record writable from a Worker) and storing ciphertext in PostgreSQL (ruled out by O-5).

**D-2 One fixed callback per provider.** `/api/engine/marketing/sign-in/{linkedin|meta|x}/callback` on the App origin, so each developer app registers three stable redirect URIs; the social account travels in the sealed sign-in state, never in the URL.

**D-3 Sign-in states are single use and bound.** A state names the partner and provider that started it and lives 10 minutes. Every mismatch answers `400 invalid_state` with no detail, so the callback is no oracle. The provider's own one-time `code` stops replays inside the window.

**D-4 Refresh claimed before calling the provider.** X rotates its refresh token on every use, so two refreshes at once would lose it. `freshToken` claims the refresh in a short transaction (taking `pg_advisory_xact_lock` only while checking and inserting a hashed `save_receipt` with a 30-second cooldown), commits before calling X, reloads from KV, and saves the rotated token outside any database transaction. A racing worker that does not win the claim throws `RefreshInFlight` so the post stays `scheduled` for the next minute's run instead of calling X twice. LinkedIn personal tokens have no refresh token and simply expire after 60 days (the 2026-11-13 ruling accepted signing in again). Meta Page tokens do not expire.

**D-5 Intake decides the publisher; the database guards both directions.** `publisherFor` sets `external_publisher` at intake from the social account's cut-over time. The existing trigger already refuses an Engine post before the cut-over; the new `post_blotato_before_engine_publishes_from` trigger refuses a Blotato post at or after it, and `social_account_one_publisher` refuses moving a cut-over time across live posts. Why: the owner's "no double-publish" rule becomes a database invariant instead of two jobs agreeing.

**D-6 The studio stops naming a publisher.** `external_publisher` leaves the intake input and `studio/marketing/weekly.ts`. Intake's input is a strict object, so a studio Mac still sending the field is refused with `400 invalid_post` until it pulls the merged head; the coordinator updates both studio checkouts after deploy and before the next Monday 07:00 run.

**D-7 Cut-over times are reviewed data, not an App button.** The Engine role has no update grant on `engine_publishes_from`. The coordinator applies one reviewed SQL statement per social account after that account's dry run (see [verification](verification.md#after-deploy)). The Accounts tab shows the time read only.

**D-8 Prepare 60 minutes early, send once.** Review closes an hour before each post (`post_text_before_review_closes`), so the text is final when media is prepared. Preparing is safe to repeat; sending is not. A claimed post that gets no clear answer is marked `delivery_unconfirmed` after 30 minutes and never resent, because no platform offers an idempotency key and posting twice is worse than once late.

**D-9 Prepared media is a `post_handoff` row.** `action = 'prepare'` with `external_id = {"ids":[…]}`. Why: the table already records per-text-version handoffs with a primary key that makes the prepare row unique per version; adding one action value beats a new table.

**D-10 Media reach platforms two ways.** Meta fetches the existing 24-hour presigned R2 URLs (`engine/post-media.ts`); LinkedIn and X receive bytes the Worker streams from the `POST_MEDIA` bucket. No bucket becomes public.

**D-11 X rules live where they bind.** No X video: `platform_format` loses `('x','video')`. Personal-only: a generated column and foreign key tie every X social account to an account partner. Four images, 280 weighted characters (25,000 with long posts) and Instagram's 30 hashtags are platform limits, not business rules, so they live in `platformRefusals`, run at intake and again before sending. Checked package: `twitter-text` 3.1.0 has had no release since 2019; the weighting rule needed here is twelve lines.

**D-12 X Articles are long posts.** X offers no API to publish Articles. A long-form X post is a post over 280 weighted characters on a social account whose sign-in reported `Premium` or `PremiumPlus`; otherwise the post fails before sending with `text_too_long`.

**D-13 Brand words are rows.** `brand_term` holds the brokerage's brand words; company-owned social account handles and X handles come from `social_account`. Real words are applied by reviewed SQL outside this public repository. The firewall runs at intake and again on the final text, so an edit cannot slip a brand word through.

**D-14 Facebook gains several photos.** `platform_format` gains `('facebook','photo_set')`, posted as one feed post with attached unpublished photos.

**D-15 Pinned API versions.** Graph `v25.0` (the version `engine/marketing/meta-sync.ts` already uses), `LinkedIn-Version: 202609`. Each is one constant in its adapter, moved forward once a year.

**D-16 Missing secrets never block a deploy.** None of the new secrets join `secrets.required`. Routes answer `503 social_sign_in_unavailable` and due Engine posts fail `needs_sign_in`, which only matters once reviewed SQL has cut a social account over.

**D-17 Disconnect deletes the token only.** It writes no row and does not call the provider; `social_sign_in` stays history.

**D-18 The App gets one tab now.** Batch 2C redesigns Marketing; until then **Accounts** is a sixth tab, and Mine, owner and All partners views follow the existing partner view rules.

**D-19 KV namespaces are created before dispatch.** Created before dispatch with `wrangler kv namespace create`: production `SOCIAL_TOKENS` id `d5b36e81489243c48e0490cb02fdd395`, staging `SOCIAL_TOKENS` id `59bc67e6983041808c1aae21f32e89fb`. Namespace IDs are not secrets.
