# Glossary

Terms from [the Phase 1 glossary](../marketing-engine/glossary.md) and [the brokerage glossary](../glossary.md) keep their meaning. This page adds the terms this drawing introduces.

| Term                                                             | Meaning                                                                                                                          |
| ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| **Mine**                                                         | The partner view showing the signed-in partner's accounts and shared company accounts, with editing allowed. `?partner=` absent. |
| **All partners**                                                 | Read-only view of every owner's posts and accounts, naming the owner on each. `?partner=all`.                                    |
| **Owner view**                                                   | Read-only view of one other partner or company. `?partner=<slug or owner id>`.                                                   |
| **Canonical value**                                              | The query value the App writes back for a view; `null` means the parameter is removed.                                           |
| **Status strip**                                                 | The four cells at the top of **Mine**: awaiting approval, next auto-publish, your LinkedIn sync, posting coverage.               |
| **Team snapshot**                                                | The **All partners** table with one row per owner from `teamSnapshot`.                                                           |
| **Posting coverage**                                             | Accounts with at least one active post this week, out of the view's accounts.                                                    |
| **Active post**                                                  | A post whose status is not `cancelled` or `failed`.                                                                              |
| **Next auto-publish**                                            | The earliest `scheduled` post after now; a `scheduled` post goes out unless cancelled.                                           |
| **Owner-matched sync**                                           | A sync row whose `owner.id` equals the partner being shown; Meta rows have no owner and are shared.                              |
| **Calendar**                                                     | The Monday-to-Sunday grid of post cards in Queue. `?view=` absent.                                                               |
| **List**                                                         | The existing day-grouped split list in Queue. `?view=list`.                                                                      |
| **Review workspace**                                             | The panel or sheet opened by a card or row, `?post=<id>`: slides, checks, edit diff, why this angle.                             |
| **Slide switcher**                                               | One-at-a-time view of a post's media with Previous, Next, a thumbnail strip and arrow keys.                                      |
| **Finding**                                                      | One string in a check's `findings`; for the AI writing detector, a flagged token window.                                         |
| **Edit diff**                                                    | `captionDiff` runs of same, added and removed words between the saved text and the draft.                                        |
| **Source title**                                                 | `sources[].title`: the newest approved or retired knowledge revision title behind an idea.                                       |
| **Template gallery**                                             | The Templates tab, filtered by `?format=` and `?approval=`.                                                                      |
| **Resting**                                                      | A template inside its 21-day rest on an account (rotation rule 1); `free_after` is when the rest ends.                           |
| **Fresh**                                                        | A template introduced within the last 60 days (rotation rule 7).                                                                 |
| **Needs first approval**                                         | A template whose `is_approved` is false; its first post waits for a partner.                                                     |
| **Sandboxed preview**                                            | Template HTML served by MU-11 and drawn in `<iframe sandbox="">`: no scripts, forms, network or same-origin access.              |
| **Brain & voice**                                                | The tab listing approved claims, playbook and visual rules, the signed-in partner's voice guide, and proposed lessons.           |
| **Voice guide**                                                  | Knowledge tagged `marketing_voice` and private to one partner.                                                                   |
| `marketingTemplates`                                             | Engine router for `GET /marketing/templates` and `/marketing/templates/:id/preview`.                                             |
| `marketingBrain`                                                 | Engine router for `GET /marketing/brain?week=`.                                                                                  |
| `resolvePartnerView`, `syncFor`, `syncNoticeFor`, `teamSnapshot` | Pure App functions in `app/src/ui/marketing-view.ts`.                                                                            |
| `resolveQueueView`, `calendarDays`, `captionDiff`                | Pure App functions in `app/src/ui/marketing-calendar-model.ts`.                                                                  |
| `filterTemplates`                                                | Pure App function in `app/src/ui/marketing-templates-model.ts`.                                                                  |
