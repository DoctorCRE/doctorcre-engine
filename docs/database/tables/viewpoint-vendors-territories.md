# Vendors and territories

Each line shows a connection. The foreign keys below name the exact columns.

### Corporate vendor

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Corporate vendor"]
  n0["Corporate vendor category"]
  center --- n0
  n1["People (area)"]
  center --- n1
  n2["Relationships (area)"]
  center --- n2
  n3["Users and jobs (area)"]
  center --- n3
```

### Corporate vendor category

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Corporate vendor category"]
  n0["Corporate vendor"]
  center --- n0
  n1["Relationships (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Market

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Market"]
  n0["Deals (area)"]
  center --- n0
  n1["Knowledge (area)"]
  center --- n1
  n2["Market city"]
  center --- n2
  n3["Market county"]
  center --- n3
  n4["Marketing review (area)"]
  center --- n4
  n5["Property (area)"]
  center --- n5
  n6["Territory piece"]
  center --- n6
  n7["Territory Radar (area)"]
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
  center["Market"]
  n0["Users and jobs (area)"]
  center --- n0
```

### Market city

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Market city"]
  n0["Deals (area)"]
  center --- n0
  n1["Knowledge (area)"]
  center --- n1
  n2["Market"]
  center --- n2
  n3["Property market city"]
  center --- n3
  n4["Users and jobs (area)"]
  center --- n4
```

### Market county

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Market county"]
  n0["Market"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Property market city

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Property market city"]
  n0["Home and calendar (area)"]
  center --- n0
  n1["Market city"]
  center --- n1
  n2["Property (area)"]
  center --- n2
  n3["Users and jobs (area)"]
  center --- n3
```

### Party territory

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Party territory"]
  n0["Party territory review"]
  center --- n0
  n1["People (area)"]
  center --- n1
  n2["Territory"]
  center --- n2
  n3["Users and jobs (area)"]
  center --- n3
```

### Party territory review

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Party territory review"]
  n0["Party territory"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Territory

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Territory"]
  n0["Party territory"]
  center --- n0
  n1["Territory piece"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Territory piece

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Territory piece"]
  n0["Market"]
  center --- n0
  n1["Territory"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Vendor loan program

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Vendor loan program"]
  n0["Knowledge (area)"]
  center --- n0
  n1["Relationships (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Vendor vertical

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Vendor vertical"]
  n0["Clients (area)"]
  center --- n0
  n1["Relationships (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

## Foreign keys

| From table and columns                                  | To table and columns                             |
| ------------------------------------------------------- | ------------------------------------------------ |
| corporate_vendor (`changed_by_user_id`)                 | app_user (`id`)                                  |
| corporate_vendor (`changed_for_user_id`)                | app_user (`id`)                                  |
| corporate_vendor (`changed_by_job`)                     | job (`slug`)                                     |
| corporate_vendor (`promoted_party_id`)                  | party (`id`)                                     |
| corporate_vendor (`promoted_party_id`, `promoted_role`) | party_role (`party_id`, `role`)                  |
| corporate_vendor_category (`changed_by_user_id`)        | app_user (`id`)                                  |
| corporate_vendor_category (`changed_for_user_id`)       | app_user (`id`)                                  |
| corporate_vendor_category (`corporate_vendor_id`)       | corporate_vendor (`id`)                          |
| corporate_vendor_category (`changed_by_job`)            | job (`slug`)                                     |
| corporate_vendor_category (`category`, `category_of`)   | role (`slug`, `category_of`)                     |
| deal (`market_id`)                                      | market (`id`)                                    |
| deal (`market_id`, `market_city`)                       | market_city (`market_id`, `city`)                |
| deal_town_history (`market_id`, `city`)                 | market_city (`market_id`, `city`)                |
| home_mark (`town_confirmation_id`)                      | property_market_city (`home_review_id`)          |
| idea_scope (`market_id`)                                | market (`id`)                                    |
| knowledge_revision (`vendor_party_id`, `loan_program`)  | vendor_loan_program (`party_id`, `loan_program`) |
| knowledge_scope (`market_id`)                           | market (`id`)                                    |
| knowledge_scope (`market_id`, `market_city`)            | market_city (`market_id`, `city`)                |
| market (`changed_by_user_id`)                           | app_user (`id`)                                  |
| market (`changed_for_user_id`)                          | app_user (`id`)                                  |
| market (`changed_by_job`)                               | job (`slug`)                                     |
| market_city (`changed_by_user_id`)                      | app_user (`id`)                                  |
| market_city (`changed_for_user_id`)                     | app_user (`id`)                                  |
| market_city (`changed_by_job`)                          | job (`slug`)                                     |
| market_city (`market_id`)                               | market (`id`)                                    |
| market_county (`changed_by_user_id`)                    | app_user (`id`)                                  |
| market_county (`changed_for_user_id`)                   | app_user (`id`)                                  |
| market_county (`changed_by_job`)                        | job (`slug`)                                     |
| market_county (`market_id`)                             | market (`id`)                                    |
| party_territory (`changed_by_user_id`)                  | app_user (`id`)                                  |
| party_territory (`changed_for_user_id`)                 | app_user (`id`)                                  |
| party_territory (`changed_by_job`)                      | job (`slug`)                                     |
| party_territory (`party_id`)                            | party (`id`)                                     |
| party_territory (`territory_id`)                        | territory (`id`)                                 |
| party_territory_review (`changed_by_user_id`)           | app_user (`id`)                                  |
| party_territory_review (`changed_for_user_id`)          | app_user (`id`)                                  |
| party_territory_review (`reviewed_by_user_id`)          | app_user (`id`)                                  |
| party_territory_review (`reviewed_for_user_id`)         | app_user (`id`)                                  |
| party_territory_review (`changed_by_job`)               | job (`slug`)                                     |
| party_territory_review (`reviewed_by_job`)              | job (`slug`)                                     |
| party_territory_review (`party_territory_id`)           | party_territory (`id`)                           |
| property_market_city (`changed_by_user_id`)             | app_user (`id`)                                  |
| property_market_city (`changed_for_user_id`)            | app_user (`id`)                                  |
| property_market_city (`changed_by_job`)                 | job (`slug`)                                     |
| property_market_city (`market_id`, `city`)              | market_city (`market_id`, `city`)                |
| property_market_city (`property_id`)                    | property (`id`)                                  |
| space_need (`market_id`)                                | market (`id`)                                    |
| territory (`changed_by_user_id`)                        | app_user (`id`)                                  |
| territory (`changed_for_user_id`)                       | app_user (`id`)                                  |
| territory (`changed_by_job`)                            | job (`slug`)                                     |
| territory_piece (`changed_by_user_id`)                  | app_user (`id`)                                  |
| territory_piece (`changed_for_user_id`)                 | app_user (`id`)                                  |
| territory_piece (`changed_by_job`)                      | job (`slug`)                                     |
| territory_piece (`market_id`)                           | market (`id`)                                    |
| territory_piece (`territory_id`)                        | territory (`id`)                                 |
| territory_radar_item (`market_id`)                      | market (`id`)                                    |
| vendor_loan_program (`changed_by_user_id`)              | app_user (`id`)                                  |
| vendor_loan_program (`changed_for_user_id`)             | app_user (`id`)                                  |
| vendor_loan_program (`changed_by_job`)                  | job (`slug`)                                     |
| vendor_loan_program (`party_id`, `role`)                | party_role (`party_id`, `role`)                  |
| vendor_vertical (`changed_by_user_id`)                  | app_user (`id`)                                  |
| vendor_vertical (`changed_for_user_id`)                 | app_user (`id`)                                  |
| vendor_vertical (`changed_by_job`)                      | job (`slug`)                                     |
| vendor_vertical (`party_id`, `role`)                    | party_role (`party_id`, `role`)                  |
| vendor_vertical (`practice_type`)                       | practice_type (`slug`)                           |

## Connects to

Numbers count foreign keys between the two areas.

[Clients](viewpoint-clients.md) (1) · [Deals](viewpoint-deals.md) (3) · [Home and calendar](viewpoint-home-calendar.md) (1) · [Knowledge](viewpoint-knowledge.md) (3) · [Marketing review](viewpoint-marketing-review.md) (1) · [People](viewpoint-people.md) (2) · [Property](viewpoint-property.md) (2) · [Relationships](viewpoint-relationships.md) (4) · [Territory Radar](viewpoint-territory-radar.md) (1) · [Users and jobs](viewpoint-users-jobs.md) (39)

## Tables

- corporate_vendor
- corporate_vendor_category
- market
- market_city
- market_county
- property_market_city
- party_territory
- party_territory_review
- territory
- territory_piece
- vendor_loan_program
- vendor_vertical
