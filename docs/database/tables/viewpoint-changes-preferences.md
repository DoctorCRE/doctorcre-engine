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

| From table and columns                                                                                         | To table and columns                                                       |
| -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| [change](next.change.md) (`changed_by_user_id`)                                                                | [app_user](next.app_user.md) (`id`)                                        |
| [change](next.change.md) (`changed_for_user_id`)                                                               | [app_user](next.app_user.md) (`id`)                                        |
| [change](next.change.md) (`changed_by_job`)                                                                    | [job](next.job.md) (`slug`)                                                |
| [change](next.change.md) (`merge_of`)                                                                          | [merged_party](next.merged_party.md) (`id`)                                |
| [contract_date_warning_preference](next.contract_date_warning_preference.md) (`user_id`)                       | [app_user](next.app_user.md) (`id`)                                        |
| [contract_date_warning_preference](next.contract_date_warning_preference.md) (`user_id`, `is_account_partner`) | [app_user](next.app_user.md) (`id`, `is_account_partner`)                  |
| [deal_field_restore](next.deal_field_restore.md) (`deal_change_id`)                                            | [change](next.change.md) (`id`)                                            |
| [doc_deal_decision](next.doc_deal_decision.md) (`note_change_id`)                                              | [change](next.change.md) (`id`)                                            |
| [doc_email_draft](next.doc_email_draft.md) (`approval_id`)                                                     | [save_receipt](next.save_receipt.md) (`idempotency_key`)                   |
| [doc_email_draft](next.doc_email_draft.md) (`plan_line_key`)                                                   | [save_receipt](next.save_receipt.md) (`idempotency_key`)                   |
| [doc_handled_mail](next.doc_handled_mail.md) (`change_id`)                                                     | [change](next.change.md) (`id`)                                            |
| [doc_turn](next.doc_turn.md) (`confirmation_key`)                                                              | [save_receipt](next.save_receipt.md) (`idempotency_key`)                   |
| [imported_change](next.imported_change.md) (`changed_by_user_id`)                                              | [app_user](next.app_user.md) (`id`)                                        |
| [imported_change](next.imported_change.md) (`changed_for_user_id`)                                             | [app_user](next.app_user.md) (`id`)                                        |
| [imported_change](next.imported_change.md) (`changed_by_job`)                                                  | [job](next.job.md) (`slug`)                                                |
| [invoice_email](next.invoice_email.md) (`payment_change_id`)                                                   | [change](next.change.md) (`id`)                                            |
| [morning_digest_preference](next.morning_digest_preference.md) (`user_id`)                                     | [app_user](next.app_user.md) (`id`)                                        |
| [morning_digest_preference](next.morning_digest_preference.md) (`user_id`, `is_account_partner`)               | [app_user](next.app_user.md) (`id`, `is_account_partner`)                  |
| [partner_ask](next.partner_ask.md) (`assignment_change_id`)                                                    | [change](next.change.md) (`id`)                                            |
| [partner_ask](next.partner_ask.md) (`result_step_change_id`)                                                   | [change](next.change.md) (`id`)                                            |
| [record_seen](next.record_seen.md) (`user_id`, `is_account_partner`)                                           | [app_user](next.app_user.md) (`id`, `is_account_partner`)                  |
| [record_seen_change](next.record_seen_change.md) (`user_id`, `record_kind`, `record_id`)                       | [record_seen](next.record_seen.md) (`user_id`, `record_kind`, `record_id`) |
| [record_visit_snapshot](next.record_visit_snapshot.md) (`user_id`, `is_account_partner`)                       | [app_user](next.app_user.md) (`id`, `is_account_partner`)                  |
| [save_receipt](next.save_receipt.md) (`knowledge_user_id`)                                                     | [app_user](next.app_user.md) (`id`)                                        |
| [save_receipt](next.save_receipt.md) (`knowledge_item_id`)                                                     | [knowledge_item](next.knowledge_item.md) (`id`)                            |
| [updates_filing_check](next.updates_filing_check.md) (`change_id`)                                             | [change](next.change.md) (`id`)                                            |
| [user_preference](next.user_preference.md) (`changed_by_user_id`)                                              | [app_user](next.app_user.md) (`id`)                                        |
| [user_preference](next.user_preference.md) (`changed_for_user_id`)                                             | [app_user](next.app_user.md) (`id`)                                        |
| [user_preference](next.user_preference.md) (`user_id`)                                                         | [app_user](next.app_user.md) (`id`)                                        |
| [user_preference](next.user_preference.md) (`changed_by_job`)                                                  | [job](next.job.md) (`slug`)                                                |

## Connects to

Numbers count foreign keys between the two areas.

[Deals](viewpoint-deals.md) (1) · [Doc](viewpoint-doc.md) (5) · [Home and calendar](viewpoint-home-calendar.md) (3) · [Invoices](viewpoint-invoices.md) (1) · [Knowledge](viewpoint-knowledge.md) (1) · [People](viewpoint-people.md) (1) · [Users and jobs](viewpoint-users-jobs.md) (17)

## Tables

- [Change](next.change.md)
- [Contract date warning preference](next.contract_date_warning_preference.md)
- [Imported change](next.imported_change.md)
- [Morning digest preference](next.morning_digest_preference.md)
- [Record seen](next.record_seen.md)
- [Record seen change](next.record_seen_change.md)
- [Record visit snapshot](next.record_visit_snapshot.md)
- [Save receipt](next.save_receipt.md)
- [User preference](next.user_preference.md)
