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

| From table and columns                                                                                   | To table and columns                                                |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| [territory_radar_delivery](next.territory_radar_delivery.md) (`user_id`, `is_account_partner`)           | [app_user](next.app_user.md) (`id`, `is_account_partner`)           |
| [territory_radar_delivery](next.territory_radar_delivery.md) (`snapshot_id`)                             | [territory_radar_snapshot](next.territory_radar_snapshot.md) (`id`) |
| [territory_radar_item](next.territory_radar_item.md) (`market_id`)                                       | [market](next.market.md) (`id`)                                     |
| [territory_radar_item](next.territory_radar_item.md) (`first_run_id`)                                    | [territory_radar_run](next.territory_radar_run.md) (`id`)           |
| [territory_radar_item](next.territory_radar_item.md) (`last_run_id`)                                     | [territory_radar_run](next.territory_radar_run.md) (`id`)           |
| [territory_radar_item](next.territory_radar_item.md) (`source_id`)                                       | [territory_radar_source](next.territory_radar_source.md) (`id`)     |
| [territory_radar_partner_state](next.territory_radar_partner_state.md) (`user_id`, `is_account_partner`) | [app_user](next.app_user.md) (`id`, `is_account_partner`)           |
| [territory_radar_partner_state](next.territory_radar_partner_state.md) (`item_id`)                       | [territory_radar_item](next.territory_radar_item.md) (`id`)         |
| [territory_radar_snapshot](next.territory_radar_snapshot.md) (`latest_run_id`)                           | [territory_radar_run](next.territory_radar_run.md) (`id`)           |
| [territory_radar_source](next.territory_radar_source.md) (`last_run_id`)                                 | [territory_radar_run](next.territory_radar_run.md) (`id`)           |

## Connects to

Numbers count foreign keys between the two areas.

[Users and jobs](viewpoint-users-jobs.md) (2) · [Vendors and territories](viewpoint-vendors-territories.md) (1)

## Tables

- [Territory radar delivery](next.territory_radar_delivery.md)
- [Territory radar item](next.territory_radar_item.md)
- [Territory radar partner state](next.territory_radar_partner_state.md)
- [Territory radar run](next.territory_radar_run.md)
- [Territory radar snapshot](next.territory_radar_snapshot.md)
- [Territory radar source](next.territory_radar_source.md)
