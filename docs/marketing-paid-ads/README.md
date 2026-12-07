# Paid ads: partner-approved Meta ads with hard budget caps and lead cost

This is the Gate 1 drawing for [#2251](https://github.com/DoctorCRE/doctorcre-engine/issues/2251), Phase 2 Batch 2B of the marketing engine: run Facebook and Instagram ads through the Meta Marketing API (Graph `v25.0`) only after a partner approves the exact ad, audience, schedule and budget caps, stop or pause any ad at once, and show what each ad cost per lead beside organic results. It is reconciled against Engine `52f11aeec96885b4807ff1bac42483871e3c798d`, which already includes Batch 2A direct publishing ([#2210](https://github.com/DoctorCRE/doctorcre-engine/pull/2210)).

Open [the blueprint](index.html) for the owner-facing diagrams and a preview of the Paid ads tab and its approval card. The pages below are the engineering contract.

| Page                                               | What it covers                                                                                               |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| [Flows](flows.md)                                  | Steps `PA-1`..`PA-14`: inputs, outputs, wire shapes, saved fields, money types, refusals, access             |
| [Current state](current-state.md)                  | Pinned commit, keep-or-drop table, executable source probe, routes and jobs at the pin                       |
| [Slices](slices.md) and [slices.yaml](slices.yaml) | Five build slices, file ownership, dependencies, proofs                                                      |
| [Lanes](lanes.md)                                  | Four lanes, disjoint write sets, start and integration order                                                 |
| [Questions](questions.md)                          | Open owner decisions with recommended defaults                                                               |
| [Decisions](decisions.md)                          | Locked owner rulings and the architecture decisions this drawing makes                                       |
| [Glossary](glossary.md)                            | Terms and Meta API nouns                                                                                     |
| [Verification](verification.md)                    | Probe record, negative controls, replay scenario, contract assertions, render checks, after-deploy dry run   |
| [Foreman plan](foreman-plan.yaml)                  | Large-plan index with [replay fixture](replay-fixture.json) and [starting state](replay-starting-state.json) |
| [Views](views/)                                    | Mermaid sources and rendered SVGs used by the blueprint                                                      |

## Goal

A partner turns a published Facebook Page post into an ad, picks who should see it, when it runs and the most it may spend per day and in total, and approves that exact version. Only then does the Engine build the ad at Meta, paused, read it back, and switch it on. Every cent is held in integer cents. The database refuses any approval that would let the month's ads exceed the owner's monthly ceiling. Partners can pause, resume, stop one ad or stop every ad, and the Engine records what was asked and whether Meta confirmed it. The Scorecard shows spend, impressions, clicks, attributed leads and cost per lead for paid ads beside organic results.

## Scope

1. **Draft and version.** A draft names one published Facebook Page post (its final text and media are the creative), a headline, a call to action, a destination behind a new tracked link, an audience, placements (Facebook, Instagram or both), start and end times, and a daily and a lifetime cap in integer cents. Every edit is a new version.
2. **Approve the exact version.** An account partner approves one version. Approval saves nothing at Meta. The database checks the caps, the flight, the approver and the monthly ceiling.
3. **Launch paused, verify, then switch on.** A one-minute job builds the campaign, ad set, image, creative and ad at Meta, each `PAUSED`, finds an object it already made by its exact name before creating another, reads everything back against the approved version, and only then sets the ad, ad set and campaign `ACTIVE`. No Meta call ever runs inside a database transaction.
4. **Hard caps.** The lifetime cap is the campaign's Meta `spend_cap`. The Meta daily budget is four sevenths of the daily cap, so Meta's own pacing (up to 75% over the daily budget on a day) cannot pass the cap. The database refuses an approval over the monthly ceiling. A spend guard reads Meta every 15 minutes and stops or pauses an ad that reaches a cap anyway.
5. **Pause, resume, stop, stop all.** Pause and stop are recorded first and retried every minute until Meta confirms. Resume is never retried by itself.
6. **Lead cost.** Each ad has its own tracked link (`/go/<code>`). Leads attributed to that link count for the ad. The Scorecard gains a Paid ads section.
7. **Paid ads tab.** Marketing gains a **Paid ads** tab: the drafts, the approval card in plain words, live spend against caps, controls and the month's ceiling.

## Non-goals

- The multi-channel Marketing hub, brand voice split, X reply workspace and community groups (Batch 2C).
- Consented real-deal posts, `doctorcre.com` Search Console and the newsletter (Phase 3).
- Retiring or changing Blotato, and any change to Batch 2A direct publishing, sign-in or the Accounts tab.
- Meta Lead Ads instant forms (question Q4), carousel, video and catalog ads, LinkedIn or X ads, lookalike and custom audiences, Advantage+ audience expansion, conversion API and pixels.
- Editing a launched ad. A changed ad is a new ad, as a retry is a new post.
- Setting the monthly ceiling from the App. It stays reviewed data (decision D-6).

## Success criteria

- Every slice criterion in [slices.yaml](slices.yaml) passes on the integrated head with `npm run check`.
- The 58-row [replay fixture](replay-fixture.json) returns every expected result in [verification](verification.md#synthetic-replay-scenario).
- The three behavior negative controls fail as drawn: an approval over the monthly ceiling is refused, money that is not whole cents is refused, and an approved version cannot change.
- After deploy, the coordinator runs the dry run in [verification](verification.md#after-deploy) before any real spend.

## System boundaries

- **Engine Worker and `next` database.** One migration (`schema/add-paid-ads.sql`) with database-enforced caps, approvals and the monthly ceiling; two partner routers; one cron call that runs the launcher every minute and readings with the guard every 15 minutes.
- **Meta Marketing API, Graph `v25.0`.** Reached only by the Engine, only outside database transactions, with the Worker secrets `META_ADS_TOKEN` and `META_AD_ACCOUNT_ID`. Neither value is in this repository, a log line, a response or a database row.
- **Tracked links.** The existing `/go/` redirect and `link_click` rows; a tracked link may now belong to an ad.
- **App.** One new tab and one Scorecard section. The screen holds no money rule.

All examples in this folder are made up. Partners appear as `Example Partner A` and `B` with slugs `partner_a` and `partner_b`, a company as `Example Brokerage`, hosts end in `example.test`, and every Meta ID is an invented number.
