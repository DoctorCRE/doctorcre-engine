# Imported deals

Each line shows a connection. The foreign keys below name the exact columns.

### Imported automatic phase move

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Imported automatic phase move"]
  n0["Deals (area)"]
  center --- n0
```

### Imported deal board

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Imported deal board"]
  n0["Deals (area)"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Imported deal history

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Imported deal history"]
  n0["Deals (area)"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Imported deal invoiced

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Imported deal invoiced"]
  n0["Deals (area)"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Imported deal owner

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Imported deal owner"]
  n0["Deals (area)"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Imported deal party

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Imported deal party"]
  n0["Deals (area)"]
  center --- n0
  n1["People (area)"]
  center --- n1
  n2["Relationships (area)"]
  center --- n2
  n3["Users and jobs (area)"]
  center --- n3
```

## Foreign keys

| From table and columns                                   | To table and columns                         |
| -------------------------------------------------------- | -------------------------------------------- |
| imported_automatic_phase_move (`deal_id`, `happened_at`) | deal_phase_change (`deal_id`, `happened_at`) |
| imported_automatic_phase_move (`prior_phase`)            | phase (`slug`)                               |
| imported_deal_board (`changed_by_user_id`)               | app_user (`id`)                              |
| imported_deal_board (`changed_for_user_id`)              | app_user (`id`)                              |
| imported_deal_board (`deal_id`)                          | deal (`id`)                                  |
| imported_deal_board (`deal_id`, `phase_at`)              | deal_phase_change (`deal_id`, `happened_at`) |
| imported_deal_board (`changed_by_job`)                   | job (`slug`)                                 |
| imported_deal_board (`phase`)                            | phase (`slug`)                               |
| imported_deal_history (`changed_by_user_id`)             | app_user (`id`)                              |
| imported_deal_history (`deal_id`)                        | deal (`id`)                                  |
| imported_deal_history (`changed_by_job`)                 | job (`slug`)                                 |
| imported_deal_invoiced (`changed_by_user_id`)            | app_user (`id`)                              |
| imported_deal_invoiced (`changed_for_user_id`)           | app_user (`id`)                              |
| imported_deal_invoiced (`deal_id`)                       | deal (`id`)                                  |
| imported_deal_invoiced (`changed_by_job`)                | job (`slug`)                                 |
| imported_deal_owner (`changed_by_user_id`)               | app_user (`id`)                              |
| imported_deal_owner (`changed_for_user_id`)              | app_user (`id`)                              |
| imported_deal_owner (`user_id`)                          | app_user (`id`)                              |
| imported_deal_owner (`deal_id`)                          | deal (`id`)                                  |
| imported_deal_owner (`changed_by_job`)                   | job (`slug`)                                 |
| imported_deal_party (`changed_by_user_id`)               | app_user (`id`)                              |
| imported_deal_party (`changed_for_user_id`)              | app_user (`id`)                              |
| imported_deal_party (`deal_id`)                          | deal (`id`)                                  |
| imported_deal_party (`changed_by_job`)                   | job (`slug`)                                 |
| imported_deal_party (`party_id`)                         | party (`id`)                                 |
| imported_deal_party (`role`)                             | role (`slug`)                                |

## Connects to

Numbers count foreign keys between the two areas.

[Deals](viewpoint-deals.md) (9) · [People](viewpoint-people.md) (1) · [Relationships](viewpoint-relationships.md) (1) · [Users and jobs](viewpoint-users-jobs.md) (15)

## Tables

- imported_automatic_phase_move
- imported_deal_board
- imported_deal_history
- imported_deal_invoiced
- imported_deal_owner
- imported_deal_party
