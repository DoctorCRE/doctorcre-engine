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

| From table and columns                                                                          | To table and columns                                                                             |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| [weekly_call](next.weekly_call.md) (`opened_by_user_id`, `opened_by_partner`)                   | [app_user](next.app_user.md) (`id`, `is_account_partner`)                                        |
| [weekly_call_deal](next.weekly_call_deal.md) (`deal_id`)                                        | [deal](next.deal.md) (`id`)                                                                      |
| [weekly_call_deal](next.weekly_call_deal.md) (`call_id`)                                        | [weekly_call](next.weekly_call.md) (`id`)                                                        |
| [weekly_call_deal_owner](next.weekly_call_deal_owner.md) (`owner_user_id`, `owner_is_partner`)  | [app_user](next.app_user.md) (`id`, `is_account_partner`)                                        |
| [weekly_call_deal_owner](next.weekly_call_deal_owner.md) (`call_id`, `deal_id`)                 | [weekly_call_deal](next.weekly_call_deal.md) (`call_id`, `deal_id`)                              |
| [weekly_call_excerpt](next.weekly_call_excerpt.md) (`note_activity_id`, `note_kind`)            | [activity](next.activity.md) (`id`, `kind`)                                                      |
| [weekly_call_excerpt](next.weekly_call_excerpt.md) (`decided_by_user_id`, `decided_by_partner`) | [app_user](next.app_user.md) (`id`, `is_account_partner`)                                        |
| [weekly_call_excerpt](next.weekly_call_excerpt.md) (`proposed_deal_id`)                         | [deal](next.deal.md) (`id`)                                                                      |
| [weekly_call_excerpt](next.weekly_call_excerpt.md) (`call_id`, `deal_id`)                       | [weekly_call_deal](next.weekly_call_deal.md) (`call_id`, `deal_id`)                              |
| [weekly_call_excerpt](next.weekly_call_excerpt.md) (`input_id`, `call_id`)                      | [weekly_call_input](next.weekly_call_input.md) (`id`, `call_id`)                                 |
| [weekly_call_input](next.weekly_call_input.md) (`consented_by_user_id`, `consenting_partner`)   | [app_user](next.app_user.md) (`id`, `is_account_partner`)                                        |
| [weekly_call_input](next.weekly_call_input.md) (`extraction_work_id`)                           | [doc_work](next.doc_work.md) (`id`)                                                              |
| [weekly_call_input](next.weekly_call_input.md) (`call_id`)                                      | [weekly_call](next.weekly_call.md) (`id`)                                                        |
| [weekly_call_part](next.weekly_call_part.md) (`input_id`)                                       | [weekly_call_input](next.weekly_call_input.md) (`id`)                                            |
| [weekly_update](next.weekly_update.md) (`event_id`)                                             | [doc_event](next.doc_event.md) (`id`)                                                            |
| [weekly_update](next.weekly_update.md) (`turn_id`, `owner_user_id`)                             | [doc_turn](next.doc_turn.md) (`id`, `owner_user_id`)                                             |
| [weekly_update](next.weekly_update.md) (`call_id`, `deal_id`, `owner_user_id`)                  | [weekly_call_deal_owner](next.weekly_call_deal_owner.md) (`call_id`, `deal_id`, `owner_user_id`) |

## Connects to

Numbers count foreign keys between the two areas.

[Activity](viewpoint-activity.md) (1) · [Deals](viewpoint-deals.md) (2) · [Doc](viewpoint-doc.md) (3) · [Users and jobs](viewpoint-users-jobs.md) (4)

## Tables

- [Weekly call](next.weekly_call.md)
- [Weekly call deal](next.weekly_call_deal.md)
- [Weekly call deal owner](next.weekly_call_deal_owner.md)
- [Weekly call input](next.weekly_call_input.md)
- [Weekly call part](next.weekly_call_part.md)
- [Weekly call excerpt](next.weekly_call_excerpt.md)
- [Weekly update](next.weekly_update.md)
