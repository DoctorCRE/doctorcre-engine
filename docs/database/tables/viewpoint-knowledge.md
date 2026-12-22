# Knowledge

Each line shows a connection. The foreign keys below name the exact columns.

### Company document template

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Company document template"]
  n0["Deals (area)"]
  center --- n0
  n1["Knowledge concept link"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
  n3["Workflows (area)"]
  center --- n3
```

### Knowledge concept

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Knowledge concept"]
  n0["Knowledge concept link"]
  center --- n0
  n1["Knowledge concept synonym"]
  center --- n1
  n2["Knowledge scope"]
  center --- n2
  n3["Users and jobs (area)"]
  center --- n3
```

### Knowledge concept link

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Knowledge concept link"]
  n0["Company document template"]
  center --- n0
  n1["Doc (area)"]
  center --- n1
  n2["Knowledge concept"]
  center --- n2
  n3["Knowledge item"]
  center --- n3
  n4["Users and jobs (area)"]
  center --- n4
```

### Knowledge concept synonym

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Knowledge concept synonym"]
  n0["Knowledge concept"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Knowledge import reconciliation

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Knowledge import reconciliation"]
```

### Knowledge item

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Knowledge item"]
  n0["Changes and preferences (area)"]
  center --- n0
  n1["Knowledge concept link"]
  center --- n1
  n2["Knowledge revision"]
  center --- n2
  n3["Knowledge supersession"]
  center --- n3
  n4["Marketing review (area)"]
  center --- n4
  n5["Users and jobs (area)"]
  center --- n5
  n6["Workflows (area)"]
  center --- n6
```

### Knowledge revision

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Knowledge revision"]
  n0["Doc (area)"]
  center --- n0
  n1["Home and calendar (area)"]
  center --- n1
  n2["Knowledge item"]
  center --- n2
  n3["Knowledge revision topic"]
  center --- n3
  n4["Knowledge scope"]
  center --- n4
  n5["Knowledge source"]
  center --- n5
  n6["Knowledge supersession"]
  center --- n6
  n7["Users and jobs (area)"]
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
  center["Knowledge revision"]
  n0["Vendors and territories (area)"]
  center --- n0
  n1["Workflows (area)"]
  center --- n1
```

### Knowledge revision topic

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Knowledge revision topic"]
  n0["Knowledge revision"]
  center --- n0
  n1["Knowledge topic"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Knowledge scope

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Knowledge scope"]
  n0["Clients (area)"]
  center --- n0
  n1["Deals (area)"]
  center --- n1
  n2["Knowledge concept"]
  center --- n2
  n3["Knowledge revision"]
  center --- n3
  n4["Practice stage"]
  center --- n4
  n5["Relationships (area)"]
  center --- n5
  n6["Users and jobs (area)"]
  center --- n6
  n7["Vendors and territories (area)"]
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
  center["Knowledge scope"]
  n0["Workflows (area)"]
  center --- n0
```

### Knowledge source

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Knowledge source"]
  n0["Activity (area)"]
  center --- n0
  n1["Deals (area)"]
  center --- n1
  n2["Documents (area)"]
  center --- n2
  n3["Knowledge revision"]
  center --- n3
  n4["Users and jobs (area)"]
  center --- n4
```

### Knowledge supersession

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Knowledge supersession"]
  n0["Knowledge item"]
  center --- n0
  n1["Knowledge revision"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Knowledge topic

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Knowledge topic"]
  n0["Knowledge revision topic"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Practice stage

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Practice stage"]
  n0["Knowledge scope"]
  center --- n0
  n1["Marketing review (area)"]
  center --- n1
  n2["Relationships (area)"]
  center --- n2
  n3["Users and jobs (area)"]
  center --- n3
```

## Foreign keys

| From table and columns                                            | To table and columns                             |
| ----------------------------------------------------------------- | ------------------------------------------------ |
| company_document_template (`changed_by_user_id`)                  | app_user (`id`)                                  |
| company_document_template (`changed_for_user_id`)                 | app_user (`id`)                                  |
| company_document_template (`deal_kind`)                           | deal_kind (`slug`)                               |
| company_document_template (`changed_by_job`)                      | job (`slug`)                                     |
| company_document_template (`phase`)                               | phase (`slug`)                                   |
| company_document_template (`todo_key`)                            | todo (`key`)                                     |
| doc_knowledge_revision (`item_id`, `version`)                     | knowledge_revision (`item_id`, `version`)        |
| home_mark (`knowledge_revision_id`)                               | knowledge_revision (`home_review_id`)            |
| idea_scope (`practice_stage`)                                     | practice_stage (`slug`)                          |
| idea_source (`item_id`)                                           | knowledge_item (`id`)                            |
| knowledge_concept (`changed_by_user_id`)                          | app_user (`id`)                                  |
| knowledge_concept (`changed_for_user_id`)                         | app_user (`id`)                                  |
| knowledge_concept (`changed_by_job`)                              | job (`slug`)                                     |
| knowledge_concept_link (`changed_by_user_id`)                     | app_user (`id`)                                  |
| knowledge_concept_link (`changed_for_user_id`)                    | app_user (`id`)                                  |
| knowledge_concept_link (`document_template_key`)                  | company_document_template (`key`)                |
| knowledge_concept_link (`email_template_key`)                     | email_template (`key`)                           |
| knowledge_concept_link (`changed_by_job`)                         | job (`slug`)                                     |
| knowledge_concept_link (`concept`)                                | knowledge_concept (`slug`)                       |
| knowledge_concept_link (`knowledge_item_id`)                      | knowledge_item (`id`)                            |
| knowledge_concept_synonym (`changed_by_user_id`)                  | app_user (`id`)                                  |
| knowledge_concept_synonym (`changed_for_user_id`)                 | app_user (`id`)                                  |
| knowledge_concept_synonym (`changed_by_job`)                      | job (`slug`)                                     |
| knowledge_concept_synonym (`concept`)                             | knowledge_concept (`slug`)                       |
| knowledge_item (`changed_by_user_id`)                             | app_user (`id`)                                  |
| knowledge_item (`changed_for_user_id`)                            | app_user (`id`)                                  |
| knowledge_item (`private_to_user_id`, `owner_is_partner`)         | app_user (`id`, `is_account_partner`)            |
| knowledge_item (`changed_by_job`)                                 | job (`slug`)                                     |
| knowledge_revision (`approved_by_user_id`, `approver_is_partner`) | app_user (`id`, `is_account_partner`)            |
| knowledge_revision (`changed_by_user_id`)                         | app_user (`id`)                                  |
| knowledge_revision (`changed_for_user_id`)                        | app_user (`id`)                                  |
| knowledge_revision (`changed_by_job`)                             | job (`slug`)                                     |
| knowledge_revision (`item_id`)                                    | knowledge_item (`id`)                            |
| knowledge_revision (`vendor_party_id`, `loan_program`)            | vendor_loan_program (`party_id`, `loan_program`) |
| knowledge_revision_topic (`changed_by_user_id`)                   | app_user (`id`)                                  |
| knowledge_revision_topic (`changed_for_user_id`)                  | app_user (`id`)                                  |
| knowledge_revision_topic (`changed_by_job`)                       | job (`slug`)                                     |
| knowledge_revision_topic (`item_id`, `version`)                   | knowledge_revision (`item_id`, `version`)        |
| knowledge_revision_topic (`topic`)                                | knowledge_topic (`slug`)                         |
| knowledge_scope (`changed_by_user_id`)                            | app_user (`id`)                                  |
| knowledge_scope (`changed_for_user_id`)                           | app_user (`id`)                                  |
| knowledge_scope (`deal_id`)                                       | deal (`id`)                                      |
| knowledge_scope (`deal_kind`)                                     | deal_kind (`slug`)                               |
| knowledge_scope (`changed_by_job`)                                | job (`slug`)                                     |
| knowledge_scope (`concept`)                                       | knowledge_concept (`slug`)                       |
| knowledge_scope (`item_id`, `version`)                            | knowledge_revision (`item_id`, `version`)        |
| knowledge_scope (`market_id`)                                     | market (`id`)                                    |
| knowledge_scope (`market_id`, `market_city`)                      | market_city (`market_id`, `city`)                |
| knowledge_scope (`client_party_id`, `client_role`)                | party_role (`party_id`, `role`)                  |
| knowledge_scope (`phase`)                                         | phase (`slug`)                                   |
| knowledge_scope (`practice_stage`)                                | practice_stage (`slug`)                          |
| knowledge_scope (`practice_type`)                                 | practice_type (`slug`)                           |
| knowledge_scope (`todo_key`)                                      | todo (`key`)                                     |
| knowledge_scope (`workflow_id`)                                   | workflow (`id`)                                  |
| knowledge_source (`activity_id`)                                  | activity (`id`)                                  |
| knowledge_source (`changed_by_user_id`)                           | app_user (`id`)                                  |
| knowledge_source (`changed_for_user_id`)                          | app_user (`id`)                                  |
| knowledge_source (`deal_id`)                                      | deal (`id`)                                      |
| knowledge_source (`document_id`)                                  | document (`id`)                                  |
| knowledge_source (`changed_by_job`)                               | job (`slug`)                                     |
| knowledge_source (`item_id`, `version`)                           | knowledge_revision (`item_id`, `version`)        |
| knowledge_supersession (`changed_by_user_id`)                     | app_user (`id`)                                  |
| knowledge_supersession (`changed_for_user_id`)                    | app_user (`id`)                                  |
| knowledge_supersession (`changed_by_job`)                         | job (`slug`)                                     |
| knowledge_supersession (`supersedes_item_id`)                     | knowledge_item (`id`)                            |
| knowledge_supersession (`item_id`, `version`)                     | knowledge_revision (`item_id`, `version`)        |
| knowledge_topic (`changed_by_user_id`)                            | app_user (`id`)                                  |
| knowledge_topic (`changed_for_user_id`)                           | app_user (`id`)                                  |
| knowledge_topic (`changed_by_job`)                                | job (`slug`)                                     |
| party_role (`practice_stage`)                                     | practice_stage (`slug`)                          |
| playbook_override (`item_id`, `version`)                          | knowledge_revision (`item_id`, `version`)        |
| playbook_snapshot_revision (`item_id`, `version`)                 | knowledge_revision (`item_id`, `version`)        |
| playbook_step (`workflow_id`, `version`)                          | knowledge_revision (`item_id`, `version`)        |
| practice_stage (`changed_by_user_id`)                             | app_user (`id`)                                  |
| practice_stage (`changed_for_user_id`)                            | app_user (`id`)                                  |
| practice_stage (`changed_by_job`)                                 | job (`slug`)                                     |
| save_receipt (`knowledge_item_id`)                                | knowledge_item (`id`)                            |
| workflow (`id`)                                                   | knowledge_item (`id`)                            |

## Connects to

Numbers count foreign keys between the two areas.

[Activity](viewpoint-activity.md) (1) · [Changes and preferences](viewpoint-changes-preferences.md) (1) · [Clients](viewpoint-clients.md) (1) · [Deals](viewpoint-deals.md) (6) · [Doc](viewpoint-doc.md) (2) · [Documents](viewpoint-documents.md) (1) · [Home and calendar](viewpoint-home-calendar.md) (1) · [Marketing review](viewpoint-marketing-review.md) (2) · [Relationships](viewpoint-relationships.md) (2) · [Users and jobs](viewpoint-users-jobs.md) (38) · [Vendors and territories](viewpoint-vendors-territories.md) (3) · [Workflows](viewpoint-workflows.md) (7)

## Tables

- company_document_template
- knowledge_concept
- knowledge_concept_link
- knowledge_concept_synonym
- knowledge_import_reconciliation
- knowledge_item
- knowledge_revision
- knowledge_revision_topic
- knowledge_scope
- knowledge_source
- knowledge_supersession
- knowledge_topic
- practice_stage
