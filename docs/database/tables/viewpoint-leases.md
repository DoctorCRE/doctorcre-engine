# Leases

Each line shows a connection. The foreign keys below name the exact columns.

### Critical date

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Critical date"]
  n0["Deals (area)"]
  center --- n0
  n1["Documents (area)"]
  center --- n1
  n2["Home and calendar (area)"]
  center --- n2
  n3["Lease option"]
  center --- n3
  n4["Lease version"]
  center --- n4
  n5["Offers (area)"]
  center --- n5
  n6["Users and jobs (area)"]
  center --- n6
```

### Lease

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Lease"]
  n0["Deals (area)"]
  center --- n0
  n1["Lease suite"]
  center --- n1
  n2["Lease version"]
  center --- n2
  n3["People (area)"]
  center --- n3
  n4["Property (area)"]
  center --- n4
  n5["Users and jobs (area)"]
  center --- n5
```

### Lease option

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Lease option"]
  n0["Critical date"]
  center --- n0
  n1["Lease version"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Lease suite

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Lease suite"]
  n0["Lease"]
  center --- n0
  n1["Lease version"]
  center --- n1
  n2["Property (area)"]
  center --- n2
  n3["Users and jobs (area)"]
  center --- n3
```

### Lease version

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Lease version"]
  n0["Critical date"]
  center --- n0
  n1["Documents (area)"]
  center --- n1
  n2["Lease"]
  center --- n2
  n3["Lease option"]
  center --- n3
  n4["Lease suite"]
  center --- n4
  center --- center
  n6["Offers (area)"]
  center --- n6
  n7["Users and jobs (area)"]
  center --- n7
```

## Foreign keys

| From table and columns                              | To table and columns                        |
| --------------------------------------------------- | ------------------------------------------- |
| contract_date_warning (`critical_date_id`)          | critical_date (`id`)                        |
| critical_date (`changed_by_user_id`)                | app_user (`id`)                             |
| critical_date (`changed_for_user_id`)               | app_user (`id`)                             |
| critical_date (`confirmed_by_user_id`)              | app_user (`id`)                             |
| critical_date (`resolved_by_user_id`)               | app_user (`id`)                             |
| critical_date (`deal_id`)                           | deal (`id`)                                 |
| critical_date (`document_id`)                       | document (`id`)                             |
| critical_date (`document_id`, `deal_id`)            | document (`id`, `deal_id`)                  |
| critical_date (`changed_by_job`)                    | job (`slug`)                                |
| critical_date (`lease_version_id`, `option_number`) | lease_option (`lease_version_id`, `number`) |
| critical_date (`lease_version_id`)                  | lease_version (`id`)                        |
| critical_date (`offer_id`, `deal_id`)               | offer (`id`, `deal_id`)                     |
| deal (`renews_lease_id`)                            | lease (`id`)                                |
| lease (`changed_by_user_id`)                        | app_user (`id`)                             |
| lease (`changed_for_user_id`)                       | app_user (`id`)                             |
| lease (`deal_id`)                                   | deal (`id`)                                 |
| lease (`deal_id`, `party_id`, `client_role`)        | deal_party (`deal_id`, `party_id`, `role`)  |
| lease (`deal_id`, `property_id`)                    | deal_property (`deal_id`, `property_id`)    |
| lease (`changed_by_job`)                            | job (`slug`)                                |
| lease (`party_id`)                                  | party (`id`)                                |
| lease (`property_id`)                               | property (`id`)                             |
| lease_option (`changed_by_user_id`)                 | app_user (`id`)                             |
| lease_option (`changed_for_user_id`)                | app_user (`id`)                             |
| lease_option (`changed_by_job`)                     | job (`slug`)                                |
| lease_option (`lease_version_id`)                   | lease_version (`id`)                        |
| lease_suite (`changed_by_user_id`)                  | app_user (`id`)                             |
| lease_suite (`changed_for_user_id`)                 | app_user (`id`)                             |
| lease_suite (`changed_by_job`)                      | job (`slug`)                                |
| lease_suite (`lease_id`, `property_id`)             | lease (`id`, `property_id`)                 |
| lease_suite (`lease_version_id`, `lease_id`)        | lease_version (`id`, `lease_id`)            |
| lease_suite (`suite_id`, `property_id`)             | suite (`id`, `property_id`)                 |
| lease_version (`changed_by_user_id`)                | app_user (`id`)                             |
| lease_version (`changed_for_user_id`)               | app_user (`id`)                             |
| lease_version (`document_id`)                       | document (`id`)                             |
| lease_version (`changed_by_job`)                    | job (`slug`)                                |
| lease_version (`lease_id`)                          | lease (`id`)                                |
| lease_version (`lease_id`, `previous_version`)      | lease_version (`lease_id`, `version`)       |
| lease_version (`offer_id`)                          | offer (`id`)                                |

## Connects to

Numbers count foreign keys between the two areas.

[Deals](viewpoint-deals.md) (4) · [Documents](viewpoint-documents.md) (3) · [Home and calendar](viewpoint-home-calendar.md) (1) · [Offers](viewpoint-offers.md) (2) · [People](viewpoint-people.md) (1) · [Property](viewpoint-property.md) (3) · [Users and jobs](viewpoint-users-jobs.md) (17)

## Tables

- critical_date
- lease
- lease_option
- lease_suite
- lease_version
