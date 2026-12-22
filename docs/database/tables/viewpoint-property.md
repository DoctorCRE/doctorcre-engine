# Property

Each line shows a connection. The foreign keys below name the exact columns.

### Building ownership

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Building ownership"]
  n0["People (area)"]
  center --- n0
  n1["Property"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Deal property

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal property"]
  n0["Client portal (area)"]
  center --- n0
  n1["Deals (area)"]
  center --- n1
  n2["Leases (area)"]
  center --- n2
  n3["Offers (area)"]
  center --- n3
  n4["Property"]
  center --- n4
  n5["Users and jobs (area)"]
  center --- n5
```

### Measurement

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Measurement"]
  n0["Marketing posts (area)"]
  center --- n0
  n1["Marketing review (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Property

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Property"]
  n0["Activity (area)"]
  center --- n0
  n1["Building ownership"]
  center --- n1
  n2["Client websites (area)"]
  center --- n2
  n3["Deal property"]
  center --- n3
  n4["Deals (area)"]
  center --- n4
  n5["Home and calendar (area)"]
  center --- n5
  n6["Leases (area)"]
  center --- n6
  n7["Offers (area)"]
  center --- n7
```

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Property"]
  n0["Suite"]
  center --- n0
  n1["Tours (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
  n3["Vendors and territories (area)"]
  center --- n3
```

### Space need

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Space need"]
  n0["Deals (area)"]
  center --- n0
  n1["Relationships (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
  n3["Vendors and territories (area)"]
  center --- n3
```

### Suite

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Suite"]
  n0["Leases (area)"]
  center --- n0
  n1["Property"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

## Foreign keys

| From table and columns                              | To table and columns                     |
| --------------------------------------------------- | ---------------------------------------- |
| activity_about (`property_id`)                      | property (`id`)                          |
| building_ownership (`changed_by_user_id`)           | app_user (`id`)                          |
| building_ownership (`changed_for_user_id`)          | app_user (`id`)                          |
| building_ownership (`changed_by_job`)               | job (`slug`)                             |
| building_ownership (`party_id`)                     | party (`id`)                             |
| building_ownership (`property_id`)                  | property (`id`)                          |
| deal_client_website_property (`property_id`)        | property (`id`)                          |
| deal_property (`changed_by_user_id`)                | app_user (`id`)                          |
| deal_property (`changed_for_user_id`)               | app_user (`id`)                          |
| deal_property (`deal_id`)                           | deal (`id`)                              |
| deal_property (`changed_by_job`)                    | job (`slug`)                             |
| deal_property (`property_id`)                       | property (`id`)                          |
| deal_town_history (`property_id`)                   | property (`id`)                          |
| home_update (`property_id`)                         | property (`id`)                          |
| lease (`deal_id`, `property_id`)                    | deal_property (`deal_id`, `property_id`) |
| lease (`property_id`)                               | property (`id`)                          |
| lease_suite (`suite_id`, `property_id`)             | suite (`id`, `property_id`)              |
| measurement (`changed_by_user_id`)                  | app_user (`id`)                          |
| measurement (`changed_for_user_id`)                 | app_user (`id`)                          |
| measurement (`changed_by_job`)                      | job (`slug`)                             |
| measurement (`platform`, `metric`)                  | platform_metric (`platform`, `metric`)   |
| measurement (`post_id`, `platform`)                 | post (`id`, `platform`)                  |
| next_step (`property_id`)                           | property (`id`)                          |
| offer (`deal_id`, `property_id`)                    | deal_property (`deal_id`, `property_id`) |
| portal_property_reaction (`deal_id`, `property_id`) | deal_property (`deal_id`, `property_id`) |
| property (`changed_by_user_id`)                     | app_user (`id`)                          |
| property (`changed_for_user_id`)                    | app_user (`id`)                          |
| property (`changed_by_job`)                         | job (`slug`)                             |
| property_market_city (`property_id`)                | property (`id`)                          |
| proposal (`property_id`)                            | property (`id`)                          |
| space_need (`changed_by_user_id`)                   | app_user (`id`)                          |
| space_need (`changed_for_user_id`)                  | app_user (`id`)                          |
| space_need (`deal_id`)                              | deal (`id`)                              |
| space_need (`changed_by_job`)                       | job (`slug`)                             |
| space_need (`market_id`)                            | market (`id`)                            |
| space_need (`vendor_id`, `vendor_role`)             | party_role (`party_id`, `role`)          |
| suite (`changed_by_user_id`)                        | app_user (`id`)                          |
| suite (`changed_for_user_id`)                       | app_user (`id`)                          |
| suite (`changed_by_job`)                            | job (`slug`)                             |
| suite (`property_id`)                               | property (`id`)                          |
| tour_stop (`property_id`)                           | property (`id`)                          |

## Connects to

Numbers count foreign keys between the two areas.

[Activity](viewpoint-activity.md) (2) · [Client portal](viewpoint-client-portal.md) (1) · [Client websites](viewpoint-website.md) (1) · [Deals](viewpoint-deals.md) (3) · [Home and calendar](viewpoint-home-calendar.md) (1) · [Leases](viewpoint-leases.md) (3) · [Marketing posts](viewpoint-marketing-posts.md) (1) · [Marketing review](viewpoint-marketing-review.md) (1) · [Offers](viewpoint-offers.md) (2) · [People](viewpoint-people.md) (1) · [Relationships](viewpoint-relationships.md) (1) · [Tours](viewpoint-tours.md) (1) · [Users and jobs](viewpoint-users-jobs.md) (18) · [Vendors and territories](viewpoint-vendors-territories.md) (2)

## Tables

- building_ownership
- deal_property
- measurement
- property
- space_need
- suite
