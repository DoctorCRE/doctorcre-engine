# Paid ads

Each line shows a connection. The foreign keys below name the exact columns.

### Ad

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Ad"]
  n0["Ad approval"]
  center --- n0
  n1["Ad control"]
  center --- n1
  n2["Ad handoff"]
  center --- n2
  n3["Ad spend reading"]
  center --- n3
  n4["Ad version"]
  center --- n4
  n5["Marketing posts (area)"]
  center --- n5
  n6["Marketing review (area)"]
  center --- n6
  n7["Users and jobs (area)"]
  center --- n7
```

### Ad version

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Ad version"]
  n0["Ad"]
  center --- n0
  n1["Ad approval"]
  center --- n1
  center --- center
  n3["Marketing review (area)"]
  center --- n3
  n4["Users and jobs (area)"]
  center --- n4
```

### Ad approval

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Ad approval"]
  n0["Ad"]
  center --- n0
  n1["Ad version"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Ad handoff

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Ad handoff"]
  n0["Ad"]
  center --- n0
```

### Ad control

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Ad control"]
  n0["Ad"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Ad spend ceiling

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Ad spend ceiling"]
```

### Ad spend reading

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Ad spend reading"]
  n0["Ad"]
  center --- n0
```

## Foreign keys

| From table and columns                                    | To table and columns                  |
| --------------------------------------------------------- | ------------------------------------- |
| ad (`created_by_user_id`)                                 | app_user (`id`)                       |
| ad (`post_id`, `post_platform`)                           | post (`id`, `platform`)               |
| ad_approval (`ad_id`)                                     | ad (`id`)                             |
| ad_approval (`ad_id`, `version`)                          | ad_version (`ad_id`, `version`)       |
| ad_approval (`approved_by_user_id`, `by_account_partner`) | app_user (`id`, `is_account_partner`) |
| ad_control (`ad_id`)                                      | ad (`id`)                             |
| ad_control (`requested_by_user_id`)                       | app_user (`id`)                       |
| ad_handoff (`ad_id`)                                      | ad (`id`)                             |
| ad_spend_reading (`ad_id`)                                | ad (`id`)                             |
| ad_version (`ad_id`, `post_id`)                           | ad (`id`, `post_id`)                  |
| ad_version (`ad_id`, `previous_version`)                  | ad_version (`ad_id`, `version`)       |
| ad_version (`created_by_user_id`)                         | app_user (`id`)                       |
| ad_version (`post_id`, `text_version`)                    | post_text (`post_id`, `version`)      |
| tracked_link (`ad_id`, `post_id`)                         | ad (`id`, `post_id`)                  |

## Connects to

Numbers count foreign keys between the two areas.

[Marketing posts](viewpoint-marketing-posts.md) (1) · [Marketing review](viewpoint-marketing-review.md) (2) · [Users and jobs](viewpoint-users-jobs.md) (4)

## Tables

- ad
- ad_version
- ad_approval
- ad_handoff
- ad_control
- ad_spend_ceiling
- ad_spend_reading
