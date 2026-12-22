# Invoices

Each line shows a connection. The foreign keys below name the exact columns.

### Deal invoice

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal invoice"]
  n0["Commissions (area)"]
  center --- n0
  n1["Deals (area)"]
  center --- n1
```

### Invoice email

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Invoice email"]
  n0["Changes and preferences (area)"]
  center --- n0
  n1["Commissions (area)"]
  center --- n1
  n2["Deals (area)"]
  center --- n2
  center --- center
  n4["Users and jobs (area)"]
  center --- n4
```

### Invoice mailbox

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Invoice mailbox"]
  n0["Users and jobs (area)"]
  center --- n0
```

### Payment receipt email

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Payment receipt email"]
  n0["Commissions (area)"]
  center --- n0
  n1["Deals (area)"]
  center --- n1
  center --- center
  n3["Users and jobs (area)"]
  center --- n3
```

### Payment receipt mailbox

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Payment receipt mailbox"]
  n0["Users and jobs (area)"]
  center --- n0
```

## Foreign keys

| From table and columns                                                  | To table and columns                                                         |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| deal_invoice (`payment_id`, `deal_id`)                                  | commission_payment (`id`, `deal_id`)                                         |
| deal_invoice (`deal_id`)                                                | deal (`id`)                                                                  |
| invoice_email (`changed_by_user_id`)                                    | app_user (`id`)                                                              |
| invoice_email (`changed_for_user_id`)                                   | app_user (`id`)                                                              |
| invoice_email (`payment_change_id`)                                     | change (`id`)                                                                |
| invoice_email (`payment_id`, `deal_id`)                                 | commission_payment (`id`, `deal_id`)                                         |
| invoice_email (`deal_id`)                                               | deal (`id`)                                                                  |
| invoice_email (`deal_id`, `applied_phase_at`)                           | deal_phase_change (`deal_id`, `happened_at`)                                 |
| invoice_email (`deal_id`, `prior_phase_at`)                             | deal_phase_change (`deal_id`, `happened_at`)                                 |
| invoice_email (`application_id`, `deal_id`, `payment_id`, `email_date`) | invoice_email (`application_root_id`, `deal_id`, `payment_id`, `email_date`) |
| invoice_email (`changed_by_job`)                                        | job (`slug`)                                                                 |
| invoice_mailbox (`changed_by_user_id`)                                  | app_user (`id`)                                                              |
| invoice_mailbox (`changed_for_user_id`)                                 | app_user (`id`)                                                              |
| invoice_mailbox (`changed_by_job`)                                      | job (`slug`)                                                                 |
| payment_receipt_email (`changed_by_user_id`)                            | app_user (`id`)                                                              |
| payment_receipt_email (`changed_for_user_id`)                           | app_user (`id`)                                                              |
| payment_receipt_email (`payment_id`, `deal_id`)                         | commission_payment (`id`, `deal_id`)                                         |
| payment_receipt_email (`deal_id`)                                       | deal (`id`)                                                                  |
| payment_receipt_email (`changed_by_job`)                                | job (`slug`)                                                                 |
| payment_receipt_email (`application_id`)                                | payment_receipt_email (`id`)                                                 |
| payment_receipt_mailbox (`changed_by_user_id`)                          | app_user (`id`)                                                              |
| payment_receipt_mailbox (`changed_for_user_id`)                         | app_user (`id`)                                                              |
| payment_receipt_mailbox (`changed_by_job`)                              | job (`slug`)                                                                 |

## Connects to

Numbers count foreign keys between the two areas.

[Changes and preferences](viewpoint-changes-preferences.md) (1) · [Commissions](viewpoint-commissions.md) (3) · [Deals](viewpoint-deals.md) (5) · [Users and jobs](viewpoint-users-jobs.md) (12)

## Tables

- deal_invoice
- invoice_email
- invoice_mailbox
- payment_receipt_email
- payment_receipt_mailbox
