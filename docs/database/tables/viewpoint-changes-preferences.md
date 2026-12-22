# Changes and preferences

Each line shows a connection. The foreign keys below name the exact columns.

### Change

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Change"]
  n0["Deals (area)"]
  center --- n0
  n1["Doc (area)"]
  center --- n1
  n2["Home and calendar (area)"]
  center --- n2
  n3["Invoices (area)"]
  center --- n3
  n4["People (area)"]
  center --- n4
  n5["Users and jobs (area)"]
  center --- n5
```

### Contract date warning preference

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Contract date warning preference"]
  n0["Users and jobs (area)"]
  center --- n0
```

### Imported change

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Imported change"]
  n0["Users and jobs (area)"]
  center --- n0
```

### Morning digest preference

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Morning digest preference"]
  n0["Users and jobs (area)"]
  center --- n0
```

### Record seen

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Record seen"]
  n0["Record seen change"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Record seen change

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Record seen change"]
  n0["Record seen"]
  center --- n0
```

### Record visit snapshot

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Record visit snapshot"]
  n0["Users and jobs (area)"]
  center --- n0
```

### Save receipt

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Save receipt"]
  n0["Doc (area)"]
  center --- n0
  n1["Knowledge (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### User preference

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["User preference"]
  n0["Users and jobs (area)"]
  center --- n0
```

## Foreign keys

| From table and columns                                             | To table and columns                                |
| ------------------------------------------------------------------ | --------------------------------------------------- |
| change (`changed_by_user_id`)                                      | app_user (`id`)                                     |
| change (`changed_for_user_id`)                                     | app_user (`id`)                                     |
| change (`changed_by_job`)                                          | job (`slug`)                                        |
| change (`merge_of`)                                                | merged_party (`id`)                                 |
| contract_date_warning_preference (`user_id`)                       | app_user (`id`)                                     |
| contract_date_warning_preference (`user_id`, `is_account_partner`) | app_user (`id`, `is_account_partner`)               |
| deal_field_restore (`deal_change_id`)                              | change (`id`)                                       |
| doc_deal_decision (`note_change_id`)                               | change (`id`)                                       |
| doc_email_draft (`approval_id`)                                    | save_receipt (`idempotency_key`)                    |
| doc_email_draft (`plan_line_key`)                                  | save_receipt (`idempotency_key`)                    |
| doc_handled_mail (`change_id`)                                     | change (`id`)                                       |
| doc_turn (`confirmation_key`)                                      | save_receipt (`idempotency_key`)                    |
| imported_change (`changed_by_user_id`)                             | app_user (`id`)                                     |
| imported_change (`changed_for_user_id`)                            | app_user (`id`)                                     |
| imported_change (`changed_by_job`)                                 | job (`slug`)                                        |
| invoice_email (`payment_change_id`)                                | change (`id`)                                       |
| morning_digest_preference (`user_id`)                              | app_user (`id`)                                     |
| morning_digest_preference (`user_id`, `is_account_partner`)        | app_user (`id`, `is_account_partner`)               |
| partner_ask (`assignment_change_id`)                               | change (`id`)                                       |
| partner_ask (`result_step_change_id`)                              | change (`id`)                                       |
| record_seen (`user_id`, `is_account_partner`)                      | app_user (`id`, `is_account_partner`)               |
| record_seen_change (`user_id`, `record_kind`, `record_id`)         | record_seen (`user_id`, `record_kind`, `record_id`) |
| record_visit_snapshot (`user_id`, `is_account_partner`)            | app_user (`id`, `is_account_partner`)               |
| save_receipt (`knowledge_user_id`)                                 | app_user (`id`)                                     |
| save_receipt (`knowledge_item_id`)                                 | knowledge_item (`id`)                               |
| updates_filing_check (`change_id`)                                 | change (`id`)                                       |
| user_preference (`changed_by_user_id`)                             | app_user (`id`)                                     |
| user_preference (`changed_for_user_id`)                            | app_user (`id`)                                     |
| user_preference (`user_id`)                                        | app_user (`id`)                                     |
| user_preference (`changed_by_job`)                                 | job (`slug`)                                        |

## Connects to

Numbers count foreign keys between the two areas.

[Deals](viewpoint-deals.md) (1) · [Doc](viewpoint-doc.md) (5) · [Home and calendar](viewpoint-home-calendar.md) (3) · [Invoices](viewpoint-invoices.md) (1) · [Knowledge](viewpoint-knowledge.md) (1) · [People](viewpoint-people.md) (1) · [Users and jobs](viewpoint-users-jobs.md) (17)

## Tables

- change
- contract_date_warning_preference
- imported_change
- morning_digest_preference
- record_seen
- record_seen_change
- record_visit_snapshot
- save_receipt
- user_preference
