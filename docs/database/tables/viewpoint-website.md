# Client websites

Each line shows a connection. The foreign keys below name the exact columns.

### Deal client website

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal client website"]
  n0["Client portal (area)"]
  center --- n0
  n1["Deal client website attempt"]
  center --- n1
  n2["Deal client website grant"]
  center --- n2
  n3["Deal client website revision"]
  center --- n3
  n4["Deals (area)"]
  center --- n4
  n5["People (area)"]
  center --- n5
  n6["Users and jobs (area)"]
  center --- n6
```

### Deal client website attempt

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal client website attempt"]
  n0["Deal client website"]
  center --- n0
```

### Deal client website grant

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal client website grant"]
  n0["Deal client website"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Deal client website photo approval

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal client website photo approval"]
  n0["Deal client website property"]
  center --- n0
```

### Deal client website property

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal client website property"]
  n0["Deal client website photo approval"]
  center --- n0
  n1["Deal client website revision"]
  center --- n1
  n2["Property (area)"]
  center --- n2
```

### Deal client website revision

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal client website revision"]
  n0["Client portal (area)"]
  center --- n0
  n1["Deal client website"]
  center --- n1
  n2["Deal client website property"]
  center --- n2
```

## Foreign keys

| From table and columns                                                                                               | To table and columns                                                                                     |
| -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| [deal_client_website](next.deal_client_website.md) (`changed_by_user_id`)                                            | [app_user](next.app_user.md) (`id`)                                                                      |
| [deal_client_website](next.deal_client_website.md) (`changed_for_user_id`)                                           | [app_user](next.app_user.md) (`id`)                                                                      |
| [deal_client_website](next.deal_client_website.md) (`deal_id`)                                                       | [deal](next.deal.md) (`id`)                                                                              |
| [deal_client_website](next.deal_client_website.md) (`changed_by_job`)                                                | [job](next.job.md) (`slug`)                                                                              |
| [deal_client_website](next.deal_client_website.md) (`client_party_id`)                                               | [party](next.party.md) (`id`)                                                                            |
| [deal_client_website_attempt](next.deal_client_website_attempt.md) (`slug`)                                          | [deal_client_website](next.deal_client_website.md) (`slug`)                                              |
| [deal_client_website_grant](next.deal_client_website_grant.md) (`user_id`)                                           | [app_user](next.app_user.md) (`id`)                                                                      |
| [deal_client_website_grant](next.deal_client_website_grant.md) (`slug`)                                              | [deal_client_website](next.deal_client_website.md) (`slug`)                                              |
| [deal_client_website_photo_approval](next.deal_client_website_photo_approval.md) (`slug`, `revision`, `property_id`) | [deal_client_website_property](next.deal_client_website_property.md) (`slug`, `revision`, `property_id`) |
| [deal_client_website_property](next.deal_client_website_property.md) (`slug`, `revision`)                            | [deal_client_website_revision](next.deal_client_website_revision.md) (`slug`, `revision`)                |
| [deal_client_website_property](next.deal_client_website_property.md) (`property_id`)                                 | [property](next.property.md) (`id`)                                                                      |
| [deal_client_website_revision](next.deal_client_website_revision.md) (`slug`)                                        | [deal_client_website](next.deal_client_website.md) (`slug`)                                              |
| [portal_property_reaction](next.portal_property_reaction.md) (`legacy_website_slug`, `legacy_website_revision`)      | [deal_client_website_revision](next.deal_client_website_revision.md) (`slug`, `revision`)                |
| [portal_release](next.portal_release.md) (`website_slug`, `website_revision`)                                        | [deal_client_website_revision](next.deal_client_website_revision.md) (`slug`, `revision`)                |
| [portal_website_redirect](next.portal_website_redirect.md) (`legacy_slug`)                                           | [deal_client_website](next.deal_client_website.md) (`slug`)                                              |

## Connects to

Numbers count foreign keys between the two areas.

[Client portal](viewpoint-client-portal.md) (3) · [Deals](viewpoint-deals.md) (1) · [People](viewpoint-people.md) (1) · [Property](viewpoint-property.md) (1) · [Users and jobs](viewpoint-users-jobs.md) (4)

## Tables

- [Deal client website](next.deal_client_website.md)
- [Deal client website attempt](next.deal_client_website_attempt.md)
- [Deal client website grant](next.deal_client_website_grant.md)
- [Deal client website photo approval](next.deal_client_website_photo_approval.md)
- [Deal client website property](next.deal_client_website_property.md)
- [Deal client website revision](next.deal_client_website_revision.md)
