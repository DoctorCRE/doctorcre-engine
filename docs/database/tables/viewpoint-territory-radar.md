# Territory Radar

Each line shows a connection. The foreign keys below name the exact columns.

### Territory radar delivery

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Territory radar delivery"]
  n0["Territory radar snapshot"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Territory radar item

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Territory radar item"]
  n0["Territory radar partner state"]
  center --- n0
  n1["Territory radar run"]
  center --- n1
  n2["Territory radar source"]
  center --- n2
  n3["Vendors and territories (area)"]
  center --- n3
```

### Territory radar partner state

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Territory radar partner state"]
  n0["Territory radar item"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Territory radar run

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Territory radar run"]
  n0["Territory radar item"]
  center --- n0
  n1["Territory radar snapshot"]
  center --- n1
  n2["Territory radar source"]
  center --- n2
```

### Territory radar snapshot

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Territory radar snapshot"]
  n0["Territory radar delivery"]
  center --- n0
  n1["Territory radar run"]
  center --- n1
```

### Territory radar source

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Territory radar source"]
  n0["Territory radar item"]
  center --- n0
  n1["Territory radar run"]
  center --- n1
```

## Foreign keys

| From table and columns                                          | To table and columns                  |
| --------------------------------------------------------------- | ------------------------------------- |
| territory_radar_delivery (`user_id`, `is_account_partner`)      | app_user (`id`, `is_account_partner`) |
| territory_radar_delivery (`snapshot_id`)                        | territory_radar_snapshot (`id`)       |
| territory_radar_item (`market_id`)                              | market (`id`)                         |
| territory_radar_item (`first_run_id`)                           | territory_radar_run (`id`)            |
| territory_radar_item (`last_run_id`)                            | territory_radar_run (`id`)            |
| territory_radar_item (`source_id`)                              | territory_radar_source (`id`)         |
| territory_radar_partner_state (`user_id`, `is_account_partner`) | app_user (`id`, `is_account_partner`) |
| territory_radar_partner_state (`item_id`)                       | territory_radar_item (`id`)           |
| territory_radar_snapshot (`latest_run_id`)                      | territory_radar_run (`id`)            |
| territory_radar_source (`last_run_id`)                          | territory_radar_run (`id`)            |

## Connects to

Numbers count foreign keys between the two areas.

[Users and jobs](viewpoint-users-jobs.md) (2) · [Vendors and territories](viewpoint-vendors-territories.md) (1)

## Tables

- territory_radar_delivery
- territory_radar_item
- territory_radar_partner_state
- territory_radar_run
- territory_radar_snapshot
- territory_radar_source
