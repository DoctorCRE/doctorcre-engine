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

| From table and columns                                                                                            | To table and columns                                                                                        |
| ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| [ad_version](next.ad_version.md) (`post_id`, `text_version`)                                                      | [post_text](next.post_text.md) (`post_id`, `version`)                                                       |
| [idea_scope](next.idea_scope.md) (`idea_id`)                                                                      | [idea](next.idea.md) (`id`)                                                                                 |
| [idea_scope](next.idea_scope.md) (`market_id`)                                                                    | [market](next.market.md) (`id`)                                                                             |
| [idea_scope](next.idea_scope.md) (`practice_stage`)                                                               | [practice_stage](next.practice_stage.md) (`slug`)                                                           |
| [idea_scope](next.idea_scope.md) (`practice_type`)                                                                | [practice_type](next.practice_type.md) (`slug`)                                                             |
| [idea_source](next.idea_source.md) (`idea_id`)                                                                    | [idea](next.idea.md) (`id`)                                                                                 |
| [idea_source](next.idea_source.md) (`item_id`)                                                                    | [knowledge_item](next.knowledge_item.md) (`id`)                                                             |
| [inquiry_page_view](next.inquiry_page_view.md) (`link_code`)                                                      | [tracked_link](next.tracked_link.md) (`code`)                                                               |
| [link_click](next.link_click.md) (`code`)                                                                         | [tracked_link](next.tracked_link.md) (`code`)                                                               |
| [marketing_attribution](next.marketing_attribution.md) (`party_id`)                                               | [party](next.party.md) (`id`)                                                                               |
| [marketing_attribution](next.marketing_attribution.md) (`post_id`)                                                | [post](next.post.md) (`id`)                                                                                 |
| [marketing_attribution](next.marketing_attribution.md) (`link_code`, `post_id`)                                   | [tracked_link](next.tracked_link.md) (`code`, `post_id`)                                                    |
| [marketing_inquiry](next.marketing_inquiry.md) (`party_id`)                                                       | [party](next.party.md) (`id`)                                                                               |
| [marketing_inquiry](next.marketing_inquiry.md) (`link_code`, `offer`)                                             | [tracked_link](next.tracked_link.md) (`code`, `offer`)                                                      |
| [marketing_inquiry](next.marketing_inquiry.md) (`link_code`, `post_id`)                                           | [tracked_link](next.tracked_link.md) (`code`, `post_id`)                                                    |
| [marketing_inquiry_response](next.marketing_inquiry_response.md) (`responder_id`)                                 | [app_user](next.app_user.md) (`id`)                                                                         |
| [marketing_inquiry_response](next.marketing_inquiry_response.md) (`inquiry_id`)                                   | [marketing_inquiry](next.marketing_inquiry.md) (`id`)                                                       |
| [marketing_inquiry_response](next.marketing_inquiry_response.md) (`inquiry_id`, `responder_id`, `first_revision`) | [marketing_inquiry_response](next.marketing_inquiry_response.md) (`inquiry_id`, `responder_id`, `revision`) |
| [marketing_inquiry_seen](next.marketing_inquiry_seen.md) (`seen_by_user_id`)                                      | [app_user](next.app_user.md) (`id`)                                                                         |
| [marketing_inquiry_seen](next.marketing_inquiry_seen.md) (`inquiry_id`)                                           | [marketing_inquiry](next.marketing_inquiry.md) (`id`)                                                       |
| [measurement](next.measurement.md) (`platform`, `metric`)                                                         | [platform_metric](next.platform_metric.md) (`platform`, `metric`)                                           |
| [metric_sync](next.metric_sync.md) (`owner_party_id`)                                                             | [party](next.party.md) (`id`)                                                                               |
| [post_handoff](next.post_handoff.md) (`post_id`, `text_version`)                                                  | [post_text](next.post_text.md) (`post_id`, `version`)                                                       |
| [post_quality_check](next.post_quality_check.md) (`post_id`, `text_version`)                                      | [post_text](next.post_text.md) (`post_id`, `version`)                                                       |
| [post_review](next.post_review.md) (`changed_by_user_id`)                                                         | [app_user](next.app_user.md) (`id`)                                                                         |
| [post_review](next.post_review.md) (`changed_for_user_id`)                                                        | [app_user](next.app_user.md) (`id`)                                                                         |
| [post_review](next.post_review.md) (`changed_by_job`)                                                             | [job](next.job.md) (`slug`)                                                                                 |
| [post_review](next.post_review.md) (`post_id`)                                                                    | [post](next.post.md) (`id`)                                                                                 |
| [post_review](next.post_review.md) (`post_id`, `text_version`)                                                    | [post_text](next.post_text.md) (`post_id`, `version`)                                                       |
| [post_text](next.post_text.md) (`changed_by_user_id`)                                                             | [app_user](next.app_user.md) (`id`)                                                                         |
| [post_text](next.post_text.md) (`changed_for_user_id`)                                                            | [app_user](next.app_user.md) (`id`)                                                                         |
| [post_text](next.post_text.md) (`changed_by_job`)                                                                 | [job](next.job.md) (`slug`)                                                                                 |
| [post_text](next.post_text.md) (`post_id`)                                                                        | [post](next.post.md) (`id`)                                                                                 |
| [post_text](next.post_text.md) (`post_id`, `previous_version`)                                                    | [post_text](next.post_text.md) (`post_id`, `version`)                                                       |
| [post_visual_revision](next.post_visual_revision.md) (`changed_by_user_id`)                                       | [app_user](next.app_user.md) (`id`)                                                                         |
| [post_visual_revision](next.post_visual_revision.md) (`changed_for_user_id`)                                      | [app_user](next.app_user.md) (`id`)                                                                         |
| [post_visual_revision](next.post_visual_revision.md) (`requested_by_user_id`)                                     | [app_user](next.app_user.md) (`id`)                                                                         |
| [post_visual_revision](next.post_visual_revision.md) (`document_id`)                                              | [document](next.document.md) (`id`)                                                                         |
| [post_visual_revision](next.post_visual_revision.md) (`replaced_document_id`)                                     | [document](next.document.md) (`id`)                                                                         |
| [post_visual_revision](next.post_visual_revision.md) (`changed_by_job`)                                           | [job](next.job.md) (`slug`)                                                                                 |
| [post_visual_revision](next.post_visual_revision.md) (`post_id`, `position`)                                      | [post_media](next.post_media.md) (`post_id`, `position`)                                                    |
| [tracked_link](next.tracked_link.md) (`ad_id`, `post_id`)                                                         | [ad](next.ad.md) (`id`, `post_id`)                                                                          |
| [tracked_link](next.tracked_link.md) (`offer`)                                                                    | [inquiry_offer](next.inquiry_offer.md) (`slug`)                                                             |
| [tracked_link](next.tracked_link.md) (`post_id`)                                                                  | [post](next.post.md) (`id`)                                                                                 |

## Connects to

Numbers count foreign keys between the two areas.

[Clients](viewpoint-clients.md) (1) · [Documents](viewpoint-documents.md) (2) · [Knowledge](viewpoint-knowledge.md) (2) · [Marketing categories](viewpoint-marketing-categories.md) (2) · [Marketing posts](viewpoint-marketing-posts.md) (5) · [Paid ads](viewpoint-paid-ads.md) (2) · [People](viewpoint-people.md) (3) · [Property](viewpoint-property.md) (1) · [Users and jobs](viewpoint-users-jobs.md) (12) · [Vendors and territories](viewpoint-vendors-territories.md) (1)

## Tables

- [Idea scope](next.idea_scope.md)
- [Idea source](next.idea_source.md)
- [Metric sync](next.metric_sync.md)
- [Tracked link](next.tracked_link.md)
- [Link click](next.link_click.md)
- [Inquiry page view](next.inquiry_page_view.md)
- [Marketing attribution](next.marketing_attribution.md)
- [Inquiry offer](next.inquiry_offer.md)
- [Marketing inquiry](next.marketing_inquiry.md)
- [Marketing inquiry response](next.marketing_inquiry_response.md)
- [Marketing inquiry seen](next.marketing_inquiry_seen.md)
- [Platform metric](next.platform_metric.md)
- [Post handoff](next.post_handoff.md)
- [Post quality check](next.post_quality_check.md)
- [Post review](next.post_review.md)
- [Post text](next.post_text.md)
- [Post visual revision](next.post_visual_revision.md)
- [Rotation rule](next.rotation_rule.md)
