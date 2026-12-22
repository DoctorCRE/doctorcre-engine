# Marketing categories

Each line shows a connection. The foreign keys below name the exact columns.

### Design template

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Design template"]
  n0["Documents (area)"]
  center --- n0
  n1["Marketing posts (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Idea

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Idea"]
  center --- center
  n1["Marketing posts (area)"]
  center --- n1
  n2["Marketing review (area)"]
  center --- n2
  n3["Users and jobs (area)"]
  center --- n3
```

### Platform format

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Platform format"]
  n0["Marketing posts (area)"]
  center --- n0
```

## Foreign keys

| From table and columns                  | To table and columns                   |
| --------------------------------------- | -------------------------------------- |
| design_template (`changed_by_user_id`)  | app_user (`id`)                        |
| design_template (`changed_for_user_id`) | app_user (`id`)                        |
| design_template (`document_id`)         | document (`id`)                        |
| design_template (`changed_by_job`)      | job (`slug`)                           |
| idea (`changed_by_user_id`)             | app_user (`id`)                        |
| idea (`changed_for_user_id`)            | app_user (`id`)                        |
| idea (`builds_on_idea_id`)              | idea (`id`)                            |
| idea (`changed_by_job`)                 | job (`slug`)                           |
| idea_scope (`idea_id`)                  | idea (`id`)                            |
| idea_source (`idea_id`)                 | idea (`id`)                            |
| post (`design_template_id`)             | design_template (`id`)                 |
| post (`idea_id`)                        | idea (`id`)                            |
| post (`platform`, `format`)             | platform_format (`platform`, `format`) |

## Connects to

Numbers count foreign keys between the two areas.

[Documents](viewpoint-documents.md) (1) · [Marketing posts](viewpoint-marketing-posts.md) (3) · [Marketing review](viewpoint-marketing-review.md) (2) · [Users and jobs](viewpoint-users-jobs.md) (6)

## Tables

- design_template
- idea
- platform_format
