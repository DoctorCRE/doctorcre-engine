# Documents

Each line shows a connection. The foreign keys below name the exact columns.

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
  n0["Deals (area)"]
  center --- n0
  center --- center
  n2["Document extraction"]
  center --- n2
  n3["Document kind"]
  center --- n3
  n4["Email (area)"]
  center --- n4
  n5["Knowledge (area)"]
  center --- n5
  n6["Lead document"]
  center --- n6
  n7["Leases (area)"]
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
  n0["Marketing posts (area)"]
  center --- n0
  n1["Offers (area)"]
  center --- n1
  n2["Party document"]
  center --- n2
  n3["Users and jobs (area)"]
  center --- n3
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
  n0["Document"]
  center --- n0
  n1["Lead document"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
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
| [critical_date](next.critical_date.md) (`document_id`)                                          | [document](next.document.md) (`id`)                                                  |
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
| [post_media](next.post_media.md) (`document_id`, `content_type`)                                | [document](next.document.md) (`id`, `content_type`)                                  |
| [reply_draft_document](next.reply_draft_document.md) (`document_id`)                            | [document](next.document.md) (`id`)                                                  |

## Connects to

Numbers count foreign keys between the two areas.

[Deals](viewpoint-deals.md) (1) · [Email](viewpoint-email.md) (2) · [Knowledge](viewpoint-knowledge.md) (1) · [Leases](viewpoint-leases.md) (2) · [Marketing posts](viewpoint-marketing-posts.md) (1) · [Offers](viewpoint-offers.md) (1) · [People](viewpoint-people.md) (2) · [Users and jobs](viewpoint-users-jobs.md) (12)

## Tables

- [Document](next.document.md)
- [Document extraction](next.document_extraction.md)
- [Document kind](next.document_kind.md)
- [Lead document](next.lead_document.md)
- [Party document](next.party_document.md)
