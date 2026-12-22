# Tours

Each line shows a connection. The foreign keys below name the exact columns.

### Tour plan

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Tour plan"]
  n0["Activity (area)"]
  center --- n0
  n1["Client portal (area)"]
  center --- n1
  n2["Deals (area)"]
  center --- n2
  n3["Offers (area)"]
  center --- n3
  n4["Tour stop"]
  center --- n4
  n5["Users and jobs (area)"]
  center --- n5
```

### Tour stop

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Tour stop"]
  n0["Property (area)"]
  center --- n0
  n1["Tour plan"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

## Foreign keys

| From table and columns                                         | To table and columns                      |
| -------------------------------------------------------------- | ----------------------------------------- |
| deal_mail_change (`tour_plan_id`)                              | tour_plan (`id`)                          |
| portal_tour_revision (`tour_plan_id`)                          | tour_plan (`id`)                          |
| tour_plan (`completed_activity_id`, `completed_activity_kind`) | activity (`id`, `kind`)                   |
| tour_plan (`completed_activity_id`, `deal_id`)                 | activity_about (`activity_id`, `deal_id`) |
| tour_plan (`changed_by_user_id`)                               | app_user (`id`)                           |
| tour_plan (`changed_for_user_id`)                              | app_user (`id`)                           |
| tour_plan (`deal_id`)                                          | deal (`id`)                               |
| tour_plan (`changed_by_job`)                                   | job (`slug`)                              |
| tour_stop (`changed_by_user_id`)                               | app_user (`id`)                           |
| tour_stop (`changed_for_user_id`)                              | app_user (`id`)                           |
| tour_stop (`changed_by_job`)                                   | job (`slug`)                              |
| tour_stop (`property_id`)                                      | property (`id`)                           |
| tour_stop (`tour_plan_id`)                                     | tour_plan (`id`)                          |

## Connects to

Numbers count foreign keys between the two areas.

[Activity](viewpoint-activity.md) (2) · [Client portal](viewpoint-client-portal.md) (1) · [Deals](viewpoint-deals.md) (1) · [Offers](viewpoint-offers.md) (1) · [Property](viewpoint-property.md) (1) · [Users and jobs](viewpoint-users-jobs.md) (6)

## Tables

- tour_plan
- tour_stop
