# Knowledge

Each line shows a connection. The foreign keys below name the exact columns.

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
  n1["Knowledge revision"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
  n3["Workflows (area)"]
  center --- n3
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
  center["Knowledge revision"]
  n0["Workflows (area)"]
  center --- n0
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
  n2["Knowledge revision"]
  center --- n2
  n3["Practice stage"]
  center --- n3
  n4["Relationships (area)"]
  center --- n4
  n5["Users and jobs (area)"]
  center --- n5
  n6["Vendors and territories (area)"]
  center --- n6
  n7["Workflows (area)"]
  center --- n7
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
  n1["Relationships (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

## Foreign keys

| From table and columns                                                                          | To table and columns                                                            |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| [doc_knowledge_revision](next.doc_knowledge_revision.md) (`item_id`, `version`)                 | [knowledge_revision](next.knowledge_revision.md) (`item_id`, `version`)         |
| [home_mark](next.home_mark.md) (`knowledge_revision_id`)                                        | [knowledge_revision](next.knowledge_revision.md) (`home_review_id`)             |
| [knowledge_item](next.knowledge_item.md) (`changed_by_user_id`)                                 | [app_user](next.app_user.md) (`id`)                                             |
| [knowledge_item](next.knowledge_item.md) (`changed_for_user_id`)                                | [app_user](next.app_user.md) (`id`)                                             |
| [knowledge_item](next.knowledge_item.md) (`private_to_user_id`, `owner_is_partner`)             | [app_user](next.app_user.md) (`id`, `is_account_partner`)                       |
| [knowledge_item](next.knowledge_item.md) (`changed_by_job`)                                     | [job](next.job.md) (`slug`)                                                     |
| [knowledge_revision](next.knowledge_revision.md) (`approved_by_user_id`, `approver_is_partner`) | [app_user](next.app_user.md) (`id`, `is_account_partner`)                       |
| [knowledge_revision](next.knowledge_revision.md) (`changed_by_user_id`)                         | [app_user](next.app_user.md) (`id`)                                             |
| [knowledge_revision](next.knowledge_revision.md) (`changed_for_user_id`)                        | [app_user](next.app_user.md) (`id`)                                             |
| [knowledge_revision](next.knowledge_revision.md) (`changed_by_job`)                             | [job](next.job.md) (`slug`)                                                     |
| [knowledge_revision](next.knowledge_revision.md) (`item_id`)                                    | [knowledge_item](next.knowledge_item.md) (`id`)                                 |
| [knowledge_revision](next.knowledge_revision.md) (`vendor_party_id`, `loan_program`)            | [vendor_loan_program](next.vendor_loan_program.md) (`party_id`, `loan_program`) |
| [knowledge_revision_topic](next.knowledge_revision_topic.md) (`changed_by_user_id`)             | [app_user](next.app_user.md) (`id`)                                             |
| [knowledge_revision_topic](next.knowledge_revision_topic.md) (`changed_for_user_id`)            | [app_user](next.app_user.md) (`id`)                                             |
| [knowledge_revision_topic](next.knowledge_revision_topic.md) (`changed_by_job`)                 | [job](next.job.md) (`slug`)                                                     |
| [knowledge_revision_topic](next.knowledge_revision_topic.md) (`item_id`, `version`)             | [knowledge_revision](next.knowledge_revision.md) (`item_id`, `version`)         |
| [knowledge_revision_topic](next.knowledge_revision_topic.md) (`topic`)                          | [knowledge_topic](next.knowledge_topic.md) (`slug`)                             |
| [knowledge_scope](next.knowledge_scope.md) (`changed_by_user_id`)                               | [app_user](next.app_user.md) (`id`)                                             |
| [knowledge_scope](next.knowledge_scope.md) (`changed_for_user_id`)                              | [app_user](next.app_user.md) (`id`)                                             |
| [knowledge_scope](next.knowledge_scope.md) (`deal_id`)                                          | [deal](next.deal.md) (`id`)                                                     |
| [knowledge_scope](next.knowledge_scope.md) (`deal_kind`)                                        | [deal_kind](next.deal_kind.md) (`slug`)                                         |
| [knowledge_scope](next.knowledge_scope.md) (`changed_by_job`)                                   | [job](next.job.md) (`slug`)                                                     |
| [knowledge_scope](next.knowledge_scope.md) (`item_id`, `version`)                               | [knowledge_revision](next.knowledge_revision.md) (`item_id`, `version`)         |
| [knowledge_scope](next.knowledge_scope.md) (`market_id`)                                        | [market](next.market.md) (`id`)                                                 |
| [knowledge_scope](next.knowledge_scope.md) (`market_id`, `market_city`)                         | [market_city](next.market_city.md) (`market_id`, `city`)                        |
| [knowledge_scope](next.knowledge_scope.md) (`client_party_id`, `client_role`)                   | [party_role](next.party_role.md) (`party_id`, `role`)                           |
| [knowledge_scope](next.knowledge_scope.md) (`practice_stage`)                                   | [practice_stage](next.practice_stage.md) (`slug`)                               |
| [knowledge_scope](next.knowledge_scope.md) (`practice_type`)                                    | [practice_type](next.practice_type.md) (`slug`)                                 |
| [knowledge_scope](next.knowledge_scope.md) (`todo_key`)                                         | [todo](next.todo.md) (`key`)                                                    |
| [knowledge_scope](next.knowledge_scope.md) (`workflow_id`)                                      | [workflow](next.workflow.md) (`id`)                                             |
| [knowledge_source](next.knowledge_source.md) (`activity_id`)                                    | [activity](next.activity.md) (`id`)                                             |
| [knowledge_source](next.knowledge_source.md) (`changed_by_user_id`)                             | [app_user](next.app_user.md) (`id`)                                             |
| [knowledge_source](next.knowledge_source.md) (`changed_for_user_id`)                            | [app_user](next.app_user.md) (`id`)                                             |
| [knowledge_source](next.knowledge_source.md) (`deal_id`)                                        | [deal](next.deal.md) (`id`)                                                     |
| [knowledge_source](next.knowledge_source.md) (`document_id`)                                    | [document](next.document.md) (`id`)                                             |
| [knowledge_source](next.knowledge_source.md) (`changed_by_job`)                                 | [job](next.job.md) (`slug`)                                                     |
| [knowledge_source](next.knowledge_source.md) (`item_id`, `version`)                             | [knowledge_revision](next.knowledge_revision.md) (`item_id`, `version`)         |
| [knowledge_topic](next.knowledge_topic.md) (`changed_by_user_id`)                               | [app_user](next.app_user.md) (`id`)                                             |
| [knowledge_topic](next.knowledge_topic.md) (`changed_for_user_id`)                              | [app_user](next.app_user.md) (`id`)                                             |
| [knowledge_topic](next.knowledge_topic.md) (`changed_by_job`)                                   | [job](next.job.md) (`slug`)                                                     |
| [party_role](next.party_role.md) (`practice_stage`)                                             | [practice_stage](next.practice_stage.md) (`slug`)                               |
| [playbook_override](next.playbook_override.md) (`item_id`, `version`)                           | [knowledge_revision](next.knowledge_revision.md) (`item_id`, `version`)         |
| [playbook_snapshot_revision](next.playbook_snapshot_revision.md) (`item_id`, `version`)         | [knowledge_revision](next.knowledge_revision.md) (`item_id`, `version`)         |
| [playbook_step](next.playbook_step.md) (`workflow_id`, `version`)                               | [knowledge_revision](next.knowledge_revision.md) (`item_id`, `version`)         |
| [practice_stage](next.practice_stage.md) (`changed_by_user_id`)                                 | [app_user](next.app_user.md) (`id`)                                             |
| [practice_stage](next.practice_stage.md) (`changed_for_user_id`)                                | [app_user](next.app_user.md) (`id`)                                             |
| [practice_stage](next.practice_stage.md) (`changed_by_job`)                                     | [job](next.job.md) (`slug`)                                                     |
| [save_receipt](next.save_receipt.md) (`knowledge_item_id`)                                      | [knowledge_item](next.knowledge_item.md) (`id`)                                 |
| [workflow](next.workflow.md) (`id`)                                                             | [knowledge_item](next.knowledge_item.md) (`id`)                                 |

## Connects to

Numbers count foreign keys between the two areas.

[Activity](viewpoint-activity.md) (1) · [Changes and preferences](viewpoint-changes-preferences.md) (1) · [Clients](viewpoint-clients.md) (1) · [Deals](viewpoint-deals.md) (3) · [Doc](viewpoint-doc.md) (1) · [Documents](viewpoint-documents.md) (1) · [Home and calendar](viewpoint-home-calendar.md) (1) · [Relationships](viewpoint-relationships.md) (2) · [Users and jobs](viewpoint-users-jobs.md) (23) · [Vendors and territories](viewpoint-vendors-territories.md) (3) · [Workflows](viewpoint-workflows.md) (6)

## Tables

- [Knowledge import reconciliation](next.knowledge_import_reconciliation.md)
- [Knowledge item](next.knowledge_item.md)
- [Knowledge revision](next.knowledge_revision.md)
- [Knowledge revision topic](next.knowledge_revision_topic.md)
- [Knowledge scope](next.knowledge_scope.md)
- [Knowledge source](next.knowledge_source.md)
- [Knowledge topic](next.knowledge_topic.md)
- [Practice stage](next.practice_stage.md)
