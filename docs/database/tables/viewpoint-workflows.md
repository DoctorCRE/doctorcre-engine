# Workflows

Each line shows a connection. The foreign keys below name the exact columns.

### Deal todo mail proof

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal todo mail proof"]
  n0["Deal todo progress"]
  center --- n0
  n1["Email (area)"]
  center --- n1
  n2["Playbook step"]
  center --- n2
```

### Deal todo progress

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal todo progress"]
  n0["Deal todo mail proof"]
  center --- n0
  n1["Deals (area)"]
  center --- n1
  n2["Doc (area)"]
  center --- n2
  n3["Playbook completion"]
  center --- n3
  n4["Todo"]
  center --- n4
  n5["Users and jobs (area)"]
  center --- n5
```

### Playbook completion

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Playbook completion"]
  n0["Deal todo progress"]
  center --- n0
  n1["Playbook step"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Playbook override

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Playbook override"]
  n0["Deals (area)"]
  center --- n0
  n1["Knowledge (area)"]
  center --- n1
  n2["Relationships (area)"]
  center --- n2
  n3["Todo"]
  center --- n3
  n4["Users and jobs (area)"]
  center --- n4
```

### Playbook snapshot

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Playbook snapshot"]
  n0["Deals (area)"]
  center --- n0
  n1["Playbook snapshot revision"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Playbook snapshot revision

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Playbook snapshot revision"]
  n0["Knowledge (area)"]
  center --- n0
  n1["Playbook snapshot"]
  center --- n1
```

### Playbook step

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Playbook step"]
  n0["Deal todo mail proof"]
  center --- n0
  n1["Deals (area)"]
  center --- n1
  n2["Knowledge (area)"]
  center --- n2
  n3["Playbook completion"]
  center --- n3
  n4["Todo"]
  center --- n4
  n5["Users and jobs (area)"]
  center --- n5
  n6["Workflow"]
  center --- n6
```

### Todo

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Todo"]
  n0["Activity (area)"]
  center --- n0
  n1["Deal todo progress"]
  center --- n1
  n2["Deals (area)"]
  center --- n2
  n3["Doc (area)"]
  center --- n3
  n4["Knowledge (area)"]
  center --- n4
  n5["Offers (area)"]
  center --- n5
  n6["Playbook override"]
  center --- n6
  n7["Playbook step"]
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
  center["Todo"]
  n0["Users and jobs (area)"]
  center --- n0
```

### Workflow

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Workflow"]
  n0["Deals (area)"]
  center --- n0
  n1["Knowledge (area)"]
  center --- n1
  n2["Playbook step"]
  center --- n2
  n3["Users and jobs (area)"]
  center --- n3
```

### Workflow suggestion

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Workflow suggestion"]
```

## Foreign keys

| From table and columns                                                                      | To table and columns                                                          |
| ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| [call_purpose](next.call_purpose.md) (`todo_key`)                                           | [todo](next.todo.md) (`key`)                                                  |
| [company_document_template](next.company_document_template.md) (`todo_key`)                 | [todo](next.todo.md) (`key`)                                                  |
| [deal_plan_date](next.deal_plan_date.md) (`todo`)                                           | [todo](next.todo.md) (`key`)                                                  |
| [deal_todo_mail_proof](next.deal_todo_mail_proof.md) (`deal_id`, `todo_key`)                | [deal_todo_progress](next.deal_todo_progress.md) (`deal_id`, `todo_key`)      |
| [deal_todo_mail_proof](next.deal_todo_mail_proof.md) (`activity_id`)                        | [email](next.email.md) (`activity_id`)                                        |
| [deal_todo_mail_proof](next.deal_todo_mail_proof.md) (`workflow_id`, `version`, `todo_key`) | [playbook_step](next.playbook_step.md) (`workflow_id`, `version`, `todo_key`) |
| [deal_todo_progress](next.deal_todo_progress.md) (`changed_by_user_id`)                     | [app_user](next.app_user.md) (`id`)                                           |
| [deal_todo_progress](next.deal_todo_progress.md) (`changed_for_user_id`)                    | [app_user](next.app_user.md) (`id`)                                           |
| [deal_todo_progress](next.deal_todo_progress.md) (`deal_id`)                                | [deal](next.deal.md) (`id`)                                                   |
| [deal_todo_progress](next.deal_todo_progress.md) (`changed_by_job`)                         | [job](next.job.md) (`slug`)                                                   |
| [deal_todo_progress](next.deal_todo_progress.md) (`todo_key`)                               | [todo](next.todo.md) (`key`)                                                  |
| [doc_handled_playbook_step](next.doc_handled_playbook_step.md) (`deal_id`, `todo_key`)      | [deal_todo_progress](next.deal_todo_progress.md) (`deal_id`, `todo_key`)      |
| [doc_handled_playbook_step](next.doc_handled_playbook_step.md) (`todo_key`)                 | [todo](next.todo.md) (`key`)                                                  |
| [knowledge_scope](next.knowledge_scope.md) (`todo_key`)                                     | [todo](next.todo.md) (`key`)                                                  |
| [knowledge_scope](next.knowledge_scope.md) (`workflow_id`)                                  | [workflow](next.workflow.md) (`id`)                                           |
| [playbook_completion](next.playbook_completion.md) (`changed_by_user_id`)                   | [app_user](next.app_user.md) (`id`)                                           |
| [playbook_completion](next.playbook_completion.md) (`changed_for_user_id`)                  | [app_user](next.app_user.md) (`id`)                                           |
| [playbook_completion](next.playbook_completion.md) (`deal_id`, `todo_key`)                  | [deal_todo_progress](next.deal_todo_progress.md) (`deal_id`, `todo_key`)      |
| [playbook_completion](next.playbook_completion.md) (`changed_by_job`)                       | [job](next.job.md) (`slug`)                                                   |
| [playbook_completion](next.playbook_completion.md) (`workflow_id`, `version`, `todo_key`)   | [playbook_step](next.playbook_step.md) (`workflow_id`, `version`, `todo_key`) |
| [playbook_override](next.playbook_override.md) (`changed_by_user_id`)                       | [app_user](next.app_user.md) (`id`)                                           |
| [playbook_override](next.playbook_override.md) (`changed_for_user_id`)                      | [app_user](next.app_user.md) (`id`)                                           |
| [playbook_override](next.playbook_override.md) (`deal_id`)                                  | [deal](next.deal.md) (`id`)                                                   |
| [playbook_override](next.playbook_override.md) (`changed_by_job`)                           | [job](next.job.md) (`slug`)                                                   |
| [playbook_override](next.playbook_override.md) (`item_id`, `version`)                       | [knowledge_revision](next.knowledge_revision.md) (`item_id`, `version`)       |
| [playbook_override](next.playbook_override.md) (`client_party_id`, `client_role`)           | [party_role](next.party_role.md) (`party_id`, `role`)                         |
| [playbook_override](next.playbook_override.md) (`todo_key`)                                 | [todo](next.todo.md) (`key`)                                                  |
| [playbook_snapshot](next.playbook_snapshot.md) (`prepared_by_user_id`)                      | [app_user](next.app_user.md) (`id`)                                           |
| [playbook_snapshot](next.playbook_snapshot.md) (`released_by_user_id`)                      | [app_user](next.app_user.md) (`id`)                                           |
| [playbook_snapshot](next.playbook_snapshot.md) (`deal_id`)                                  | [deal](next.deal.md) (`id`)                                                   |
| [playbook_snapshot_revision](next.playbook_snapshot_revision.md) (`item_id`, `version`)     | [knowledge_revision](next.knowledge_revision.md) (`item_id`, `version`)       |
| [playbook_snapshot_revision](next.playbook_snapshot_revision.md) (`snapshot_id`)            | [playbook_snapshot](next.playbook_snapshot.md) (`id`)                         |
| [playbook_step](next.playbook_step.md) (`changed_by_user_id`)                               | [app_user](next.app_user.md) (`id`)                                           |
| [playbook_step](next.playbook_step.md) (`changed_for_user_id`)                              | [app_user](next.app_user.md) (`id`)                                           |
| [playbook_step](next.playbook_step.md) (`changed_by_job`)                                   | [job](next.job.md) (`slug`)                                                   |
| [playbook_step](next.playbook_step.md) (`workflow_id`, `version`)                           | [knowledge_revision](next.knowledge_revision.md) (`item_id`, `version`)       |
| [playbook_step](next.playbook_step.md) (`phase`)                                            | [phase](next.phase.md) (`slug`)                                               |
| [playbook_step](next.playbook_step.md) (`todo_key`)                                         | [todo](next.todo.md) (`key`)                                                  |
| [playbook_step](next.playbook_step.md) (`workflow_id`)                                      | [workflow](next.workflow.md) (`id`)                                           |
| [proposal](next.proposal.md) (`todo_key`)                                                   | [todo](next.todo.md) (`key`)                                                  |
| [todo](next.todo.md) (`changed_by_user_id`)                                                 | [app_user](next.app_user.md) (`id`)                                           |
| [todo](next.todo.md) (`changed_for_user_id`)                                                | [app_user](next.app_user.md) (`id`)                                           |
| [todo](next.todo.md) (`changed_by_job`)                                                     | [job](next.job.md) (`slug`)                                                   |
| [typical_length](next.typical_length.md) (`todo`)                                           | [todo](next.todo.md) (`key`)                                                  |
| [workflow](next.workflow.md) (`changed_by_user_id`)                                         | [app_user](next.app_user.md) (`id`)                                           |
| [workflow](next.workflow.md) (`changed_for_user_id`)                                        | [app_user](next.app_user.md) (`id`)                                           |
| [workflow](next.workflow.md) (`deal_kind`)                                                  | [deal_kind](next.deal_kind.md) (`slug`)                                       |
| [workflow](next.workflow.md) (`changed_by_job`)                                             | [job](next.job.md) (`slug`)                                                   |
| [workflow](next.workflow.md) (`id`)                                                         | [knowledge_item](next.knowledge_item.md) (`id`)                               |

## Connects to

Numbers count foreign keys between the two areas.

[Activity](viewpoint-activity.md) (1) · [Deals](viewpoint-deals.md) (7) · [Doc](viewpoint-doc.md) (2) · [Email](viewpoint-email.md) (1) · [Knowledge](viewpoint-knowledge.md) (7) · [Offers](viewpoint-offers.md) (1) · [Relationships](viewpoint-relationships.md) (1) · [Users and jobs](viewpoint-users-jobs.md) (20)

## Tables

- [Deal todo mail proof](next.deal_todo_mail_proof.md)
- [Deal todo progress](next.deal_todo_progress.md)
- [Playbook completion](next.playbook_completion.md)
- [Playbook override](next.playbook_override.md)
- [Playbook snapshot](next.playbook_snapshot.md)
- [Playbook snapshot revision](next.playbook_snapshot_revision.md)
- [Playbook step](next.playbook_step.md)
- [Todo](next.todo.md)
- [Workflow](next.workflow.md)
- [Workflow suggestion](next.workflow_suggestion.md)
