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

| From table and columns                                                                       | To table and columns                                                                  |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| attention_interrupt_delivery (`user_id`)                                                     | app_user (`id`)                                                                       |
| attention_release_assignment (`recipient_id`, `is_account_partner`)                          | app_user (`id`, `is_account_partner`)                                                 |
| attention_sweep_delivery (`user_id`, `is_account_partner`)                                   | app_user (`id`, `is_account_partner`)                                                 |
| calendar_agenda (`changed_by_user_id`)                                                       | app_user (`id`)                                                                       |
| calendar_agenda (`changed_for_user_id`)                                                      | app_user (`id`)                                                                       |
| calendar_agenda (`user_id`)                                                                  | app_user (`id`)                                                                       |
| calendar_agenda (`changed_by_job`)                                                           | job (`slug`)                                                                          |
| calendar_occurrence (`user_id`)                                                              | app_user (`id`)                                                                       |
| calendar_review_dismissal (`changed_by_user_id`)                                             | app_user (`id`)                                                                       |
| calendar_review_dismissal (`changed_for_user_id`)                                            | app_user (`id`)                                                                       |
| calendar_review_dismissal (`user_id`)                                                        | app_user (`id`)                                                                       |
| calendar_review_dismissal (`changed_by_job`)                                                 | job (`slug`)                                                                          |
| contract_date_warning (`owner_id`)                                                           | app_user (`id`)                                                                       |
| contract_date_warning (`critical_date_id`)                                                   | critical_date (`id`)                                                                  |
| contract_date_warning (`deal_id`)                                                            | deal (`id`)                                                                           |
| deal_watch_cursor (`user_id`)                                                                | app_user (`id`)                                                                       |
| deal_watch_delivery (`user_id`)                                                              | app_user (`id`)                                                                       |
| deal_watch_delivery (`deal_id`)                                                              | deal (`id`)                                                                           |
| deal_watch_delivery (`update_id`, `user_id`)                                                 | home_update (`id`, `user_id`)                                                         |
| deal_watch_subscription (`user_id`)                                                          | app_user (`id`)                                                                       |
| deal_watch_subscription (`deal_id`)                                                          | deal (`id`)                                                                           |
| doc_skill_push_event (`user_id`, `event_key`)                                                | home_update (`user_id`, `event_key`)                                                  |
| home_mark (`changed_by_user_id`)                                                             | app_user (`id`)                                                                       |
| home_mark (`changed_for_user_id`)                                                            | app_user (`id`)                                                                       |
| home_mark (`user_id`)                                                                        | app_user (`id`)                                                                       |
| home_mark (`home_update_id`, `user_id`)                                                      | home_update (`id`, `user_id`)                                                         |
| home_mark (`changed_by_job`)                                                                 | job (`slug`)                                                                          |
| home_mark (`knowledge_revision_id`)                                                          | knowledge_revision (`home_review_id`)                                                 |
| home_mark (`call_follow_up_id`)                                                              | next_step (`home_call_follow_up_id`)                                                  |
| home_mark (`next_step_id`)                                                                   | next_step (`home_step_id`)                                                            |
| home_mark (`waiting_on_party_id`)                                                            | party (`id`)                                                                          |
| home_mark (`town_confirmation_id`)                                                           | property_market_city (`home_review_id`)                                               |
| home_mark (`proposal_id`)                                                                    | proposal (`id`)                                                                       |
| home_mark (`reply_draft_id`, `user_id`)                                                      | reply_draft (`id`, `owner_user_id`)                                                   |
| home_update (`changed_by_user_id`)                                                           | app_user (`id`)                                                                       |
| home_update (`changed_for_user_id`)                                                          | app_user (`id`)                                                                       |
| home_update (`user_id`)                                                                      | app_user (`id`)                                                                       |
| home_update (`deal_id`)                                                                      | deal (`id`)                                                                           |
| home_update (`doc_child_job_id`, `user_id`, `doc_conversation_id`, `doc_turn_id`, `lead_id`) | doc_child_job (`id`, `owner_user_id`, `conversation_id`, `parent_turn_id`, `lead_id`) |
| home_update (`doc_turn_id`, `user_id`, `doc_conversation_id`)                                | doc_turn (`id`, `owner_user_id`, `conversation_id`)                                   |
| home_update (`changed_by_job`)                                                               | job (`slug`)                                                                          |
| home_update (`lead_id`, `lead_role`)                                                         | party_role (`party_id`, `role`)                                                       |
| home_update (`vendor_id`, `vendor_role`)                                                     | party_role (`party_id`, `role`)                                                       |
| home_update (`property_id`)                                                                  | property (`id`)                                                                       |
| home_vendor_focus (`user_id`)                                                                | app_user (`id`)                                                                       |
| morning_digest_delivery (`user_id`)                                                          | app_user (`id`)                                                                       |
| morning_digest_delivery (`user_id`, `is_account_partner`)                                    | app_user (`id`, `is_account_partner`)                                                 |
| morning_digest_delivery (`user_id`, `sweep_window_at`)                                       | attention_sweep_delivery (`user_id`, `window_at`)                                     |
| partner_ask (`note_id`, `note_kind`)                                                         | activity (`id`, `kind`)                                                               |
| partner_ask (`reply_id`, `note_kind`)                                                        | activity (`id`, `kind`)                                                               |
| partner_ask (`note_id`, `deal_id`)                                                           | activity_about (`activity_id`, `deal_id`)                                             |
| partner_ask (`note_id`, `party_id`)                                                          | activity_about (`activity_id`, `party_id`)                                            |
| partner_ask (`reply_id`, `deal_id`)                                                          | activity_about (`activity_id`, `deal_id`)                                             |
| partner_ask (`reply_id`, `party_id`)                                                         | activity_about (`activity_id`, `party_id`)                                            |
| partner_ask (`author_id`, `is_account_partner`)                                              | app_user (`id`, `is_account_partner`)                                                 |
| partner_ask (`recipient_id`, `is_account_partner`)                                           | app_user (`id`, `is_account_partner`)                                                 |
| partner_ask (`assignment_change_id`)                                                         | change (`id`)                                                                         |
| partner_ask (`result_step_change_id`)                                                        | change (`id`)                                                                         |
| partner_ask (`result_step_id`, `deal_id`)                                                    | next_step (`id`, `deal_id`)                                                           |
| partner_ask (`result_step_id`, `party_id`)                                                   | next_step (`id`, `party_id`)                                                          |
| partner_ask (`step_id`, `deal_id`)                                                           | next_step (`id`, `deal_id`)                                                           |
| partner_ask (`step_id`, `party_id`)                                                          | next_step (`id`, `party_id`)                                                          |
| partner_ask (`party_id`)                                                                     | party (`id`)                                                                          |
| partner_ask (`party_id`, `target_kind`)                                                      | party_role (`party_id`, `role`)                                                       |
| partner_ask (`proposal_id`)                                                                  | proposal (`id`)                                                                       |
| partner_push_event (`user_id`)                                                               | app_user (`id`)                                                                       |
| partner_push_event (`update_id`, `user_id`)                                                  | home_update (`id`, `user_id`)                                                         |
| updates_filing_check (`user_id`)                                                             | app_user (`id`)                                                                       |
| updates_filing_check (`change_id`)                                                           | change (`id`)                                                                         |
| weekly_review (`changed_by_user_id`)                                                         | app_user (`id`)                                                                       |
| weekly_review (`changed_by_user_id`, `reviewer_is_partner`)                                  | app_user (`id`, `is_account_partner`)                                                 |
| weekly_review (`changed_for_user_id`)                                                        | app_user (`id`)                                                                       |
| weekly_review (`deal_id`)                                                                    | deal (`id`)                                                                           |
| weekly_review (`changed_by_job`)                                                             | job (`slug`)                                                                          |
| weekly_review (`party_id`, `lead_role`)                                                      | party_role (`party_id`, `role`)                                                       |

## Connects to

Numbers count foreign keys between the two areas.

[Activity](viewpoint-activity.md) (12) · [Changes and preferences](viewpoint-changes-preferences.md) (3) · [Deals](viewpoint-deals.md) (5) · [Doc](viewpoint-doc.md) (3) · [Email](viewpoint-email.md) (1) · [Knowledge](viewpoint-knowledge.md) (1) · [Leases](viewpoint-leases.md) (1) · [Offers](viewpoint-offers.md) (2) · [People](viewpoint-people.md) (2) · [Property](viewpoint-property.md) (1) · [Relationships](viewpoint-relationships.md) (4) · [Users and jobs](viewpoint-users-jobs.md) (35) · [Vendors and territories](viewpoint-vendors-territories.md) (1)

## Tables

- attention_interrupt_delivery
- attention_release_assignment
- attention_sweep_delivery
- calendar_agenda
- calendar_occurrence
- calendar_review_dismissal
- contract_date_warning
- deal_watch_cursor
- deal_watch_delivery
- deal_watch_subscription
- home_mark
- home_update
- home_vendor_focus
- morning_digest_delivery
- partner_ask
- partner_push_event
- updates_filing_check
- weekly_review
