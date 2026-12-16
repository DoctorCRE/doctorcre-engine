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

| From table and columns                                                                          | To table and columns                                                                 |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| [activity_document_citation](next.activity_document_citation.md) (`comment_id`)                 | [deal_document_comment](next.deal_document_comment.md) (`id`)                        |
| [activity_document_citation](next.activity_document_citation.md) (`document_id`, `deal_id`)     | [document](next.document.md) (`id`, `deal_id`)                                       |
| [activity_document_citation](next.activity_document_citation.md) (`extraction_id`)              | [document_extraction](next.document_extraction.md) (`id`)                            |
| [critical_date](next.critical_date.md) (`document_id`)                                          | [document](next.document.md) (`id`)                                                  |
| [critical_date](next.critical_date.md) (`document_id`, `deal_id`)                               | [document](next.document.md) (`id`, `deal_id`)                                       |
| [deal_document_comment](next.deal_document_comment.md) (`author_user_id`)                       | [app_user](next.app_user.md) (`id`)                                                  |
| [deal_document_comment](next.deal_document_comment.md) (`changed_by_user_id`)                   | [app_user](next.app_user.md) (`id`)                                                  |
| [deal_document_comment](next.deal_document_comment.md) (`changed_for_user_id`)                  | [app_user](next.app_user.md) (`id`)                                                  |
| [deal_document_comment](next.deal_document_comment.md) (`document_id`, `deal_id`)               | [document](next.document.md) (`id`, `deal_id`)                                       |
| [deal_document_comment](next.deal_document_comment.md) (`extraction_id`)                        | [document_extraction](next.document_extraction.md) (`id`)                            |
| [deal_document_comment](next.deal_document_comment.md) (`changed_by_job`)                       | [job](next.job.md) (`slug`)                                                          |
| [deal_presentation_crop](next.deal_presentation_crop.md) (`document_id`, `deal_id`)             | [document](next.document.md) (`id`, `deal_id`)                                       |
| [design_template](next.design_template.md) (`document_id`)                                      | [document](next.document.md) (`id`)                                                  |
| [document](next.document.md) (`changed_by_user_id`)                                             | [app_user](next.app_user.md) (`id`)                                                  |
| [document](next.document.md) (`changed_for_user_id`)                                            | [app_user](next.app_user.md) (`id`)                                                  |
| [document](next.document.md) (`deal_id`)                                                        | [deal](next.deal.md) (`id`)                                                          |
| [document](next.document.md) (`supersedes_id`, `deal_id`, `kind`, `previous_version`)           | [document](next.document.md) (`id`, `deal_id`, `kind`, `version`)                    |
| [document](next.document.md) (`kind`)                                                           | [document_kind](next.document_kind.md) (`slug`)                                      |
| [document](next.document.md) (`changed_by_job`)                                                 | [job](next.job.md) (`slug`)                                                          |
| [document_extraction](next.document_extraction.md) (`changed_by_user_id`)                       | [app_user](next.app_user.md) (`id`)                                                  |
| [document_extraction](next.document_extraction.md) (`changed_for_user_id`)                      | [app_user](next.app_user.md) (`id`)                                                  |
| [document_extraction](next.document_extraction.md) (`document_id`, `deal_id`)                   | [document](next.document.md) (`id`, `deal_id`)                                       |
| [document_extraction](next.document_extraction.md) (`changed_by_job`)                           | [job](next.job.md) (`slug`)                                                          |
| [document_extraction](next.document_extraction.md) (`lead_document_id`)                         | [lead_document](next.lead_document.md) (`document_id`)                               |
| [document_extraction_projection](next.document_extraction_projection.md) (`extraction_id`)      | [document_extraction](next.document_extraction.md) (`id`)                            |
| [document_extraction_projection](next.document_extraction_projection.md) (`source_id`)          | [document_extraction](next.document_extraction.md) (`id`)                            |
| [document_kind](next.document_kind.md) (`changed_by_user_id`)                                   | [app_user](next.app_user.md) (`id`)                                                  |
| [document_kind](next.document_kind.md) (`changed_for_user_id`)                                  | [app_user](next.app_user.md) (`id`)                                                  |
| [document_kind](next.document_kind.md) (`changed_by_job`)                                       | [job](next.job.md) (`slug`)                                                          |
| [email_document](next.email_document.md) (`document_id`)                                        | [document](next.document.md) (`id`)                                                  |
| [knowledge_source](next.knowledge_source.md) (`document_id`)                                    | [document](next.document.md) (`id`)                                                  |
| [lead_document](next.lead_document.md) (`document_id`)                                          | [document](next.document.md) (`id`)                                                  |
| [lead_document](next.lead_document.md) (`kind`)                                                 | [document_kind](next.document_kind.md) (`slug`)                                      |
| [lead_document](next.lead_document.md) (`supersedes_id`, `lead_id`, `kind`, `previous_version`) | [lead_document](next.lead_document.md) (`document_id`, `lead_id`, `kind`, `version`) |
| [lead_document](next.lead_document.md) (`lead_id`)                                              | [party](next.party.md) (`id`)                                                        |
| [lease_version](next.lease_version.md) (`document_id`)                                          | [document](next.document.md) (`id`)                                                  |
| [offer_document](next.offer_document.md) (`document_id`)                                        | [document](next.document.md) (`id`)                                                  |
| [party_document](next.party_document.md) (`changed_by_user_id`)                                 | [app_user](next.app_user.md) (`id`)                                                  |
| [party_document](next.party_document.md) (`changed_for_user_id`)                                | [app_user](next.app_user.md) (`id`)                                                  |
| [party_document](next.party_document.md) (`document_id`)                                        | [document](next.document.md) (`id`)                                                  |
| [party_document](next.party_document.md) (`changed_by_job`)                                     | [job](next.job.md) (`slug`)                                                          |
| [party_document](next.party_document.md) (`party_id`)                                           | [party](next.party.md) (`id`)                                                        |
| [portal_upload](next.portal_upload.md) (`document_id`, `deal_id`)                               | [document](next.document.md) (`id`, `deal_id`)                                       |
| [post_media](next.post_media.md) (`document_id`, `content_type`)                                | [document](next.document.md) (`id`, `content_type`)                                  |
| [post_visual_revision](next.post_visual_revision.md) (`document_id`)                            | [document](next.document.md) (`id`)                                                  |
| [post_visual_revision](next.post_visual_revision.md) (`replaced_document_id`)                   | [document](next.document.md) (`id`)                                                  |
| [reply_draft_document](next.reply_draft_document.md) (`document_id`)                            | [document](next.document.md) (`id`)                                                  |

## Connects to

Numbers count foreign keys between the two areas.

[Activity](viewpoint-activity.md) (3) · [Client portal](viewpoint-client-portal.md) (1) · [Deals](viewpoint-deals.md) (2) · [Email](viewpoint-email.md) (2) · [Knowledge](viewpoint-knowledge.md) (1) · [Leases](viewpoint-leases.md) (3) · [Marketing categories](viewpoint-marketing-categories.md) (1) · [Marketing posts](viewpoint-marketing-posts.md) (1) · [Marketing review](viewpoint-marketing-review.md) (2) · [Offers](viewpoint-offers.md) (1) · [People](viewpoint-people.md) (2) · [Users and jobs](viewpoint-users-jobs.md) (16)

## Tables

- [Deal document comment](next.deal_document_comment.md)
- [Document](next.document.md)
- [Document extraction](next.document_extraction.md)
- [Document extraction projection](next.document_extraction_projection.md)
- [Document kind](next.document_kind.md)
- [Lead document](next.lead_document.md)
- [Party document](next.party_document.md)
