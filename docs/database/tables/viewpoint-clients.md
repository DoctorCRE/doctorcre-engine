# Clients

Each line shows a connection. The foreign keys below name the exact columns.

### Client

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Client"]
  n0["Client brand"]
  center --- n0
  n1["Client type"]
  center --- n1
  n2["Relationships (area)"]
  center --- n2
  n3["Users and jobs (area)"]
  center --- n3
```

### Client brand

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Client brand"]
  n0["Client"]
  center --- n0
  n1["People (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Client research

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Client research"]
  n0["Client research fact"]
  center --- n0
  n1["Relationships (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Client research fact

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Client research fact"]
  n0["Client research"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Client type

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Client type"]
  n0["Client"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Client vertical

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Client vertical"]
  n0["Practice type"]
  center --- n0
  n1["Relationships (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### National account

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["National account"]
  n0["National account owner"]
  center --- n0
  n1["People (area)"]
  center --- n1
  n2["Relationships (area)"]
  center --- n2
  n3["Users and jobs (area)"]
  center --- n3
```

### National account owner

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["National account owner"]
  n0["National account"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Practice type

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Practice type"]
  n0["Client vertical"]
  center --- n0
  n1["Knowledge (area)"]
  center --- n1
  n2["Marketing review (area)"]
  center --- n2
  n3["Vendors and territories (area)"]
  center --- n3
```

## Foreign keys

| From table and columns                                  | To table and columns                  |
| ------------------------------------------------------- | ------------------------------------- |
| client (`changed_by_user_id`)                           | app_user (`id`)                       |
| client (`changed_for_user_id`)                          | app_user (`id`)                       |
| client (`owner_user_id`)                                | app_user (`id`)                       |
| client (`client_type`)                                  | client_type (`slug`)                  |
| client (`changed_by_job`)                               | job (`slug`)                          |
| client (`party_id`, `role`)                             | party_role (`party_id`, `role`)       |
| client_brand (`changed_by_user_id`)                     | app_user (`id`)                       |
| client_brand (`changed_for_user_id`)                    | app_user (`id`)                       |
| client_brand (`location_id`)                            | client (`party_id`)                   |
| client_brand (`changed_by_job`)                         | job (`slug`)                          |
| client_brand (`brand_id`, `brand_kind`)                 | party (`id`, `kind`)                  |
| client_research (`changed_by_user_id`)                  | app_user (`id`)                       |
| client_research (`changed_for_user_id`)                 | app_user (`id`)                       |
| client_research (`changed_by_job`)                      | job (`slug`)                          |
| client_research (`party_id`, `role`)                    | party_role (`party_id`, `role`)       |
| client_research_fact (`changed_by_user_id`)             | app_user (`id`)                       |
| client_research_fact (`changed_for_user_id`)            | app_user (`id`)                       |
| client_research_fact (`research_id`)                    | client_research (`id`)                |
| client_research_fact (`changed_by_job`)                 | job (`slug`)                          |
| client_type (`changed_by_user_id`)                      | app_user (`id`)                       |
| client_type (`changed_for_user_id`)                     | app_user (`id`)                       |
| client_type (`changed_by_job`)                          | job (`slug`)                          |
| client_vertical (`changed_by_user_id`)                  | app_user (`id`)                       |
| client_vertical (`changed_for_user_id`)                 | app_user (`id`)                       |
| client_vertical (`changed_by_job`)                      | job (`slug`)                          |
| client_vertical (`party_id`, `role`)                    | party_role (`party_id`, `role`)       |
| client_vertical (`vertical`)                            | practice_type (`label`)               |
| idea_scope (`practice_type`)                            | practice_type (`slug`)                |
| knowledge_scope (`practice_type`)                       | practice_type (`slug`)                |
| national_account (`changed_by_user_id`)                 | app_user (`id`)                       |
| national_account (`changed_for_user_id`)                | app_user (`id`)                       |
| national_account (`changed_by_job`)                     | job (`slug`)                          |
| national_account (`party_id`, `kind`)                   | party (`id`, `kind`)                  |
| national_account (`party_id`, `role`)                   | party_role (`party_id`, `role`)       |
| national_account_owner (`changed_by_user_id`)           | app_user (`id`)                       |
| national_account_owner (`changed_for_user_id`)          | app_user (`id`)                       |
| national_account_owner (`owner_id`, `owner_is_partner`) | app_user (`id`, `is_account_partner`) |
| national_account_owner (`changed_by_job`)               | job (`slug`)                          |
| national_account_owner (`account_id`)                   | national_account (`party_id`)         |
| party_role (`lead_client_id`)                           | client (`party_id`)                   |
| vendor_vertical (`practice_type`)                       | practice_type (`slug`)                |

## Connects to

Numbers count foreign keys between the two areas.

[Knowledge](viewpoint-knowledge.md) (1) · [Marketing review](viewpoint-marketing-review.md) (1) · [People](viewpoint-people.md) (2) · [Relationships](viewpoint-relationships.md) (5) · [Users and jobs](viewpoint-users-jobs.md) (26) · [Vendors and territories](viewpoint-vendors-territories.md) (1)

## Tables

- client
- client_brand
- client_research
- client_research_fact
- client_type
- client_vertical
- national_account
- national_account_owner
- practice_type
