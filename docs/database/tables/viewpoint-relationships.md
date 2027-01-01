# Relationships

Each line shows a connection. The foreign keys below name the exact columns.

### Claim type

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Claim type"]
  n0["Offers (area)"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Connector ask

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Connector ask"]
  n0["Activity (area)"]
  center --- n0
  n1["Name permission"]
  center --- n1
  n2["Party link"]
  center --- n2
  n3["People (area)"]
  center --- n3
  n4["Users and jobs (area)"]
  center --- n4
```

### How found

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["How found"]
  n0["Offers (area)"]
  center --- n0
  n1["People (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Introduction

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Introduction"]
  n0["Deals (area)"]
  center --- n0
  n1["Doc (area)"]
  center --- n1
  n2["Party role"]
  center --- n2
  n3["People (area)"]
  center --- n3
  n4["Users and jobs (area)"]
  center --- n4
```

### Introduction dismissal

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Introduction dismissal"]
  n0["Activity (area)"]
  center --- n0
  n1["People (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Name permission

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Name permission"]
  n0["Connector ask"]
  center --- n0
  n1["People (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Party link

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Party link"]
  n0["Connector ask"]
  center --- n0
  n1["People (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Party role

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Party role"]
  n0["Clients (area)"]
  center --- n0
  n1["Deals (area)"]
  center --- n1
  n2["Doc (area)"]
  center --- n2
  n3["Home and calendar (area)"]
  center --- n3
  n4["Introduction"]
  center --- n4
  n5["Knowledge (area)"]
  center --- n5
  n6["Leads (area)"]
  center --- n6
  n7["People (area)"]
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
  center["Party role"]
  n0["Property (area)"]
  center --- n0
  n1["Relationship level"]
  center --- n1
  n2["Role"]
  center --- n2
  n3["Users and jobs (area)"]
  center --- n3
  n4["Vendors and territories (area)"]
  center --- n4
  n5["Workflows (area)"]
  center --- n5
```

### Party specialty

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Party specialty"]
  n0["People (area)"]
  center --- n0
  n1["Specialty"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Referral outcome

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Referral outcome"]
  n0["Deals (area)"]
  center --- n0
  n1["People (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Relationship level

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Relationship level"]
  n0["Party role"]
  center --- n0
```

### Role

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Role"]
  n0["Deals (area)"]
  center --- n0
  n1["Doc (area)"]
  center --- n1
  n2["Imported deals (area)"]
  center --- n2
  n3["Party role"]
  center --- n3
  n4["Users and jobs (area)"]
  center --- n4
  n5["Vendors and territories (area)"]
  center --- n5
```

### Specialty

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Specialty"]
  n0["Party specialty"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

## Foreign keys

| From table and columns                                               | To table and columns                       |
| -------------------------------------------------------------------- | ------------------------------------------ |
| candidate (`promoted_party_id`, `lead_role`)                         | party_role (`party_id`, `role`)            |
| claim_type (`changed_by_user_id`)                                    | app_user (`id`)                            |
| claim_type (`changed_for_user_id`)                                   | app_user (`id`)                            |
| claim_type (`changed_by_job`)                                        | job (`slug`)                               |
| client (`party_id`, `role`)                                          | party_role (`party_id`, `role`)            |
| client_research (`party_id`, `role`)                                 | party_role (`party_id`, `role`)            |
| client_vertical (`party_id`, `role`)                                 | party_role (`party_id`, `role`)            |
| connector_ask (`assigned_to_user_id`)                                | app_user (`id`)                            |
| connector_ask (`changed_by_user_id`)                                 | app_user (`id`)                            |
| connector_ask (`changed_for_user_id`)                                | app_user (`id`)                            |
| connector_ask (`requested_by_user_id`)                               | app_user (`id`)                            |
| connector_ask (`changed_by_job`)                                     | job (`slug`)                               |
| connector_ask (`next_step_id`)                                       | next_step (`id`)                           |
| connector_ask (`connector_party_id`)                                 | party (`id`)                               |
| connector_ask (`target_party_id`)                                    | party (`id`)                               |
| connector_ask (`party_link_id`)                                      | party_link (`id`)                          |
| corporate_vendor (`promoted_party_id`, `promoted_role`)              | party_role (`party_id`, `role`)            |
| corporate_vendor_category (`category`, `category_of`)                | role (`slug`, `category_of`)               |
| deal_origin (`introduction_id`)                                      | introduction (`id`)                        |
| deal_party (`party_id`, `client_role`)                               | party_role (`party_id`, `role`)            |
| deal_party (`role`)                                                  | role (`slug`)                              |
| doc_handled_deal_contact (`role`)                                    | role (`slug`)                              |
| doc_judgment_destination (`vendor_id`, `vendor_role`)                | party_role (`party_id`, `role`)            |
| doc_skill_session (`lead_id`, `lead_role`)                           | party_role (`party_id`, `role`)            |
| doc_skill_session (`vendor_id`, `vendor_role`)                       | party_role (`party_id`, `role`)            |
| home_update (`lead_id`, `lead_role`)                                 | party_role (`party_id`, `role`)            |
| home_update (`vendor_id`, `vendor_role`)                             | party_role (`party_id`, `role`)            |
| how_found (`changed_by_user_id`)                                     | app_user (`id`)                            |
| how_found (`changed_for_user_id`)                                    | app_user (`id`)                            |
| how_found (`changed_by_job`)                                         | job (`slug`)                               |
| imported_deal_party (`role`)                                         | role (`slug`)                              |
| introduction (`changed_by_user_id`)                                  | app_user (`id`)                            |
| introduction (`changed_for_user_id`)                                 | app_user (`id`)                            |
| introduction (`introduced_by_user_id`)                               | app_user (`id`)                            |
| introduction (`deal_id`)                                             | deal (`id`)                                |
| introduction (`deal_id`, `introduced_party_id`, `maker_client_role`) | deal_party (`deal_id`, `party_id`, `role`) |
| introduction (`source_job_id`)                                       | doc_judgment_job (`id`)                    |
| introduction (`changed_by_job`)                                      | job (`slug`)                               |
| introduction (`introduced_party_id`)                                 | party (`id`)                               |
| introduction (`vendor_id`, `vendor_role`)                            | party_role (`party_id`, `role`)            |
| introduction_dismissal (`activity_id`)                               | activity (`id`)                            |
| introduction_dismissal (`changed_by_user_id`)                        | app_user (`id`)                            |
| introduction_dismissal (`changed_for_user_id`)                       | app_user (`id`)                            |
| introduction_dismissal (`changed_by_job`)                            | job (`slug`)                               |
| introduction_dismissal (`introduced_party_id`)                       | party (`id`)                               |
| introduction_dismissal (`vendor_id`)                                 | party (`id`)                               |
| knowledge_scope (`client_party_id`, `client_role`)                   | party_role (`party_id`, `role`)            |
| lead_contact_draft (`party_id`, `role`)                              | party_role (`party_id`, `role`)            |
| lead_email_source (`party_id`, `lead_role`)                          | party_role (`party_id`, `role`)            |
| lead_stage_move (`party_id`, `role`)                                 | party_role (`party_id`, `role`)            |
| name_permission (`changed_by_user_id`)                               | app_user (`id`)                            |
| name_permission (`changed_for_user_id`)                              | app_user (`id`)                            |
| name_permission (`granted_to_user_id`)                               | app_user (`id`)                            |
| name_permission (`ask_id`)                                           | connector_ask (`id`)                       |
| name_permission (`changed_by_job`)                                   | job (`slug`)                               |
| name_permission (`connector_party_id`)                               | party (`id`)                               |
| name_permission (`target_party_id`)                                  | party (`id`)                               |
| national_account (`party_id`, `role`)                                | party_role (`party_id`, `role`)            |
| offer_claim (`claim_type`)                                           | claim_type (`slug`)                        |
| partner_ask (`party_id`, `target_kind`)                              | party_role (`party_id`, `role`)            |
| party (`how_found`)                                                  | how_found (`slug`)                         |
| party_link (`changed_by_user_id`)                                    | app_user (`id`)                            |
| party_link (`changed_for_user_id`)                                   | app_user (`id`)                            |
| party_link (`recipient_user_id`)                                     | app_user (`id`)                            |
| party_link (`changed_by_job`)                                        | job (`slug`)                               |
| party_link (`other_party_id`)                                        | party (`id`)                               |
| party_link (`party_id`)                                              | party (`id`)                               |
| party_role (`changed_by_user_id`)                                    | app_user (`id`)                            |
| party_role (`changed_for_user_id`)                                   | app_user (`id`)                            |
| party_role (`owner_user_id`)                                         | app_user (`id`)                            |
| party_role (`lead_client_id`)                                        | client (`party_id`)                        |
| party_role (`changed_by_job`)                                        | job (`slug`)                               |
| party_role (`lane`)                                                  | lead_lane (`slug`)                         |
| party_role (`party_id`)                                              | party (`id`)                               |
| party_role (`practice_stage`)                                        | practice_stage (`slug`)                    |
| party_role (`relationship_level`)                                    | relationship_level (`level`)               |
| party_role (`role`)                                                  | role (`slug`)                              |
| party_role (`role`, `stage`)                                         | stage (`role`, `slug`)                     |
| party_specialty (`changed_by_user_id`)                               | app_user (`id`)                            |
| party_specialty (`changed_for_user_id`)                              | app_user (`id`)                            |
| party_specialty (`changed_by_job`)                                   | job (`slug`)                               |
| party_specialty (`person_id`, `person_kind`)                         | party (`id`, `kind`)                       |
| party_specialty (`specialty`)                                        | specialty (`slug`)                         |
| playbook_override (`client_party_id`, `client_role`)                 | party_role (`party_id`, `role`)            |
| proposal (`how_found`)                                               | how_found (`slug`)                         |
| referral_outcome (`changed_by_user_id`)                              | app_user (`id`)                            |
| referral_outcome (`changed_for_user_id`)                             | app_user (`id`)                            |
| referral_outcome (`deal_id`)                                         | deal (`id`)                                |
| referral_outcome (`changed_by_job`)                                  | job (`slug`)                               |
| referral_outcome (`about_party_id`)                                  | party (`id`)                               |
| referral_outcome (`party_id`)                                        | party (`id`)                               |
| role (`changed_by_user_id`)                                          | app_user (`id`)                            |
| role (`changed_for_user_id`)                                         | app_user (`id`)                            |
| role (`changed_by_job`)                                              | job (`slug`)                               |
| space_need (`vendor_id`, `vendor_role`)                              | party_role (`party_id`, `role`)            |
| specialty (`changed_by_user_id`)                                     | app_user (`id`)                            |
| specialty (`changed_for_user_id`)                                    | app_user (`id`)                            |
| specialty (`changed_by_job`)                                         | job (`slug`)                               |
| stage (`role`)                                                       | role (`slug`)                              |
| vendor_loan_program (`party_id`, `role`)                             | party_role (`party_id`, `role`)            |
| vendor_vertical (`party_id`, `role`)                                 | party_role (`party_id`, `role`)            |
| weekly_review (`party_id`, `lead_role`)                              | party_role (`party_id`, `role`)            |

## Connects to

Numbers count foreign keys between the two areas.

[Activity](viewpoint-activity.md) (2) · [Clients](viewpoint-clients.md) (5) · [Deals](viewpoint-deals.md) (8) · [Doc](viewpoint-doc.md) (5) · [Home and calendar](viewpoint-home-calendar.md) (4) · [Imported deals](viewpoint-imported-deals.md) (1) · [Knowledge](viewpoint-knowledge.md) (2) · [Leads](viewpoint-leads.md) (5) · [Offers](viewpoint-offers.md) (2) · [People](viewpoint-people.md) (14) · [Property](viewpoint-property.md) (1) · [Users and jobs](viewpoint-users-jobs.md) (42) · [Vendors and territories](viewpoint-vendors-territories.md) (4) · [Workflows](viewpoint-workflows.md) (1)

## Tables

- claim_type
- connector_ask
- how_found
- introduction
- introduction_dismissal
- name_permission
- party_link
- party_role
- party_specialty
- referral_outcome
- relationship_level
- role
- specialty
