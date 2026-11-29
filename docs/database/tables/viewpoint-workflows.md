# Workflows

Each line shows a connection. The foreign keys below name the exact columns.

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
  n0["Deals (area)"]
  center --- n0
  n1["Knowledge (area)"]
  center --- n1
  n2["Todo"]
  center --- n2
  n3["Users and jobs (area)"]
  center --- n3
  n4["Workflow"]
  center --- n4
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
  n0["Deals (area)"]
  center --- n0
  n1["Knowledge (area)"]
  center --- n1
  n2["Offers (area)"]
  center --- n2
  n3["Playbook step"]
  center --- n3
  n4["Users and jobs (area)"]
  center --- n4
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

## Foreign keys

| From table and columns                                            | To table and columns                                                    |
| ----------------------------------------------------------------- | ----------------------------------------------------------------------- |
| [deal_plan_date](next.deal_plan_date.md) (`todo`)                 | [todo](next.todo.md) (`key`)                                            |
| [knowledge_scope](next.knowledge_scope.md) (`todo_key`)           | [todo](next.todo.md) (`key`)                                            |
| [knowledge_scope](next.knowledge_scope.md) (`workflow_id`)        | [workflow](next.workflow.md) (`id`)                                     |
| [playbook_step](next.playbook_step.md) (`changed_by_user_id`)     | [app_user](next.app_user.md) (`id`)                                     |
| [playbook_step](next.playbook_step.md) (`changed_for_user_id`)    | [app_user](next.app_user.md) (`id`)                                     |
| [playbook_step](next.playbook_step.md) (`changed_by_job`)         | [job](next.job.md) (`slug`)                                             |
| [playbook_step](next.playbook_step.md) (`workflow_id`, `version`) | [knowledge_revision](next.knowledge_revision.md) (`item_id`, `version`) |
| [playbook_step](next.playbook_step.md) (`phase`)                  | [phase](next.phase.md) (`slug`)                                         |
| [playbook_step](next.playbook_step.md) (`todo_key`)               | [todo](next.todo.md) (`key`)                                            |
| [playbook_step](next.playbook_step.md) (`workflow_id`)            | [workflow](next.workflow.md) (`id`)                                     |
| [proposal](next.proposal.md) (`todo_key`)                         | [todo](next.todo.md) (`key`)                                            |
| [todo](next.todo.md) (`changed_by_user_id`)                       | [app_user](next.app_user.md) (`id`)                                     |
| [todo](next.todo.md) (`changed_for_user_id`)                      | [app_user](next.app_user.md) (`id`)                                     |
| [todo](next.todo.md) (`changed_by_job`)                           | [job](next.job.md) (`slug`)                                             |
| [typical_length](next.typical_length.md) (`todo`)                 | [todo](next.todo.md) (`key`)                                            |
| [workflow](next.workflow.md) (`changed_by_user_id`)               | [app_user](next.app_user.md) (`id`)                                     |
| [workflow](next.workflow.md) (`changed_for_user_id`)              | [app_user](next.app_user.md) (`id`)                                     |
| [workflow](next.workflow.md) (`deal_kind`)                        | [deal_kind](next.deal_kind.md) (`slug`)                                 |
| [workflow](next.workflow.md) (`changed_by_job`)                   | [job](next.job.md) (`slug`)                                             |
| [workflow](next.workflow.md) (`id`)                               | [knowledge_item](next.knowledge_item.md) (`id`)                         |

## Connects to

Numbers count foreign keys between the two areas.

[Deals](viewpoint-deals.md) (4) · [Knowledge](viewpoint-knowledge.md) (4) · [Offers](viewpoint-offers.md) (1) · [Users and jobs](viewpoint-users-jobs.md) (9)

## Tables

- [Playbook step](next.playbook_step.md)
- [Todo](next.todo.md)
- [Workflow](next.workflow.md)
