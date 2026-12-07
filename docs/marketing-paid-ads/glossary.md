# Glossary

Brokerage terms follow the [repository glossary](../glossary.md). "Account" alone means a national account; this drawing says **social account** for a `next.social_account` row and **ad account** for the brokerage's Meta ad account.

| Term                 | Meaning                                                                                                                                                                         |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ad                   | One `next.ad` row: a paid promotion of one published Facebook post, with its own tracked link. Maps to exactly one Meta campaign, ad set and ad (D-9).                          |
| Ad version           | One `next.ad_version` row: headline, call to action, audience, placements, flight and caps. Insert only; an edit is a new version.                                              |
| Approved version     | The one version an account partner approved (`next.ad_approval`). Nothing reaches Meta without it.                                                                              |
| Flight               | The approved `starts_at` to `ends_at`, at most 90 days.                                                                                                                         |
| Daily cap            | The most an ad may spend in one Central day, in whole cents. Meta's daily budget is four sevenths of it (D-3).                                                                  |
| Lifetime cap         | The most an ad may spend in total, in whole cents; Meta's campaign `spend_cap`. At least 10000 ($100), Meta's minimum.                                                          |
| Monthly ceiling      | `next.ad_spend_ceiling.ceiling_cents` for one Central month. Set only by reviewed SQL.                                                                                          |
| Commitment           | For a month: the lifetime caps of every approved, launching, live or paused ad whose flight touches it, plus the recorded spend of finished ads. Never above the ceiling (D-4). |
| Launch               | The launcher building the Meta objects paused, verifying them, then switching them on (PA-6).                                                                                   |
| Control              | A pause, resume or stop asked by a partner or the guard (`next.ad_control`), with whether Meta confirmed it.                                                                    |
| Spend guard          | The 15-minute check that stops or pauses an ad at a cap or the ceiling, or when Meta disapproves it (PA-10).                                                                    |
| Reading              | One `next.ad_spend_reading` row: an ad's spend, impressions and link clicks for one day as Meta reported it at one time. The latest of a day counts.                            |
| Cost per lead        | An ad's spend divided by its attributed leads, to the nearest cent with halves up; none with no leads.                                                                          |
| Campaign, ad set, ad | Meta's three levels: the campaign holds the objective and spend cap, the ad set the budget, schedule and audience, the ad the creative.                                         |
| Creative             | Meta's ad content: the post's text, the headline, the image and the call to action, pointing at the ad's tracked link.                                                          |
| System user          | A Meta Business user that is not a person; its token does not expire (D-2).                                                                                                     |
| Advantage+ audience  | Meta's option to widen an audience beyond the one chosen. Always off here (`advantage_audience: 0`).                                                                            |
| Placement            | Where the ad shows: Facebook feed, Instagram feed, or both.                                                                                                                     |
| Special ad category  | Meta's restricted classes (housing, credit, employment, social issues). None here (D-13).                                                                                       |
