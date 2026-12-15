# Commissions

Each line shows a connection. The foreign keys below name the exact columns.

### Brokerage split tier

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Brokerage split tier"]
  n0["People (area)"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Commission

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Commission"]
  n0["Commission payment"]
  center --- n0
  n1["Commission share"]
  center --- n1
  n2["Deals (area)"]
  center --- n2
  n3["Users and jobs (area)"]
  center --- n3
```

### Commission payment

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Commission payment"]
  n0["Commission"]
  center --- n0
  n1["Invoices (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Commission share

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Commission share"]
  n0["Commission"]
  center --- n0
  n1["People (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Commission tier

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Commission tier"]
  n0["Users and jobs (area)"]
  center --- n0
```

## Foreign keys

| From table and columns                                                           | To table and columns                                               |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| [brokerage_split_tier](next.brokerage_split_tier.md) (`changed_by_user_id`)      | [app_user](next.app_user.md) (`id`)                                |
| [brokerage_split_tier](next.brokerage_split_tier.md) (`changed_for_user_id`)     | [app_user](next.app_user.md) (`id`)                                |
| [brokerage_split_tier](next.brokerage_split_tier.md) (`user_id`)                 | [app_user](next.app_user.md) (`id`)                                |
| [brokerage_split_tier](next.brokerage_split_tier.md) (`changed_by_job`)          | [job](next.job.md) (`slug`)                                        |
| [brokerage_split_tier](next.brokerage_split_tier.md) (`brokerage_party_id`)      | [party](next.party.md) (`id`)                                      |
| [commission](next.commission.md) (`changed_by_user_id`)                          | [app_user](next.app_user.md) (`id`)                                |
| [commission](next.commission.md) (`changed_for_user_id`)                         | [app_user](next.app_user.md) (`id`)                                |
| [commission](next.commission.md) (`deal_id`)                                     | [deal](next.deal.md) (`id`)                                        |
| [commission](next.commission.md) (`changed_by_job`)                              | [job](next.job.md) (`slug`)                                        |
| [commission_payment](next.commission_payment.md) (`changed_by_user_id`)          | [app_user](next.app_user.md) (`id`)                                |
| [commission_payment](next.commission_payment.md) (`changed_for_user_id`)         | [app_user](next.app_user.md) (`id`)                                |
| [commission_payment](next.commission_payment.md) (`deal_id`)                     | [commission](next.commission.md) (`deal_id`)                       |
| [commission_payment](next.commission_payment.md) (`changed_by_job`)              | [job](next.job.md) (`slug`)                                        |
| [commission_share](next.commission_share.md) (`changed_by_user_id`)              | [app_user](next.app_user.md) (`id`)                                |
| [commission_share](next.commission_share.md) (`changed_for_user_id`)             | [app_user](next.app_user.md) (`id`)                                |
| [commission_share](next.commission_share.md) (`deal_id`)                         | [commission](next.commission.md) (`deal_id`)                       |
| [commission_share](next.commission_share.md) (`changed_by_job`)                  | [job](next.job.md) (`slug`)                                        |
| [commission_share](next.commission_share.md) (`party_id`)                        | [party](next.party.md) (`id`)                                      |
| [commission_tier](next.commission_tier.md) (`changed_by_user_id`)                | [app_user](next.app_user.md) (`id`)                                |
| [commission_tier](next.commission_tier.md) (`changed_for_user_id`)               | [app_user](next.app_user.md) (`id`)                                |
| [commission_tier](next.commission_tier.md) (`partner_user_id`)                   | [app_user](next.app_user.md) (`id`)                                |
| [commission_tier](next.commission_tier.md) (`user_id`)                           | [app_user](next.app_user.md) (`id`)                                |
| [commission_tier](next.commission_tier.md) (`changed_by_job`)                    | [job](next.job.md) (`slug`)                                        |
| [deal_invoice](next.deal_invoice.md) (`payment_id`, `deal_id`)                   | [commission_payment](next.commission_payment.md) (`id`, `deal_id`) |
| [invoice_email](next.invoice_email.md) (`payment_id`, `deal_id`)                 | [commission_payment](next.commission_payment.md) (`id`, `deal_id`) |
| [payment_receipt_email](next.payment_receipt_email.md) (`payment_id`, `deal_id`) | [commission_payment](next.commission_payment.md) (`id`, `deal_id`) |

## Connects to

Numbers count foreign keys between the two areas.

[Deals](viewpoint-deals.md) (1) · [Invoices](viewpoint-invoices.md) (3) · [People](viewpoint-people.md) (2) · [Users and jobs](viewpoint-users-jobs.md) (18)

## Tables

- [Brokerage split tier](next.brokerage_split_tier.md)
- [Commission](next.commission.md)
- [Commission payment](next.commission_payment.md)
- [Commission share](next.commission_share.md)
- [Commission tier](next.commission_tier.md)
