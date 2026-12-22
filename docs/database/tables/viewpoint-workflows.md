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

| From table and columns                                      | To table and columns                                 |
| ----------------------------------------------------------- | ---------------------------------------------------- |
| call_purpose (`todo_key`)                                   | todo (`key`)                                         |
| company_document_template (`todo_key`)                      | todo (`key`)                                         |
| deal_plan_date (`todo`)                                     | todo (`key`)                                         |
| deal_todo_mail_proof (`deal_id`, `todo_key`)                | deal_todo_progress (`deal_id`, `todo_key`)           |
| deal_todo_mail_proof (`activity_id`)                        | email (`activity_id`)                                |
| deal_todo_mail_proof (`workflow_id`, `version`, `todo_key`) | playbook_step (`workflow_id`, `version`, `todo_key`) |
| deal_todo_progress (`changed_by_user_id`)                   | app_user (`id`)                                      |
| deal_todo_progress (`changed_for_user_id`)                  | app_user (`id`)                                      |
| deal_todo_progress (`deal_id`)                              | deal (`id`)                                          |
| deal_todo_progress (`changed_by_job`)                       | job (`slug`)                                         |
| deal_todo_progress (`todo_key`)                             | todo (`key`)                                         |
| doc_handled_playbook_step (`deal_id`, `todo_key`)           | deal_todo_progress (`deal_id`, `todo_key`)           |
| doc_handled_playbook_step (`todo_key`)                      | todo (`key`)                                         |
| knowledge_scope (`todo_key`)                                | todo (`key`)                                         |
| knowledge_scope (`workflow_id`)                             | workflow (`id`)                                      |
| playbook_completion (`changed_by_user_id`)                  | app_user (`id`)                                      |
| playbook_completion (`changed_for_user_id`)                 | app_user (`id`)                                      |
| playbook_completion (`deal_id`, `todo_key`)                 | deal_todo_progress (`deal_id`, `todo_key`)           |
| playbook_completion (`changed_by_job`)                      | job (`slug`)                                         |
| playbook_completion (`workflow_id`, `version`, `todo_key`)  | playbook_step (`workflow_id`, `version`, `todo_key`) |
| playbook_override (`changed_by_user_id`)                    | app_user (`id`)                                      |
| playbook_override (`changed_for_user_id`)                   | app_user (`id`)                                      |
| playbook_override (`deal_id`)                               | deal (`id`)                                          |
| playbook_override (`changed_by_job`)                        | job (`slug`)                                         |
| playbook_override (`item_id`, `version`)                    | knowledge_revision (`item_id`, `version`)            |
| playbook_override (`client_party_id`, `client_role`)        | party_role (`party_id`, `role`)                      |
| playbook_override (`todo_key`)                              | todo (`key`)                                         |
| playbook_snapshot (`prepared_by_user_id`)                   | app_user (`id`)                                      |
| playbook_snapshot (`released_by_user_id`)                   | app_user (`id`)                                      |
| playbook_snapshot (`deal_id`)                               | deal (`id`)                                          |
| playbook_snapshot_revision (`item_id`, `version`)           | knowledge_revision (`item_id`, `version`)            |
| playbook_snapshot_revision (`snapshot_id`)                  | playbook_snapshot (`id`)                             |
| playbook_step (`changed_by_user_id`)                        | app_user (`id`)                                      |
| playbook_step (`changed_for_user_id`)                       | app_user (`id`)                                      |
| playbook_step (`changed_by_job`)                            | job (`slug`)                                         |
| playbook_step (`workflow_id`, `version`)                    | knowledge_revision (`item_id`, `version`)            |
| playbook_step (`phase`)                                     | phase (`slug`)                                       |
| playbook_step (`todo_key`)                                  | todo (`key`)                                         |
| playbook_step (`workflow_id`)                               | workflow (`id`)                                      |
| proposal (`todo_key`)                                       | todo (`key`)                                         |
| todo (`changed_by_user_id`)                                 | app_user (`id`)                                      |
| todo (`changed_for_user_id`)                                | app_user (`id`)                                      |
| todo (`changed_by_job`)                                     | job (`slug`)                                         |
| typical_length (`todo`)                                     | todo (`key`)                                         |
| workflow (`changed_by_user_id`)                             | app_user (`id`)                                      |
| workflow (`changed_for_user_id`)                            | app_user (`id`)                                      |
| workflow (`deal_kind`)                                      | deal_kind (`slug`)                                   |
| workflow (`changed_by_job`)                                 | job (`slug`)                                         |
| workflow (`id`)                                             | knowledge_item (`id`)                                |

## Connects to

Numbers count foreign keys between the two areas.

[Activity](viewpoint-activity.md) (1) · [Deals](viewpoint-deals.md) (7) · [Doc](viewpoint-doc.md) (2) · [Email](viewpoint-email.md) (1) · [Knowledge](viewpoint-knowledge.md) (7) · [Offers](viewpoint-offers.md) (1) · [Relationships](viewpoint-relationships.md) (1) · [Users and jobs](viewpoint-users-jobs.md) (20)

## Tables

- deal_todo_mail_proof
- deal_todo_progress
- playbook_completion
- playbook_override
- playbook_snapshot
- playbook_snapshot_revision
- playbook_step
- todo
- workflow
- workflow_suggestion
