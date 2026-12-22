# Documents

Each line shows a connection. The foreign keys below name the exact columns.

### Deal document comment

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal document comment"]
  n0["Activity (area)"]
  center --- n0
  n1["Document"]
  center --- n1
  n2["Document extraction"]
  center --- n2
  n3["Users and jobs (area)"]
  center --- n3
```

### Document

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Document"]
  n0["Activity (area)"]
  center --- n0
  n1["Client portal (area)"]
  center --- n1
  n2["Deal document comment"]
  center --- n2
  n3["Deals (area)"]
  center --- n3
  center --- center
  n5["Document extraction"]
  center --- n5
  n6["Document kind"]
  center --- n6
  n7["Email (area)"]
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
  center["Document"]
  n0["Knowledge (area)"]
  center --- n0
  n1["Lead document"]
  center --- n1
  n2["Leases (area)"]
  center --- n2
  n3["Marketing categories (area)"]
  center --- n3
  n4["Marketing posts (area)"]
  center --- n4
  n5["Marketing review (area)"]
  center --- n5
  n6["Offers (area)"]
  center --- n6
  n7["Party document"]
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
  center["Document"]
  n0["Users and jobs (area)"]
  center --- n0
```

### Document extraction

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Document extraction"]
  n0["Activity (area)"]
  center --- n0
  n1["Deal document comment"]
  center --- n1
  n2["Document"]
  center --- n2
  n3["Document extraction projection"]
  center --- n3
  n4["Lead document"]
  center --- n4
  n5["Users and jobs (area)"]
  center --- n5
```

### Document extraction projection

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Document extraction projection"]
  n0["Document extraction"]
  center --- n0
```

### Document kind

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Document kind"]
  n0["Document"]
  center --- n0
  n1["Lead document"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Lead document

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Lead document"]
  n0["Document"]
  center --- n0
  n1["Document extraction"]
  center --- n1
  n2["Document kind"]
  center --- n2
  center --- center
  n4["People (area)"]
  center --- n4
```

### Party document

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Party document"]
  n0["Document"]
  center --- n0
  n1["People (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

## Foreign keys

| From table and columns                                                 | To table and columns                                        |
| ---------------------------------------------------------------------- | ----------------------------------------------------------- |
| activity_document_citation (`comment_id`)                              | deal_document_comment (`id`)                                |
| activity_document_citation (`document_id`, `deal_id`)                  | document (`id`, `deal_id`)                                  |
| activity_document_citation (`extraction_id`)                           | document_extraction (`id`)                                  |
| critical_date (`document_id`)                                          | document (`id`)                                             |
| critical_date (`document_id`, `deal_id`)                               | document (`id`, `deal_id`)                                  |
| deal_document_comment (`author_user_id`)                               | app_user (`id`)                                             |
| deal_document_comment (`changed_by_user_id`)                           | app_user (`id`)                                             |
| deal_document_comment (`changed_for_user_id`)                          | app_user (`id`)                                             |
| deal_document_comment (`document_id`, `deal_id`)                       | document (`id`, `deal_id`)                                  |
| deal_document_comment (`extraction_id`)                                | document_extraction (`id`)                                  |
| deal_document_comment (`changed_by_job`)                               | job (`slug`)                                                |
| deal_presentation_crop (`document_id`, `deal_id`)                      | document (`id`, `deal_id`)                                  |
| design_template (`document_id`)                                        | document (`id`)                                             |
| document (`changed_by_user_id`)                                        | app_user (`id`)                                             |
| document (`changed_for_user_id`)                                       | app_user (`id`)                                             |
| document (`deal_id`)                                                   | deal (`id`)                                                 |
| document (`supersedes_id`, `deal_id`, `kind`, `previous_version`)      | document (`id`, `deal_id`, `kind`, `version`)               |
| document (`kind`)                                                      | document_kind (`slug`)                                      |
| document (`changed_by_job`)                                            | job (`slug`)                                                |
| document_extraction (`changed_by_user_id`)                             | app_user (`id`)                                             |
| document_extraction (`changed_for_user_id`)                            | app_user (`id`)                                             |
| document_extraction (`document_id`, `deal_id`)                         | document (`id`, `deal_id`)                                  |
| document_extraction (`changed_by_job`)                                 | job (`slug`)                                                |
| document_extraction (`lead_document_id`)                               | lead_document (`document_id`)                               |
| document_extraction_projection (`extraction_id`)                       | document_extraction (`id`)                                  |
| document_extraction_projection (`source_id`)                           | document_extraction (`id`)                                  |
| document_kind (`changed_by_user_id`)                                   | app_user (`id`)                                             |
| document_kind (`changed_for_user_id`)                                  | app_user (`id`)                                             |
| document_kind (`changed_by_job`)                                       | job (`slug`)                                                |
| email_document (`document_id`)                                         | document (`id`)                                             |
| knowledge_source (`document_id`)                                       | document (`id`)                                             |
| lead_document (`document_id`)                                          | document (`id`)                                             |
| lead_document (`kind`)                                                 | document_kind (`slug`)                                      |
| lead_document (`supersedes_id`, `lead_id`, `kind`, `previous_version`) | lead_document (`document_id`, `lead_id`, `kind`, `version`) |
| lead_document (`lead_id`)                                              | party (`id`)                                                |
| lease_version (`document_id`)                                          | document (`id`)                                             |
| offer_document (`document_id`)                                         | document (`id`)                                             |
| party_document (`changed_by_user_id`)                                  | app_user (`id`)                                             |
| party_document (`changed_for_user_id`)                                 | app_user (`id`)                                             |
| party_document (`document_id`)                                         | document (`id`)                                             |
| party_document (`changed_by_job`)                                      | job (`slug`)                                                |
| party_document (`party_id`)                                            | party (`id`)                                                |
| portal_upload (`document_id`, `deal_id`)                               | document (`id`, `deal_id`)                                  |
| post_media (`document_id`, `content_type`)                             | document (`id`, `content_type`)                             |
| post_visual_revision (`document_id`)                                   | document (`id`)                                             |
| post_visual_revision (`replaced_document_id`)                          | document (`id`)                                             |
| reply_draft_document (`document_id`)                                   | document (`id`)                                             |

## Connects to

Numbers count foreign keys between the two areas.

[Activity](viewpoint-activity.md) (3) · [Client portal](viewpoint-client-portal.md) (1) · [Deals](viewpoint-deals.md) (2) · [Email](viewpoint-email.md) (2) · [Knowledge](viewpoint-knowledge.md) (1) · [Leases](viewpoint-leases.md) (3) · [Marketing categories](viewpoint-marketing-categories.md) (1) · [Marketing posts](viewpoint-marketing-posts.md) (1) · [Marketing review](viewpoint-marketing-review.md) (2) · [Offers](viewpoint-offers.md) (1) · [People](viewpoint-people.md) (2) · [Users and jobs](viewpoint-users-jobs.md) (16)

## Tables

- deal_document_comment
- document
- document_extraction
- document_extraction_projection
- document_kind
- lead_document
- party_document
