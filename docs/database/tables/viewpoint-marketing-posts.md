# Marketing posts

Each line shows a connection. The foreign keys below name the exact columns.

### Post

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Post"]
  n0["Marketing categories (area)"]
  center --- n0
  n1["Marketing review (area)"]
  center --- n1
  n2["Paid ads (area)"]
  center --- n2
  n3["Post media"]
  center --- n3
  n4["Property (area)"]
  center --- n4
  n5["Social accounts (area)"]
  center --- n5
  n6["Users and jobs (area)"]
  center --- n6
```

### Post media

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Post media"]
  n0["Documents (area)"]
  center --- n0
  n1["Marketing review (area)"]
  center --- n1
  n2["Post"]
  center --- n2
  n3["Users and jobs (area)"]
  center --- n3
```

## Foreign keys

| From table and columns                       | To table and columns                   |
| -------------------------------------------- | -------------------------------------- |
| ad (`post_id`, `post_platform`)              | post (`id`, `platform`)                |
| marketing_attribution (`post_id`)            | post (`id`)                            |
| measurement (`post_id`, `platform`)          | post (`id`, `platform`)                |
| post (`changed_by_user_id`)                  | app_user (`id`)                        |
| post (`changed_for_user_id`)                 | app_user (`id`)                        |
| post (`design_template_id`)                  | design_template (`id`)                 |
| post (`idea_id`)                             | idea (`id`)                            |
| post (`changed_by_job`)                      | job (`slug`)                           |
| post (`platform`, `format`)                  | platform_format (`platform`, `format`) |
| post (`social_account_id`, `platform`)       | social_account (`id`, `platform`)      |
| post_media (`changed_by_user_id`)            | app_user (`id`)                        |
| post_media (`changed_for_user_id`)           | app_user (`id`)                        |
| post_media (`document_id`, `content_type`)   | document (`id`, `content_type`)        |
| post_media (`changed_by_job`)                | job (`slug`)                           |
| post_media (`post_id`, `format`)             | post (`id`, `format`)                  |
| post_review (`post_id`)                      | post (`id`)                            |
| post_text (`post_id`)                        | post (`id`)                            |
| post_visual_revision (`post_id`, `position`) | post_media (`post_id`, `position`)     |
| tracked_link (`post_id`)                     | post (`id`)                            |

## Connects to

Numbers count foreign keys between the two areas.

[Documents](viewpoint-documents.md) (1) · [Marketing categories](viewpoint-marketing-categories.md) (3) · [Marketing review](viewpoint-marketing-review.md) (5) · [Paid ads](viewpoint-paid-ads.md) (1) · [Property](viewpoint-property.md) (1) · [Social accounts](viewpoint-social-accounts.md) (1) · [Users and jobs](viewpoint-users-jobs.md) (6)

## Tables

- post
- post_media
