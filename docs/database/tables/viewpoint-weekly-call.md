# Weekly call

Each line shows a connection. The foreign keys below name the exact columns.

### Weekly call

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Weekly call"]
  n0["Users and jobs (area)"]
  center --- n0
  n1["Weekly call deal"]
  center --- n1
  n2["Weekly call input"]
  center --- n2
```

### Weekly call deal

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Weekly call deal"]
  n0["Deals (area)"]
  center --- n0
  n1["Weekly call"]
  center --- n1
  n2["Weekly call deal owner"]
  center --- n2
  n3["Weekly call excerpt"]
  center --- n3
```

### Weekly call deal owner

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Weekly call deal owner"]
  n0["Users and jobs (area)"]
  center --- n0
  n1["Weekly call deal"]
  center --- n1
  n2["Weekly update"]
  center --- n2
```

### Weekly call input

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Weekly call input"]
  n0["Doc (area)"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
  n2["Weekly call"]
  center --- n2
  n3["Weekly call excerpt"]
  center --- n3
  n4["Weekly call part"]
  center --- n4
```

### Weekly call part

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Weekly call part"]
  n0["Weekly call input"]
  center --- n0
```

### Weekly call excerpt

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Weekly call excerpt"]
  n0["Activity (area)"]
  center --- n0
  n1["Deals (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
  n3["Weekly call deal"]
  center --- n3
  n4["Weekly call input"]
  center --- n4
```

### Weekly update

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Weekly update"]
  n0["Doc (area)"]
  center --- n0
  n1["Weekly call deal owner"]
  center --- n1
```

## Foreign keys

| From table and columns                                           | To table and columns                                           |
| ---------------------------------------------------------------- | -------------------------------------------------------------- |
| weekly_call (`opened_by_user_id`, `opened_by_partner`)           | app_user (`id`, `is_account_partner`)                          |
| weekly_call_deal (`deal_id`)                                     | deal (`id`)                                                    |
| weekly_call_deal (`call_id`)                                     | weekly_call (`id`)                                             |
| weekly_call_deal_owner (`owner_user_id`, `owner_is_partner`)     | app_user (`id`, `is_account_partner`)                          |
| weekly_call_deal_owner (`call_id`, `deal_id`)                    | weekly_call_deal (`call_id`, `deal_id`)                        |
| weekly_call_excerpt (`note_activity_id`, `note_kind`)            | activity (`id`, `kind`)                                        |
| weekly_call_excerpt (`decided_by_user_id`, `decided_by_partner`) | app_user (`id`, `is_account_partner`)                          |
| weekly_call_excerpt (`proposed_deal_id`)                         | deal (`id`)                                                    |
| weekly_call_excerpt (`call_id`, `deal_id`)                       | weekly_call_deal (`call_id`, `deal_id`)                        |
| weekly_call_excerpt (`input_id`, `call_id`)                      | weekly_call_input (`id`, `call_id`)                            |
| weekly_call_input (`consented_by_user_id`, `consenting_partner`) | app_user (`id`, `is_account_partner`)                          |
| weekly_call_input (`extraction_work_id`)                         | doc_work (`id`)                                                |
| weekly_call_input (`call_id`)                                    | weekly_call (`id`)                                             |
| weekly_call_part (`input_id`)                                    | weekly_call_input (`id`)                                       |
| weekly_update (`event_id`)                                       | doc_event (`id`)                                               |
| weekly_update (`turn_id`, `owner_user_id`)                       | doc_turn (`id`, `owner_user_id`)                               |
| weekly_update (`call_id`, `deal_id`, `owner_user_id`)            | weekly_call_deal_owner (`call_id`, `deal_id`, `owner_user_id`) |

## Connects to

Numbers count foreign keys between the two areas.

[Activity](viewpoint-activity.md) (1) · [Deals](viewpoint-deals.md) (2) · [Doc](viewpoint-doc.md) (3) · [Users and jobs](viewpoint-users-jobs.md) (4)

## Tables

- weekly_call
- weekly_call_deal
- weekly_call_deal_owner
- weekly_call_input
- weekly_call_part
- weekly_call_excerpt
- weekly_update
