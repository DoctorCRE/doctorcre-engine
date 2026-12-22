# Marketing review

Each line shows a connection. The foreign keys below name the exact columns.

### Idea scope

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Idea scope"]
  n0["Clients (area)"]
  center --- n0
  n1["Knowledge (area)"]
  center --- n1
  n2["Marketing categories (area)"]
  center --- n2
  n3["Vendors and territories (area)"]
  center --- n3
```

### Idea source

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Idea source"]
  n0["Knowledge (area)"]
  center --- n0
  n1["Marketing categories (area)"]
  center --- n1
```

### Metric sync

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Metric sync"]
  n0["People (area)"]
  center --- n0
```

### Tracked link

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Tracked link"]
  n0["Inquiry offer"]
  center --- n0
  n1["Inquiry page view"]
  center --- n1
  n2["Link click"]
  center --- n2
  n3["Marketing attribution"]
  center --- n3
  n4["Marketing inquiry"]
  center --- n4
  n5["Marketing posts (area)"]
  center --- n5
  n6["Paid ads (area)"]
  center --- n6
```

### Link click

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Link click"]
  n0["Tracked link"]
  center --- n0
```

### Inquiry page view

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Inquiry page view"]
  n0["Tracked link"]
  center --- n0
```

### Marketing attribution

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Marketing attribution"]
  n0["Marketing posts (area)"]
  center --- n0
  n1["People (area)"]
  center --- n1
  n2["Tracked link"]
  center --- n2
```

### Inquiry offer

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Inquiry offer"]
  n0["Tracked link"]
  center --- n0
```

### Marketing inquiry

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Marketing inquiry"]
  n0["Marketing inquiry response"]
  center --- n0
  n1["Marketing inquiry seen"]
  center --- n1
  n2["People (area)"]
  center --- n2
  n3["Tracked link"]
  center --- n3
```

### Marketing inquiry response

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Marketing inquiry response"]
  n0["Marketing inquiry"]
  center --- n0
  center --- center
  n2["Users and jobs (area)"]
  center --- n2
```

### Marketing inquiry seen

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Marketing inquiry seen"]
  n0["Marketing inquiry"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Platform metric

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Platform metric"]
  n0["Property (area)"]
  center --- n0
```

### Post handoff

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Post handoff"]
  n0["Post text"]
  center --- n0
```

### Post quality check

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Post quality check"]
  n0["Post text"]
  center --- n0
```

### Post review

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Post review"]
  n0["Marketing posts (area)"]
  center --- n0
  n1["Post text"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Post text

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Post text"]
  n0["Marketing posts (area)"]
  center --- n0
  n1["Paid ads (area)"]
  center --- n1
  n2["Post handoff"]
  center --- n2
  n3["Post quality check"]
  center --- n3
  n4["Post review"]
  center --- n4
  center --- center
  n6["Users and jobs (area)"]
  center --- n6
```

### Post visual revision

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Post visual revision"]
  n0["Documents (area)"]
  center --- n0
  n1["Marketing posts (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Rotation rule

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Rotation rule"]
```

## Foreign keys

| From table and columns                                                      | To table and columns                                                  |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| ad_version (`post_id`, `text_version`)                                      | post_text (`post_id`, `version`)                                      |
| idea_scope (`idea_id`)                                                      | idea (`id`)                                                           |
| idea_scope (`market_id`)                                                    | market (`id`)                                                         |
| idea_scope (`practice_stage`)                                               | practice_stage (`slug`)                                               |
| idea_scope (`practice_type`)                                                | practice_type (`slug`)                                                |
| idea_source (`idea_id`)                                                     | idea (`id`)                                                           |
| idea_source (`item_id`)                                                     | knowledge_item (`id`)                                                 |
| inquiry_page_view (`link_code`)                                             | tracked_link (`code`)                                                 |
| link_click (`code`)                                                         | tracked_link (`code`)                                                 |
| marketing_attribution (`party_id`)                                          | party (`id`)                                                          |
| marketing_attribution (`post_id`)                                           | post (`id`)                                                           |
| marketing_attribution (`link_code`, `post_id`)                              | tracked_link (`code`, `post_id`)                                      |
| marketing_inquiry (`party_id`)                                              | party (`id`)                                                          |
| marketing_inquiry (`link_code`, `offer`)                                    | tracked_link (`code`, `offer`)                                        |
| marketing_inquiry (`link_code`, `post_id`)                                  | tracked_link (`code`, `post_id`)                                      |
| marketing_inquiry_response (`responder_id`)                                 | app_user (`id`)                                                       |
| marketing_inquiry_response (`inquiry_id`)                                   | marketing_inquiry (`id`)                                              |
| marketing_inquiry_response (`inquiry_id`, `responder_id`, `first_revision`) | marketing_inquiry_response (`inquiry_id`, `responder_id`, `revision`) |
| marketing_inquiry_seen (`seen_by_user_id`)                                  | app_user (`id`)                                                       |
| marketing_inquiry_seen (`inquiry_id`)                                       | marketing_inquiry (`id`)                                              |
| measurement (`platform`, `metric`)                                          | platform_metric (`platform`, `metric`)                                |
| metric_sync (`owner_party_id`)                                              | party (`id`)                                                          |
| post_handoff (`post_id`, `text_version`)                                    | post_text (`post_id`, `version`)                                      |
| post_quality_check (`post_id`, `text_version`)                              | post_text (`post_id`, `version`)                                      |
| post_review (`changed_by_user_id`)                                          | app_user (`id`)                                                       |
| post_review (`changed_for_user_id`)                                         | app_user (`id`)                                                       |
| post_review (`changed_by_job`)                                              | job (`slug`)                                                          |
| post_review (`post_id`)                                                     | post (`id`)                                                           |
| post_review (`post_id`, `text_version`)                                     | post_text (`post_id`, `version`)                                      |
| post_text (`changed_by_user_id`)                                            | app_user (`id`)                                                       |
| post_text (`changed_for_user_id`)                                           | app_user (`id`)                                                       |
| post_text (`changed_by_job`)                                                | job (`slug`)                                                          |
| post_text (`post_id`)                                                       | post (`id`)                                                           |
| post_text (`post_id`, `previous_version`)                                   | post_text (`post_id`, `version`)                                      |
| post_visual_revision (`changed_by_user_id`)                                 | app_user (`id`)                                                       |
| post_visual_revision (`changed_for_user_id`)                                | app_user (`id`)                                                       |
| post_visual_revision (`requested_by_user_id`)                               | app_user (`id`)                                                       |
| post_visual_revision (`document_id`)                                        | document (`id`)                                                       |
| post_visual_revision (`replaced_document_id`)                               | document (`id`)                                                       |
| post_visual_revision (`changed_by_job`)                                     | job (`slug`)                                                          |
| post_visual_revision (`post_id`, `position`)                                | post_media (`post_id`, `position`)                                    |
| tracked_link (`ad_id`, `post_id`)                                           | ad (`id`, `post_id`)                                                  |
| tracked_link (`offer`)                                                      | inquiry_offer (`slug`)                                                |
| tracked_link (`post_id`)                                                    | post (`id`)                                                           |

## Connects to

Numbers count foreign keys between the two areas.

[Clients](viewpoint-clients.md) (1) · [Documents](viewpoint-documents.md) (2) · [Knowledge](viewpoint-knowledge.md) (2) · [Marketing categories](viewpoint-marketing-categories.md) (2) · [Marketing posts](viewpoint-marketing-posts.md) (5) · [Paid ads](viewpoint-paid-ads.md) (2) · [People](viewpoint-people.md) (3) · [Property](viewpoint-property.md) (1) · [Users and jobs](viewpoint-users-jobs.md) (12) · [Vendors and territories](viewpoint-vendors-territories.md) (1)

## Tables

- idea_scope
- idea_source
- metric_sync
- tracked_link
- link_click
- inquiry_page_view
- marketing_attribution
- inquiry_offer
- marketing_inquiry
- marketing_inquiry_response
- marketing_inquiry_seen
- platform_metric
- post_handoff
- post_quality_check
- post_review
- post_text
- post_visual_revision
- rotation_rule
