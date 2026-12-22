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

| From table and columns                          | To table and columns                 |
| ----------------------------------------------- | ------------------------------------ |
| brokerage_split_tier (`changed_by_user_id`)     | app_user (`id`)                      |
| brokerage_split_tier (`changed_for_user_id`)    | app_user (`id`)                      |
| brokerage_split_tier (`user_id`)                | app_user (`id`)                      |
| brokerage_split_tier (`changed_by_job`)         | job (`slug`)                         |
| brokerage_split_tier (`brokerage_party_id`)     | party (`id`)                         |
| commission (`changed_by_user_id`)               | app_user (`id`)                      |
| commission (`changed_for_user_id`)              | app_user (`id`)                      |
| commission (`deal_id`)                          | deal (`id`)                          |
| commission (`changed_by_job`)                   | job (`slug`)                         |
| commission_payment (`changed_by_user_id`)       | app_user (`id`)                      |
| commission_payment (`changed_for_user_id`)      | app_user (`id`)                      |
| commission_payment (`deal_id`)                  | commission (`deal_id`)               |
| commission_payment (`changed_by_job`)           | job (`slug`)                         |
| commission_share (`changed_by_user_id`)         | app_user (`id`)                      |
| commission_share (`changed_for_user_id`)        | app_user (`id`)                      |
| commission_share (`deal_id`)                    | commission (`deal_id`)               |
| commission_share (`changed_by_job`)             | job (`slug`)                         |
| commission_share (`party_id`)                   | party (`id`)                         |
| commission_tier (`changed_by_user_id`)          | app_user (`id`)                      |
| commission_tier (`changed_for_user_id`)         | app_user (`id`)                      |
| commission_tier (`partner_user_id`)             | app_user (`id`)                      |
| commission_tier (`user_id`)                     | app_user (`id`)                      |
| commission_tier (`changed_by_job`)              | job (`slug`)                         |
| deal_invoice (`payment_id`, `deal_id`)          | commission_payment (`id`, `deal_id`) |
| invoice_email (`payment_id`, `deal_id`)         | commission_payment (`id`, `deal_id`) |
| payment_receipt_email (`payment_id`, `deal_id`) | commission_payment (`id`, `deal_id`) |

## Connects to

Numbers count foreign keys between the two areas.

[Deals](viewpoint-deals.md) (1) · [Invoices](viewpoint-invoices.md) (3) · [People](viewpoint-people.md) (2) · [Users and jobs](viewpoint-users-jobs.md) (18)

## Tables

- brokerage_split_tier
- commission
- commission_payment
- commission_share
- commission_tier
