# Offers

Each line shows a connection. The foreign keys below name the exact columns.

### Deal mail change

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal mail change"]
  n0["Deals (area)"]
  center --- n0
  n1["Email (area)"]
  center --- n1
  n2["Offer"]
  center --- n2
  n3["Tours (area)"]
  center --- n3
  n4["Users and jobs (area)"]
  center --- n4
```

### Offer

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Offer"]
  n0["Deal mail change"]
  center --- n0
  n1["Deals (area)"]
  center --- n1
  n2["Leases (area)"]
  center --- n2
  center --- center
  n4["Offer claim"]
  center --- n4
  n5["Offer document"]
  center --- n5
  n6["Property (area)"]
  center --- n6
  n7["Users and jobs (area)"]
  center --- n7
```

### Offer claim

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Offer claim"]
  n0["Offer"]
  center --- n0
  n1["Relationships (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Offer document

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Offer document"]
  n0["Documents (area)"]
  center --- n0
  n1["Offer"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Proposal

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Proposal"]
  n0["Activity (area)"]
  center --- n0
  n1["Deals (area)"]
  center --- n1
  n2["Doc (area)"]
  center --- n2
  n3["Home and calendar (area)"]
  center --- n3
  n4["Leads (area)"]
  center --- n4
  n5["People (area)"]
  center --- n5
  n6["Property (area)"]
  center --- n6
  n7["Relationships (area)"]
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
  center["Proposal"]
  n0["Users and jobs (area)"]
  center --- n0
  n1["Workflows (area)"]
  center --- n1
```

## Foreign keys

| From table and columns                               | To table and columns                       |
| ---------------------------------------------------- | ------------------------------------------ |
| call_capture_effect (`proposal_id`)                  | proposal (`id`)                            |
| critical_date (`offer_id`, `deal_id`)                | offer (`id`, `deal_id`)                    |
| deal_mail_change (`decided_by`)                      | app_user (`id`)                            |
| deal_mail_change (`deal_id`)                         | deal (`id`)                                |
| deal_mail_change (`activity_id`)                     | email (`activity_id`)                      |
| deal_mail_change (`offer_id`, `deal_id`)             | offer (`id`, `deal_id`)                    |
| deal_mail_change (`tour_plan_id`)                    | tour_plan (`id`)                           |
| home_mark (`proposal_id`)                            | proposal (`id`)                            |
| lease_version (`offer_id`)                           | offer (`id`)                               |
| offer (`changed_by_user_id`)                         | app_user (`id`)                            |
| offer (`changed_for_user_id`)                        | app_user (`id`)                            |
| offer (`deal_id`, `from_party_id`, `from_role`)      | deal_party (`deal_id`, `party_id`, `role`) |
| offer (`deal_id`, `property_id`)                     | deal_property (`deal_id`, `property_id`)   |
| offer (`changed_by_job`)                             | job (`slug`)                               |
| offer (`deal_id`, `answers_round`)                   | offer (`deal_id`, `round`)                 |
| offer_claim (`changed_by_user_id`)                   | app_user (`id`)                            |
| offer_claim (`changed_for_user_id`)                  | app_user (`id`)                            |
| offer_claim (`claim_type`)                           | claim_type (`slug`)                        |
| offer_claim (`changed_by_job`)                       | job (`slug`)                               |
| offer_claim (`offer_id`)                             | offer (`id`)                               |
| offer_document (`changed_by_user_id`)                | app_user (`id`)                            |
| offer_document (`changed_for_user_id`)               | app_user (`id`)                            |
| offer_document (`document_id`)                       | document (`id`)                            |
| offer_document (`changed_by_job`)                    | job (`slug`)                               |
| offer_document (`offer_id`)                          | offer (`id`)                               |
| partner_ask (`proposal_id`)                          | proposal (`id`)                            |
| proposal (`activity_id`, `activity_kind`)            | activity (`id`, `kind`)                    |
| proposal (`activity_id`, `call_deal_id`)             | activity_about (`activity_id`, `deal_id`)  |
| proposal (`activity_id`, `held_deal_id`)             | activity_about (`activity_id`, `deal_id`)  |
| proposal (`activity_id`, `party_id`)                 | activity_about (`activity_id`, `party_id`) |
| proposal (`ball_user_id`)                            | app_user (`id`)                            |
| proposal (`ball_user_id`, `ball_is_account_partner`) | app_user (`id`, `is_account_partner`)      |
| proposal (`changed_by_user_id`)                      | app_user (`id`)                            |
| proposal (`changed_for_user_id`)                     | app_user (`id`)                            |
| proposal (`decided_by_user_id`)                      | app_user (`id`)                            |
| proposal (`candidate_id`)                            | candidate (`id`)                           |
| proposal (`deal_id`)                                 | deal (`id`)                                |
| proposal (`filed_deal_id`)                           | deal (`id`)                                |
| proposal (`doc_work_id`)                             | doc_work (`id`)                            |
| proposal (`how_found`)                               | how_found (`slug`)                         |
| proposal (`changed_by_job`)                          | job (`slug`)                               |
| proposal (`proposed_by_job`)                         | job (`slug`)                               |
| proposal (`merged_step_id`)                          | next_step (`id`)                           |
| proposal (`next_step_id`, `deal_id`)                 | next_step (`id`, `deal_id`)                |
| proposal (`filed_party_id`)                          | party (`id`)                               |
| proposal (`filed_vendor_id`)                         | party (`id`)                               |
| proposal (`owner_party_id`)                          | party (`id`)                               |
| proposal (`party_id`)                                | party (`id`)                               |
| proposal (`from_phase`)                              | phase (`slug`)                             |
| proposal (`to_phase`)                                | phase (`slug`)                             |
| proposal (`property_id`)                             | property (`id`)                            |
| proposal (`lead_role`, `from_stage`)                 | stage (`role`, `slug`)                     |
| proposal (`lead_role`, `to_stage`)                   | stage (`role`, `slug`)                     |
| proposal (`todo_key`)                                | todo (`key`)                               |

## Connects to

Numbers count foreign keys between the two areas.

[Activity](viewpoint-activity.md) (7) · [Deals](viewpoint-deals.md) (8) · [Doc](viewpoint-doc.md) (1) · [Documents](viewpoint-documents.md) (1) · [Email](viewpoint-email.md) (1) · [Home and calendar](viewpoint-home-calendar.md) (2) · [Leads](viewpoint-leads.md) (1) · [Leases](viewpoint-leases.md) (2) · [People](viewpoint-people.md) (4) · [Property](viewpoint-property.md) (2) · [Relationships](viewpoint-relationships.md) (2) · [Tours](viewpoint-tours.md) (1) · [Users and jobs](viewpoint-users-jobs.md) (17) · [Workflows](viewpoint-workflows.md) (1)

## Tables

- deal_mail_change
- offer
- offer_claim
- offer_document
- proposal
