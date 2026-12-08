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

| From table and columns                                                                     | To table and columns                                                            |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------- |
| [corporate_vendor](next.corporate_vendor.md) (`changed_by_user_id`)                        | [app_user](next.app_user.md) (`id`)                                             |
| [corporate_vendor](next.corporate_vendor.md) (`changed_for_user_id`)                       | [app_user](next.app_user.md) (`id`)                                             |
| [corporate_vendor](next.corporate_vendor.md) (`changed_by_job`)                            | [job](next.job.md) (`slug`)                                                     |
| [corporate_vendor](next.corporate_vendor.md) (`promoted_party_id`)                         | [party](next.party.md) (`id`)                                                   |
| [corporate_vendor](next.corporate_vendor.md) (`promoted_party_id`, `promoted_role`)        | [party_role](next.party_role.md) (`party_id`, `role`)                           |
| [corporate_vendor_category](next.corporate_vendor_category.md) (`changed_by_user_id`)      | [app_user](next.app_user.md) (`id`)                                             |
| [corporate_vendor_category](next.corporate_vendor_category.md) (`changed_for_user_id`)     | [app_user](next.app_user.md) (`id`)                                             |
| [corporate_vendor_category](next.corporate_vendor_category.md) (`corporate_vendor_id`)     | [corporate_vendor](next.corporate_vendor.md) (`id`)                             |
| [corporate_vendor_category](next.corporate_vendor_category.md) (`changed_by_job`)          | [job](next.job.md) (`slug`)                                                     |
| [corporate_vendor_category](next.corporate_vendor_category.md) (`category`, `category_of`) | [role](next.role.md) (`slug`, `category_of`)                                    |
| [deal](next.deal.md) (`market_id`)                                                         | [market](next.market.md) (`id`)                                                 |
| [deal](next.deal.md) (`market_id`, `market_city`)                                          | [market_city](next.market_city.md) (`market_id`, `city`)                        |
| [deal_town_history](next.deal_town_history.md) (`market_id`, `city`)                       | [market_city](next.market_city.md) (`market_id`, `city`)                        |
| [home_mark](next.home_mark.md) (`town_confirmation_id`)                                    | [property_market_city](next.property_market_city.md) (`home_review_id`)         |
| [idea_scope](next.idea_scope.md) (`market_id`)                                             | [market](next.market.md) (`id`)                                                 |
| [knowledge_revision](next.knowledge_revision.md) (`vendor_party_id`, `loan_program`)       | [vendor_loan_program](next.vendor_loan_program.md) (`party_id`, `loan_program`) |
| [knowledge_scope](next.knowledge_scope.md) (`market_id`)                                   | [market](next.market.md) (`id`)                                                 |
| [knowledge_scope](next.knowledge_scope.md) (`market_id`, `market_city`)                    | [market_city](next.market_city.md) (`market_id`, `city`)                        |
| [market](next.market.md) (`changed_by_user_id`)                                            | [app_user](next.app_user.md) (`id`)                                             |
| [market](next.market.md) (`changed_for_user_id`)                                           | [app_user](next.app_user.md) (`id`)                                             |
| [market](next.market.md) (`changed_by_job`)                                                | [job](next.job.md) (`slug`)                                                     |
| [market_city](next.market_city.md) (`changed_by_user_id`)                                  | [app_user](next.app_user.md) (`id`)                                             |
| [market_city](next.market_city.md) (`changed_for_user_id`)                                 | [app_user](next.app_user.md) (`id`)                                             |
| [market_city](next.market_city.md) (`changed_by_job`)                                      | [job](next.job.md) (`slug`)                                                     |
| [market_city](next.market_city.md) (`market_id`)                                           | [market](next.market.md) (`id`)                                                 |
| [market_county](next.market_county.md) (`changed_by_user_id`)                              | [app_user](next.app_user.md) (`id`)                                             |
| [market_county](next.market_county.md) (`changed_for_user_id`)                             | [app_user](next.app_user.md) (`id`)                                             |
| [market_county](next.market_county.md) (`changed_by_job`)                                  | [job](next.job.md) (`slug`)                                                     |
| [market_county](next.market_county.md) (`market_id`)                                       | [market](next.market.md) (`id`)                                                 |
| [party_territory](next.party_territory.md) (`changed_by_user_id`)                          | [app_user](next.app_user.md) (`id`)                                             |
| [party_territory](next.party_territory.md) (`changed_for_user_id`)                         | [app_user](next.app_user.md) (`id`)                                             |
| [party_territory](next.party_territory.md) (`changed_by_job`)                              | [job](next.job.md) (`slug`)                                                     |
| [party_territory](next.party_territory.md) (`party_id`)                                    | [party](next.party.md) (`id`)                                                   |
| [party_territory](next.party_territory.md) (`territory_id`)                                | [territory](next.territory.md) (`id`)                                           |
| [party_territory_review](next.party_territory_review.md) (`changed_by_user_id`)            | [app_user](next.app_user.md) (`id`)                                             |
| [party_territory_review](next.party_territory_review.md) (`changed_for_user_id`)           | [app_user](next.app_user.md) (`id`)                                             |
| [party_territory_review](next.party_territory_review.md) (`reviewed_by_user_id`)           | [app_user](next.app_user.md) (`id`)                                             |
| [party_territory_review](next.party_territory_review.md) (`reviewed_for_user_id`)          | [app_user](next.app_user.md) (`id`)                                             |
| [party_territory_review](next.party_territory_review.md) (`changed_by_job`)                | [job](next.job.md) (`slug`)                                                     |
| [party_territory_review](next.party_territory_review.md) (`reviewed_by_job`)               | [job](next.job.md) (`slug`)                                                     |
| [party_territory_review](next.party_territory_review.md) (`party_territory_id`)            | [party_territory](next.party_territory.md) (`id`)                               |
| [property_market_city](next.property_market_city.md) (`changed_by_user_id`)                | [app_user](next.app_user.md) (`id`)                                             |
| [property_market_city](next.property_market_city.md) (`changed_for_user_id`)               | [app_user](next.app_user.md) (`id`)                                             |
| [property_market_city](next.property_market_city.md) (`changed_by_job`)                    | [job](next.job.md) (`slug`)                                                     |
| [property_market_city](next.property_market_city.md) (`market_id`, `city`)                 | [market_city](next.market_city.md) (`market_id`, `city`)                        |
| [property_market_city](next.property_market_city.md) (`property_id`)                       | [property](next.property.md) (`id`)                                             |
| [space_need](next.space_need.md) (`market_id`)                                             | [market](next.market.md) (`id`)                                                 |
| [territory](next.territory.md) (`changed_by_user_id`)                                      | [app_user](next.app_user.md) (`id`)                                             |
| [territory](next.territory.md) (`changed_for_user_id`)                                     | [app_user](next.app_user.md) (`id`)                                             |
| [territory](next.territory.md) (`changed_by_job`)                                          | [job](next.job.md) (`slug`)                                                     |
| [territory_piece](next.territory_piece.md) (`changed_by_user_id`)                          | [app_user](next.app_user.md) (`id`)                                             |
| [territory_piece](next.territory_piece.md) (`changed_for_user_id`)                         | [app_user](next.app_user.md) (`id`)                                             |
| [territory_piece](next.territory_piece.md) (`changed_by_job`)                              | [job](next.job.md) (`slug`)                                                     |
| [territory_piece](next.territory_piece.md) (`market_id`)                                   | [market](next.market.md) (`id`)                                                 |
| [territory_piece](next.territory_piece.md) (`territory_id`)                                | [territory](next.territory.md) (`id`)                                           |
| [territory_radar_item](next.territory_radar_item.md) (`market_id`)                         | [market](next.market.md) (`id`)                                                 |
| [vendor_loan_program](next.vendor_loan_program.md) (`changed_by_user_id`)                  | [app_user](next.app_user.md) (`id`)                                             |
| [vendor_loan_program](next.vendor_loan_program.md) (`changed_for_user_id`)                 | [app_user](next.app_user.md) (`id`)                                             |
| [vendor_loan_program](next.vendor_loan_program.md) (`changed_by_job`)                      | [job](next.job.md) (`slug`)                                                     |
| [vendor_loan_program](next.vendor_loan_program.md) (`party_id`, `role`)                    | [party_role](next.party_role.md) (`party_id`, `role`)                           |
| [vendor_vertical](next.vendor_vertical.md) (`changed_by_user_id`)                          | [app_user](next.app_user.md) (`id`)                                             |
| [vendor_vertical](next.vendor_vertical.md) (`changed_for_user_id`)                         | [app_user](next.app_user.md) (`id`)                                             |
| [vendor_vertical](next.vendor_vertical.md) (`changed_by_job`)                              | [job](next.job.md) (`slug`)                                                     |
| [vendor_vertical](next.vendor_vertical.md) (`party_id`, `role`)                            | [party_role](next.party_role.md) (`party_id`, `role`)                           |
| [vendor_vertical](next.vendor_vertical.md) (`practice_type`)                               | [practice_type](next.practice_type.md) (`slug`)                                 |

## Connects to

Numbers count foreign keys between the two areas.

[Clients](viewpoint-clients.md) (1) · [Deals](viewpoint-deals.md) (3) · [Home and calendar](viewpoint-home-calendar.md) (1) · [Knowledge](viewpoint-knowledge.md) (3) · [Marketing review](viewpoint-marketing-review.md) (1) · [People](viewpoint-people.md) (2) · [Property](viewpoint-property.md) (2) · [Relationships](viewpoint-relationships.md) (4) · [Territory Radar](viewpoint-territory-radar.md) (1) · [Users and jobs](viewpoint-users-jobs.md) (39)

## Tables

- [Corporate vendor](next.corporate_vendor.md)
- [Corporate vendor category](next.corporate_vendor_category.md)
- [Market](next.market.md)
- [Market city](next.market_city.md)
- [Market county](next.market_county.md)
- [Property market city](next.property_market_city.md)
- [Party territory](next.party_territory.md)
- [Party territory review](next.party_territory_review.md)
- [Territory](next.territory.md)
- [Territory piece](next.territory_piece.md)
- [Vendor loan program](next.vendor_loan_program.md)
- [Vendor vertical](next.vendor_vertical.md)
