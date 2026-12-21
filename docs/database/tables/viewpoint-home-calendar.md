# Home and calendar

Each line shows a connection. The foreign keys below name the exact columns.

### Attention interrupt delivery

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Attention interrupt delivery"]
  n0["Users and jobs (area)"]
  center --- n0
```

### Attention release assignment

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Attention release assignment"]
  n0["Users and jobs (area)"]
  center --- n0
```

### Attention sweep delivery

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Attention sweep delivery"]
  n0["Morning digest delivery"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Calendar agenda

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Calendar agenda"]
  n0["Users and jobs (area)"]
  center --- n0
```

### Calendar occurrence

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Calendar occurrence"]
  n0["Users and jobs (area)"]
  center --- n0
```

### Calendar review dismissal

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Calendar review dismissal"]
  n0["Users and jobs (area)"]
  center --- n0
```

### Contract date warning

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Contract date warning"]
  n0["Deals (area)"]
  center --- n0
  n1["Leases (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Deal watch cursor

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal watch cursor"]
  n0["Users and jobs (area)"]
  center --- n0
```

### Deal watch delivery

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal watch delivery"]
  n0["Deals (area)"]
  center --- n0
  n1["Home update"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Deal watch subscription

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal watch subscription"]
  n0["Deals (area)"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Home mark

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Home mark"]
  n0["Activity (area)"]
  center --- n0
  n1["Email (area)"]
  center --- n1
  n2["Home update"]
  center --- n2
  n3["Knowledge (area)"]
  center --- n3
  n4["Offers (area)"]
  center --- n4
  n5["People (area)"]
  center --- n5
  n6["Users and jobs (area)"]
  center --- n6
  n7["Vendors and territories (area)"]
  center --- n7
```

### Home update

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Home update"]
  n0["Deal watch delivery"]
  center --- n0
  n1["Deals (area)"]
  center --- n1
  n2["Doc (area)"]
  center --- n2
  n3["Home mark"]
  center --- n3
  n4["Partner push event"]
  center --- n4
  n5["Property (area)"]
  center --- n5
  n6["Relationships (area)"]
  center --- n6
  n7["Users and jobs (area)"]
  center --- n7
```

### Home vendor focus

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Home vendor focus"]
  n0["Users and jobs (area)"]
  center --- n0
```

### Morning digest delivery

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Morning digest delivery"]
  n0["Attention sweep delivery"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Partner ask

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Partner ask"]
  n0["Activity (area)"]
  center --- n0
  n1["Changes and preferences (area)"]
  center --- n1
  n2["Offers (area)"]
  center --- n2
  n3["People (area)"]
  center --- n3
  n4["Relationships (area)"]
  center --- n4
  n5["Users and jobs (area)"]
  center --- n5
```

### Partner push event

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Partner push event"]
  n0["Home update"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Updates filing check

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Updates filing check"]
  n0["Changes and preferences (area)"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Weekly review

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Weekly review"]
  n0["Deals (area)"]
  center --- n0
  n1["Relationships (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

## Foreign keys

| From table and columns                                                                                              | To table and columns                                                                                           |
| ------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| [attention_interrupt_delivery](next.attention_interrupt_delivery.md) (`user_id`)                                    | [app_user](next.app_user.md) (`id`)                                                                            |
| [attention_release_assignment](next.attention_release_assignment.md) (`recipient_id`, `is_account_partner`)         | [app_user](next.app_user.md) (`id`, `is_account_partner`)                                                      |
| [attention_sweep_delivery](next.attention_sweep_delivery.md) (`user_id`, `is_account_partner`)                      | [app_user](next.app_user.md) (`id`, `is_account_partner`)                                                      |
| [calendar_agenda](next.calendar_agenda.md) (`changed_by_user_id`)                                                   | [app_user](next.app_user.md) (`id`)                                                                            |
| [calendar_agenda](next.calendar_agenda.md) (`changed_for_user_id`)                                                  | [app_user](next.app_user.md) (`id`)                                                                            |
| [calendar_agenda](next.calendar_agenda.md) (`user_id`)                                                              | [app_user](next.app_user.md) (`id`)                                                                            |
| [calendar_agenda](next.calendar_agenda.md) (`changed_by_job`)                                                       | [job](next.job.md) (`slug`)                                                                                    |
| [calendar_occurrence](next.calendar_occurrence.md) (`user_id`)                                                      | [app_user](next.app_user.md) (`id`)                                                                            |
| [calendar_review_dismissal](next.calendar_review_dismissal.md) (`changed_by_user_id`)                               | [app_user](next.app_user.md) (`id`)                                                                            |
| [calendar_review_dismissal](next.calendar_review_dismissal.md) (`changed_for_user_id`)                              | [app_user](next.app_user.md) (`id`)                                                                            |
| [calendar_review_dismissal](next.calendar_review_dismissal.md) (`user_id`)                                          | [app_user](next.app_user.md) (`id`)                                                                            |
| [calendar_review_dismissal](next.calendar_review_dismissal.md) (`changed_by_job`)                                   | [job](next.job.md) (`slug`)                                                                                    |
| [contract_date_warning](next.contract_date_warning.md) (`owner_id`)                                                 | [app_user](next.app_user.md) (`id`)                                                                            |
| [contract_date_warning](next.contract_date_warning.md) (`critical_date_id`)                                         | [critical_date](next.critical_date.md) (`id`)                                                                  |
| [contract_date_warning](next.contract_date_warning.md) (`deal_id`)                                                  | [deal](next.deal.md) (`id`)                                                                                    |
| [deal_watch_cursor](next.deal_watch_cursor.md) (`user_id`)                                                          | [app_user](next.app_user.md) (`id`)                                                                            |
| [deal_watch_delivery](next.deal_watch_delivery.md) (`user_id`)                                                      | [app_user](next.app_user.md) (`id`)                                                                            |
| [deal_watch_delivery](next.deal_watch_delivery.md) (`deal_id`)                                                      | [deal](next.deal.md) (`id`)                                                                                    |
| [deal_watch_delivery](next.deal_watch_delivery.md) (`update_id`, `user_id`)                                         | [home_update](next.home_update.md) (`id`, `user_id`)                                                           |
| [deal_watch_subscription](next.deal_watch_subscription.md) (`user_id`)                                              | [app_user](next.app_user.md) (`id`)                                                                            |
| [deal_watch_subscription](next.deal_watch_subscription.md) (`deal_id`)                                              | [deal](next.deal.md) (`id`)                                                                                    |
| [doc_skill_push_event](next.doc_skill_push_event.md) (`user_id`, `event_key`)                                       | [home_update](next.home_update.md) (`user_id`, `event_key`)                                                    |
| [home_mark](next.home_mark.md) (`changed_by_user_id`)                                                               | [app_user](next.app_user.md) (`id`)                                                                            |
| [home_mark](next.home_mark.md) (`changed_for_user_id`)                                                              | [app_user](next.app_user.md) (`id`)                                                                            |
| [home_mark](next.home_mark.md) (`user_id`)                                                                          | [app_user](next.app_user.md) (`id`)                                                                            |
| [home_mark](next.home_mark.md) (`home_update_id`, `user_id`)                                                        | [home_update](next.home_update.md) (`id`, `user_id`)                                                           |
| [home_mark](next.home_mark.md) (`changed_by_job`)                                                                   | [job](next.job.md) (`slug`)                                                                                    |
| [home_mark](next.home_mark.md) (`knowledge_revision_id`)                                                            | [knowledge_revision](next.knowledge_revision.md) (`home_review_id`)                                            |
| [home_mark](next.home_mark.md) (`call_follow_up_id`)                                                                | [next_step](next.next_step.md) (`home_call_follow_up_id`)                                                      |
| [home_mark](next.home_mark.md) (`next_step_id`)                                                                     | [next_step](next.next_step.md) (`home_step_id`)                                                                |
| [home_mark](next.home_mark.md) (`waiting_on_party_id`)                                                              | [party](next.party.md) (`id`)                                                                                  |
| [home_mark](next.home_mark.md) (`town_confirmation_id`)                                                             | [property_market_city](next.property_market_city.md) (`home_review_id`)                                        |
| [home_mark](next.home_mark.md) (`proposal_id`)                                                                      | [proposal](next.proposal.md) (`id`)                                                                            |
| [home_mark](next.home_mark.md) (`reply_draft_id`, `user_id`)                                                        | [reply_draft](next.reply_draft.md) (`id`, `owner_user_id`)                                                     |
| [home_update](next.home_update.md) (`changed_by_user_id`)                                                           | [app_user](next.app_user.md) (`id`)                                                                            |
| [home_update](next.home_update.md) (`changed_for_user_id`)                                                          | [app_user](next.app_user.md) (`id`)                                                                            |
| [home_update](next.home_update.md) (`user_id`)                                                                      | [app_user](next.app_user.md) (`id`)                                                                            |
| [home_update](next.home_update.md) (`deal_id`)                                                                      | [deal](next.deal.md) (`id`)                                                                                    |
| [home_update](next.home_update.md) (`doc_child_job_id`, `user_id`, `doc_conversation_id`, `doc_turn_id`, `lead_id`) | [doc_child_job](next.doc_child_job.md) (`id`, `owner_user_id`, `conversation_id`, `parent_turn_id`, `lead_id`) |
| [home_update](next.home_update.md) (`doc_turn_id`, `user_id`, `doc_conversation_id`)                                | [doc_turn](next.doc_turn.md) (`id`, `owner_user_id`, `conversation_id`)                                        |
| [home_update](next.home_update.md) (`changed_by_job`)                                                               | [job](next.job.md) (`slug`)                                                                                    |
| [home_update](next.home_update.md) (`lead_id`, `lead_role`)                                                         | [party_role](next.party_role.md) (`party_id`, `role`)                                                          |
| [home_update](next.home_update.md) (`vendor_id`, `vendor_role`)                                                     | [party_role](next.party_role.md) (`party_id`, `role`)                                                          |
| [home_update](next.home_update.md) (`property_id`)                                                                  | [property](next.property.md) (`id`)                                                                            |
| [home_vendor_focus](next.home_vendor_focus.md) (`user_id`)                                                          | [app_user](next.app_user.md) (`id`)                                                                            |
| [morning_digest_delivery](next.morning_digest_delivery.md) (`user_id`)                                              | [app_user](next.app_user.md) (`id`)                                                                            |
| [morning_digest_delivery](next.morning_digest_delivery.md) (`user_id`, `is_account_partner`)                        | [app_user](next.app_user.md) (`id`, `is_account_partner`)                                                      |
| [morning_digest_delivery](next.morning_digest_delivery.md) (`user_id`, `sweep_window_at`)                           | [attention_sweep_delivery](next.attention_sweep_delivery.md) (`user_id`, `window_at`)                          |
| [partner_ask](next.partner_ask.md) (`note_id`, `note_kind`)                                                         | [activity](next.activity.md) (`id`, `kind`)                                                                    |
| [partner_ask](next.partner_ask.md) (`reply_id`, `note_kind`)                                                        | [activity](next.activity.md) (`id`, `kind`)                                                                    |
| [partner_ask](next.partner_ask.md) (`note_id`, `deal_id`)                                                           | [activity_about](next.activity_about.md) (`activity_id`, `deal_id`)                                            |
| [partner_ask](next.partner_ask.md) (`note_id`, `party_id`)                                                          | [activity_about](next.activity_about.md) (`activity_id`, `party_id`)                                           |
| [partner_ask](next.partner_ask.md) (`reply_id`, `deal_id`)                                                          | [activity_about](next.activity_about.md) (`activity_id`, `deal_id`)                                            |
| [partner_ask](next.partner_ask.md) (`reply_id`, `party_id`)                                                         | [activity_about](next.activity_about.md) (`activity_id`, `party_id`)                                           |
| [partner_ask](next.partner_ask.md) (`author_id`, `is_account_partner`)                                              | [app_user](next.app_user.md) (`id`, `is_account_partner`)                                                      |
| [partner_ask](next.partner_ask.md) (`recipient_id`, `is_account_partner`)                                           | [app_user](next.app_user.md) (`id`, `is_account_partner`)                                                      |
| [partner_ask](next.partner_ask.md) (`assignment_change_id`)                                                         | [change](next.change.md) (`id`)                                                                                |
| [partner_ask](next.partner_ask.md) (`result_step_change_id`)                                                        | [change](next.change.md) (`id`)                                                                                |
| [partner_ask](next.partner_ask.md) (`result_step_id`, `deal_id`)                                                    | [next_step](next.next_step.md) (`id`, `deal_id`)                                                               |
| [partner_ask](next.partner_ask.md) (`result_step_id`, `party_id`)                                                   | [next_step](next.next_step.md) (`id`, `party_id`)                                                              |
| [partner_ask](next.partner_ask.md) (`step_id`, `deal_id`)                                                           | [next_step](next.next_step.md) (`id`, `deal_id`)                                                               |
| [partner_ask](next.partner_ask.md) (`step_id`, `party_id`)                                                          | [next_step](next.next_step.md) (`id`, `party_id`)                                                              |
| [partner_ask](next.partner_ask.md) (`party_id`)                                                                     | [party](next.party.md) (`id`)                                                                                  |
| [partner_ask](next.partner_ask.md) (`party_id`, `target_kind`)                                                      | [party_role](next.party_role.md) (`party_id`, `role`)                                                          |
| [partner_ask](next.partner_ask.md) (`proposal_id`)                                                                  | [proposal](next.proposal.md) (`id`)                                                                            |
| [partner_push_event](next.partner_push_event.md) (`user_id`)                                                        | [app_user](next.app_user.md) (`id`)                                                                            |
| [partner_push_event](next.partner_push_event.md) (`update_id`, `user_id`)                                           | [home_update](next.home_update.md) (`id`, `user_id`)                                                           |
| [updates_filing_check](next.updates_filing_check.md) (`user_id`)                                                    | [app_user](next.app_user.md) (`id`)                                                                            |
| [updates_filing_check](next.updates_filing_check.md) (`change_id`)                                                  | [change](next.change.md) (`id`)                                                                                |
| [weekly_review](next.weekly_review.md) (`changed_by_user_id`)                                                       | [app_user](next.app_user.md) (`id`)                                                                            |
| [weekly_review](next.weekly_review.md) (`changed_by_user_id`, `reviewer_is_partner`)                                | [app_user](next.app_user.md) (`id`, `is_account_partner`)                                                      |
| [weekly_review](next.weekly_review.md) (`changed_for_user_id`)                                                      | [app_user](next.app_user.md) (`id`)                                                                            |
| [weekly_review](next.weekly_review.md) (`deal_id`)                                                                  | [deal](next.deal.md) (`id`)                                                                                    |
| [weekly_review](next.weekly_review.md) (`changed_by_job`)                                                           | [job](next.job.md) (`slug`)                                                                                    |
| [weekly_review](next.weekly_review.md) (`party_id`, `lead_role`)                                                    | [party_role](next.party_role.md) (`party_id`, `role`)                                                          |

## Connects to

Numbers count foreign keys between the two areas.

[Activity](viewpoint-activity.md) (12) · [Changes and preferences](viewpoint-changes-preferences.md) (3) · [Deals](viewpoint-deals.md) (5) · [Doc](viewpoint-doc.md) (3) · [Email](viewpoint-email.md) (1) · [Knowledge](viewpoint-knowledge.md) (1) · [Leases](viewpoint-leases.md) (1) · [Offers](viewpoint-offers.md) (2) · [People](viewpoint-people.md) (2) · [Property](viewpoint-property.md) (1) · [Relationships](viewpoint-relationships.md) (4) · [Users and jobs](viewpoint-users-jobs.md) (35) · [Vendors and territories](viewpoint-vendors-territories.md) (1)

## Tables

- [Attention interrupt delivery](next.attention_interrupt_delivery.md)
- [Attention release assignment](next.attention_release_assignment.md)
- [Attention sweep delivery](next.attention_sweep_delivery.md)
- [Calendar agenda](next.calendar_agenda.md)
- [Calendar occurrence](next.calendar_occurrence.md)
- [Calendar review dismissal](next.calendar_review_dismissal.md)
- [Contract date warning](next.contract_date_warning.md)
- [Deal watch cursor](next.deal_watch_cursor.md)
- [Deal watch delivery](next.deal_watch_delivery.md)
- [Deal watch subscription](next.deal_watch_subscription.md)
- [Home mark](next.home_mark.md)
- [Home update](next.home_update.md)
- [Home vendor focus](next.home_vendor_focus.md)
- [Morning digest delivery](next.morning_digest_delivery.md)
- [Partner ask](next.partner_ask.md)
- [Partner push event](next.partner_push_event.md)
- [Updates filing check](next.updates_filing_check.md)
- [Weekly review](next.weekly_review.md)
