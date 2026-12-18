# Current state at the pin

The base supplies dated lead and Radar evidence, contact restrictions, referral paths, reminder proposals, lead documents, representation evidence and payment records. The missing pieces are a weekly projection and Home move, confirmed lead reminders in Home, reviewed trial and qualification evidence, and an outcome read that follows those records through collections.

## Keep or drop

| Unit                                      | Evidence at the pin                                                                                                                                                                       | Disposition                                                                                                                         |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Lead timing and reachability              | [Lead timing](../../engine/leads/opportunity-timing.ts), [reachability contract](../../shared/leads.ts) and lease estimate in [schema](../../schema/next.sql)                             | Keep and project separately. Confidence on a saved estimate is not a confirmed date.                                                |
| Contact eligibility                       | [Shared holds](../../engine/contact-holds.ts) and [Leads brief](../screens/leads.md)                                                                                                      | Keep claim, identity, opt-out, hold, recent contact, ownership and channel rules.                                                   |
| Territory Radar                           | [Match code](../../engine/territory-radar/matches.ts) matches place, use and timing. [Ingest](../../engine/territory-radar/ingest.ts) uses existing fingerprints.                         | Keep existing matching. Add explicit practice evidence to the opportunity projection. A geographic match is context.                |
| Relationships                             | [Warm paths](../../engine/relationships/next-network-paths.ts), [outcomes](../../engine/relationships/next-network-outcomes.ts) and [brief](../screens/relationships.md)                  | Keep ranked paths, existing introduction saves and private quotes. Use related needs to surface referral gaps.                      |
| Review marks                              | [Weekly review constraints](../../schema/next.sql)                                                                                                                                        | Keep shared lead and deal marks. Read and save lead marks from the new Home move.                                                   |
| Doc next-step proposals and one open step | [Proposal handler](../../engine/proposals.ts) has merge behavior for some deal evidence. The [schema](../../schema/next.sql) constrains ordinary open steps by owner and target.          | Keep proposal review and extend matching for lead steps. The deal merge does not establish lead merge behavior.                     |
| Home step eligibility                     | [Home step targets](../../engine/home-steps.ts) accept deal, vendor and building. [Quiet lead reads](../../engine/leads/quiet-follow-ups.ts) supply cadenced nudges.                      | Extend eligibility for confirmed lead steps. Suppress overlapping quiet nudges for the same owner when a confirmed step is visible. |
| Warm reply routing                        | [Read](../../engine/lead-management/warm-replies.ts) scopes a reply to the sending partner. [Inquiry review](../screens/leads.md#leads-from-marketing) has its own assignment.            | Keep sender and inquiry routing. Add a reviewed qualification with a dated source.                                                  |
| Public intake offers                      | [Schema](../../schema/next.sql) seeds six active offer records, three matching the proposed internal names. [Public hub](../../engine/marketing/inquiries/page.ts) uses configured links. | Keep both. The six seeded rows do not establish a deployed public count. Internal work outlines do not add public intake offers.    |
| Contact draft and file versions           | [Draft and version constraints](../../schema/next.sql) and [file handler](../../engine/attachments.ts)                                                                                    | Keep one human-send draft per lead and explicit lead filing. Add the comparison and preparation actions.                            |
| Scorecards                                | [Campaign read](../../engine/lead-management/scorecard.ts) reserves positive. [App view](../../app/src/ui/lead-management/scorecard-view.tsx) already shows Verified marketing results.   | Keep both. The new outcomes read covers the dated trail and reconciles the same marketing evidence.                                 |
| Representation and collections            | [Deal evidence](../../engine/deals/plan-read.ts) identifies signed agreements. [Invoice ledger](../screens/invoices.md) separates a sent invoice and received payment.                    | Read existing signed evidence and each receipt. Keep unknown origins visible.                                                       |
| Knowledge                                 | [Doc Knowledge draft](../../engine/doc-knowledge-draft.ts) supports drafting, checks source access and treats lessons as references.                                                      | Keep the existing review path. No new lesson family or promotion rule.                                                              |
| Home groups and filters                   | [Move queue](../../app/src/ui/home/move-queue.ts), [Home brief](../screens/home-inbox.md) and [decision log](../decisions.md)                                                             | Keep the groups, the outreach filter and inquiry exception. Add the new weekly move to Today.                                       |
| Leads map                                 | [Territory map](../../app/src/ui/js/leads-territory-map.ts)                                                                                                                                      | Extend with coverage, opportunity and gap counts linked to the underlying records.                                                  |
| Weekly and outcomes contracts             | The pinned Engine has no weekly opportunity route and the Scorecard has no What paid off section.                                                                                         | New signed-in projections plus reviewed activity evidence for qualification and trials.                                             |
| Legacy behavior to remove                 | A same-owner quiet nudge would repeat the action while the confirmed lead reminder is visible.                                                                                            | Drop only the duplicate nudge for that state.                                                                                       |

## Source inventory

The present and absent probes run against the commit in the plan. The tool verifies the projection with three negative controls.

Probe lock: 36 7b2cae0150b1

```text
K-timing-evidence|repo|present|engine/leads/opportunity-timing.ts|export const opportunityTiming = sql<LeadOpportunityTiming>
K-reachability|repo|present|shared/leads.ts|classification: "reachable" \| "research";
K-lease-estimate|repo|present|schema/next.sql|add lease_estimate_confidence text check \(lease_estimate_confidence in \('high', 'medium', 'low'\)\)
K-holds|repo|present|engine/contact-holds.ts|export const heldParties = sql
K-radar-matches|repo|present|engine/territory-radar/matches.ts|export function projectLiveMatches\(
K-warm-paths|repo|present|engine/relationships/next-network-paths.ts|export function compareWarmPaths\(
K-referral-outcomes|repo|present|engine/relationships/next-network-outcomes.ts|export async function readRelationshipOutcomes\(
K-intro-unconfirmed|repo|present|docs/screens/relationships.md|Willingness to introduce stays unconfirmed until the partner hears back
K-step-merge|repo|present|schema/next.sql|merged_step_id uuid constraint proposal_merged_step references next_step
K-one-open-step|repo|present|schema/next.sql|create unique index next_step_one_open_per_owner on next_step
K-home-step-targets|repo|present|engine/home-steps.ts|\["deal", "vendor", "building"\]\.includes\(homeStepTarget\(step\)\)
K-warm-replies|repo|present|engine/lead-management/warm-replies.ts|export function partnerWarmRepliesSql\(
K-offer-catalog|repo|present|schema/next.sql|\('lease_math_review', 'Lease math review'
K-human-send|repo|present|schema/next.sql|requires_human_send boolean not null default true check \(requires_human_send\)
K-lead-document|repo|present|schema/next.sql|create table lead_document \(
K-positive-held|repo|present|engine/lead-management/scorecard.ts|'positive', 0,
K-credit-ambiguous|repo|present|engine/activity/deal-attribution.ts|return \{ kind: "ambiguous", candidates: deals \} as const
K-collected|repo|present|schema/next.sql|constraint commission_payment_received_after_invoice check
K-lesson-proposal|repo|present|schema/next.sql|create function propose_marketing_lesson\(owner_id uuid, lesson_key text
K-review-marks|repo|present|schema/next.sql|create table weekly_review \(
K-territory-map|repo|present|app/src/ui/js/leads-territory-map.ts|export async function mountTerritoryMap\(
K-move-groups|repo|present|app/src/ui/home/move-queue.ts|export const moveGroups
K-leads-filter-rule|repo|present|docs/decisions.md|All includes outreach drafts in Today, and Leads shows only outreach drafts
K-no-cold-calls|repo|present|docs/screens/leads.md|Phone callbacks belong to inbound inquiries
N-week-route|repo|absent|engine/worker.ts|opportunityWeek|opportunities/routes
N-week-contract|repo|absent|shared/leads.ts|opportunity-week\.v1
N-timing-states|repo|absent|shared/leads.ts|"confirmed" \| "possible" \| "unknown"
N-opportunity-review|repo|absent|schema/next.sql|create table lead_opportunity_review
N-lead-reminder|repo|absent|engine/home-steps.ts|surfaced_early|Surfaced early
N-digest-move|repo|absent|app/src/ui/home/move-queue.ts|Weekly review|weekly_opportunities
N-outcomes|repo|absent|app/src/ui/lead-management/scorecard-view.tsx|What paid off
N-coverage-layer|repo|absent|app/src/ui/js/leads-territory-map.ts|Coverage|research gap
K-signed-agreement|repo|present|engine/deals/plan-read.ts|era_file.kind = 'signed_representation_agreement'
K-hub-config|repo|present|engine/marketing/inquiries/page.ts|hubCodes\(env.MARKETING_HUB_LINKS\)
K-scorecard-results|repo|present|app/src/ui/lead-management/scorecard-view.tsx|MarketingAttributionResults attribution=\{scorecard.attribution\}
K-radar-source|repo|present|schema/next.sql|fingerprint text not null unique check
```
