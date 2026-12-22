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

| From table and columns                                                      | To table and columns                                             |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| deal_client_website (`changed_by_user_id`)                                  | app_user (`id`)                                                  |
| deal_client_website (`changed_for_user_id`)                                 | app_user (`id`)                                                  |
| deal_client_website (`deal_id`)                                             | deal (`id`)                                                      |
| deal_client_website (`changed_by_job`)                                      | job (`slug`)                                                     |
| deal_client_website (`client_party_id`)                                     | party (`id`)                                                     |
| deal_client_website_attempt (`slug`)                                        | deal_client_website (`slug`)                                     |
| deal_client_website_grant (`user_id`)                                       | app_user (`id`)                                                  |
| deal_client_website_grant (`slug`)                                          | deal_client_website (`slug`)                                     |
| deal_client_website_photo_approval (`slug`, `revision`, `property_id`)      | deal_client_website_property (`slug`, `revision`, `property_id`) |
| deal_client_website_property (`slug`, `revision`)                           | deal_client_website_revision (`slug`, `revision`)                |
| deal_client_website_property (`property_id`)                                | property (`id`)                                                  |
| deal_client_website_revision (`slug`)                                       | deal_client_website (`slug`)                                     |
| portal_property_reaction (`legacy_website_slug`, `legacy_website_revision`) | deal_client_website_revision (`slug`, `revision`)                |
| portal_release (`website_slug`, `website_revision`)                         | deal_client_website_revision (`slug`, `revision`)                |
| portal_website_redirect (`legacy_slug`)                                     | deal_client_website (`slug`)                                     |

## Connects to

Numbers count foreign keys between the two areas.

[Client portal](viewpoint-client-portal.md) (3) · [Deals](viewpoint-deals.md) (1) · [People](viewpoint-people.md) (1) · [Property](viewpoint-property.md) (1) · [Users and jobs](viewpoint-users-jobs.md) (4)

## Tables

- deal_client_website
- deal_client_website_attempt
- deal_client_website_grant
- deal_client_website_photo_approval
- deal_client_website_property
- deal_client_website_revision
