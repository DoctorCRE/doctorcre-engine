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

| From table and columns                                                                           | To table and columns                                                                                  |
| ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| [deal_invoice](next.deal_invoice.md) (`payment_id`, `deal_id`)                                   | [commission_payment](next.commission_payment.md) (`id`, `deal_id`)                                    |
| [deal_invoice](next.deal_invoice.md) (`deal_id`)                                                 | [deal](next.deal.md) (`id`)                                                                           |
| [invoice_email](next.invoice_email.md) (`changed_by_user_id`)                                    | [app_user](next.app_user.md) (`id`)                                                                   |
| [invoice_email](next.invoice_email.md) (`changed_for_user_id`)                                   | [app_user](next.app_user.md) (`id`)                                                                   |
| [invoice_email](next.invoice_email.md) (`payment_change_id`)                                     | [change](next.change.md) (`id`)                                                                       |
| [invoice_email](next.invoice_email.md) (`payment_id`, `deal_id`)                                 | [commission_payment](next.commission_payment.md) (`id`, `deal_id`)                                    |
| [invoice_email](next.invoice_email.md) (`deal_id`)                                               | [deal](next.deal.md) (`id`)                                                                           |
| [invoice_email](next.invoice_email.md) (`deal_id`, `applied_phase_at`)                           | [deal_phase_change](next.deal_phase_change.md) (`deal_id`, `happened_at`)                             |
| [invoice_email](next.invoice_email.md) (`deal_id`, `prior_phase_at`)                             | [deal_phase_change](next.deal_phase_change.md) (`deal_id`, `happened_at`)                             |
| [invoice_email](next.invoice_email.md) (`application_id`, `deal_id`, `payment_id`, `email_date`) | [invoice_email](next.invoice_email.md) (`application_root_id`, `deal_id`, `payment_id`, `email_date`) |
| [invoice_email](next.invoice_email.md) (`changed_by_job`)                                        | [job](next.job.md) (`slug`)                                                                           |
| [invoice_mailbox](next.invoice_mailbox.md) (`changed_by_user_id`)                                | [app_user](next.app_user.md) (`id`)                                                                   |
| [invoice_mailbox](next.invoice_mailbox.md) (`changed_for_user_id`)                               | [app_user](next.app_user.md) (`id`)                                                                   |
| [invoice_mailbox](next.invoice_mailbox.md) (`changed_by_job`)                                    | [job](next.job.md) (`slug`)                                                                           |
| [payment_receipt_email](next.payment_receipt_email.md) (`changed_by_user_id`)                    | [app_user](next.app_user.md) (`id`)                                                                   |
| [payment_receipt_email](next.payment_receipt_email.md) (`changed_for_user_id`)                   | [app_user](next.app_user.md) (`id`)                                                                   |
| [payment_receipt_email](next.payment_receipt_email.md) (`payment_id`, `deal_id`)                 | [commission_payment](next.commission_payment.md) (`id`, `deal_id`)                                    |
| [payment_receipt_email](next.payment_receipt_email.md) (`deal_id`)                               | [deal](next.deal.md) (`id`)                                                                           |
| [payment_receipt_email](next.payment_receipt_email.md) (`changed_by_job`)                        | [job](next.job.md) (`slug`)                                                                           |
| [payment_receipt_email](next.payment_receipt_email.md) (`application_id`)                        | [payment_receipt_email](next.payment_receipt_email.md) (`id`)                                         |
| [payment_receipt_mailbox](next.payment_receipt_mailbox.md) (`changed_by_user_id`)                | [app_user](next.app_user.md) (`id`)                                                                   |
| [payment_receipt_mailbox](next.payment_receipt_mailbox.md) (`changed_for_user_id`)               | [app_user](next.app_user.md) (`id`)                                                                   |
| [payment_receipt_mailbox](next.payment_receipt_mailbox.md) (`changed_by_job`)                    | [job](next.job.md) (`slug`)                                                                           |

## Connects to

Numbers count foreign keys between the two areas.

[Changes and preferences](viewpoint-changes-preferences.md) (1) · [Commissions](viewpoint-commissions.md) (3) · [Deals](viewpoint-deals.md) (5) · [Users and jobs](viewpoint-users-jobs.md) (12)

## Tables

- [Deal invoice](next.deal_invoice.md)
- [Invoice email](next.invoice_email.md)
- [Invoice mailbox](next.invoice_mailbox.md)
- [Payment receipt email](next.payment_receipt_email.md)
- [Payment receipt mailbox](next.payment_receipt_mailbox.md)
