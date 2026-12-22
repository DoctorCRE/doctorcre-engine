# Client portal

Each line shows a connection. The foreign keys below name the exact columns.

### Portal contact

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Portal contact"]
  n0["People (area)"]
  center --- n0
  n1["Portal enrollment"]
  center --- n1
  n2["Portal preview grant"]
  center --- n2
  n3["Portal session"]
  center --- n3
  n4["Portal sign in link"]
  center --- n4
```

### Portal document request

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Portal document request"]
  n0["Deals (area)"]
  center --- n0
  n1["People (area)"]
  center --- n1
  n2["Portal upload"]
  center --- n2
  n3["Users and jobs (area)"]
  center --- n3
```

### Portal enrollment

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Portal enrollment"]
  n0["Deals (area)"]
  center --- n0
  n1["Portal contact"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Portal mail delivery

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Portal mail delivery"]
  n0["Deals (area)"]
  center --- n0
  n1["People (area)"]
  center --- n1
  center --- center
  n3["Users and jobs (area)"]
  center --- n3
```

### Portal message

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Portal message"]
  n0["Activity (area)"]
  center --- n0
  n1["Deals (area)"]
  center --- n1
  n2["People (area)"]
  center --- n2
  n3["Portal message notice"]
  center --- n3
  n4["Users and jobs (area)"]
  center --- n4
```

### Portal message notice

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Portal message notice"]
  n0["People (area)"]
  center --- n0
  n1["Portal message"]
  center --- n1
```

### Portal message seen

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Portal message seen"]
  n0["Deals (area)"]
  center --- n0
  n1["People (area)"]
  center --- n1
```

### Portal presentation release

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Portal presentation release"]
  n0["Deals (area)"]
  center --- n0
  n1["Portal release"]
  center --- n1
```

### Portal preview grant

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Portal preview grant"]
  n0["Deals (area)"]
  center --- n0
  n1["Portal contact"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Portal property reaction

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Portal property reaction"]
  n0["Client websites (area)"]
  center --- n0
  n1["People (area)"]
  center --- n1
  n2["Property (area)"]
  center --- n2
```

### Portal release

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Portal release"]
  n0["Client websites (area)"]
  center --- n0
  n1["Deals (area)"]
  center --- n1
  n2["Portal presentation release"]
  center --- n2
  n3["Users and jobs (area)"]
  center --- n3
```

### Portal session

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Portal session"]
  n0["Deals (area)"]
  center --- n0
  n1["People (area)"]
  center --- n1
  n2["Portal contact"]
  center --- n2
  n3["Users and jobs (area)"]
  center --- n3
```

### Portal sign in challenge

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Portal sign in challenge"]
  n0["Portal sign in link"]
  center --- n0
```

### Portal sign in link

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Portal sign in link"]
  n0["People (area)"]
  center --- n0
  n1["Portal contact"]
  center --- n1
  n2["Portal sign in challenge"]
  center --- n2
```

### Portal tour response

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Portal tour response"]
  n0["People (area)"]
  center --- n0
  n1["Portal tour revision"]
  center --- n1
```

### Portal tour revision

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Portal tour revision"]
  n0["Portal tour response"]
  center --- n0
  n1["Tours (area)"]
  center --- n1
```

### Portal upload

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Portal upload"]
  n0["Activity (area)"]
  center --- n0
  n1["Documents (area)"]
  center --- n1
  n2["Portal document request"]
  center --- n2
```

### Portal website redirect

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Portal website redirect"]
  n0["Client websites (area)"]
  center --- n0
  n1["Deals (area)"]
  center --- n1
```

## Foreign keys

| From table and columns                                                      | To table and columns                                  |
| --------------------------------------------------------------------------- | ----------------------------------------------------- |
| portal_contact (`party_id`)                                                 | party (`id`)                                          |
| portal_contact (`email_id`, `party_id`)                                     | party_email (`id`, `party_id`)                        |
| portal_document_request (`requested_by`)                                    | app_user (`id`)                                       |
| portal_document_request (`deal_id`)                                         | deal (`id`)                                           |
| portal_document_request (`party_id`)                                        | party (`id`)                                          |
| portal_enrollment (`enrolled_by`)                                           | app_user (`id`)                                       |
| portal_enrollment (`deal_id`, `party_id`, `deal_party_role`)                | deal_party (`deal_id`, `party_id`, `role`)            |
| portal_enrollment (`party_id`)                                              | portal_contact (`party_id`)                           |
| portal_mail_delivery (`sender_user_id`)                                     | app_user (`id`)                                       |
| portal_mail_delivery (`deal_id`)                                            | deal (`id`)                                           |
| portal_mail_delivery (`party_id`)                                           | party (`id`)                                          |
| portal_mail_delivery (`retry_of`)                                           | portal_mail_delivery (`id`)                           |
| portal_message (`activity_id`)                                              | activity (`id`)                                       |
| portal_message (`author_user_id`)                                           | app_user (`id`)                                       |
| portal_message (`deal_id`)                                                  | deal (`id`)                                           |
| portal_message (`author_party_id`)                                          | party (`id`)                                          |
| portal_message_notice (`party_id`)                                          | party (`id`)                                          |
| portal_message_notice (`message_id`)                                        | portal_message (`id`)                                 |
| portal_message_seen (`deal_id`)                                             | deal (`id`)                                           |
| portal_message_seen (`party_id`)                                            | party (`id`)                                          |
| portal_presentation_release (`deal_id`, `draft_revision`)                   | deal_presentation_revision (`deal_id`, `revision`)    |
| portal_presentation_release (`release_id`, `deal_id`, `kind`)               | portal_release (`id`, `deal_id`, `kind`)              |
| portal_preview_grant (`partner_user_id`)                                    | app_user (`id`)                                       |
| portal_preview_grant (`deal_id`)                                            | deal (`id`)                                           |
| portal_preview_grant (`party_id`)                                           | portal_contact (`party_id`)                           |
| portal_property_reaction (`legacy_website_slug`, `legacy_website_revision`) | deal_client_website_revision (`slug`, `revision`)     |
| portal_property_reaction (`deal_id`, `property_id`)                         | deal_property (`deal_id`, `property_id`)              |
| portal_property_reaction (`party_id`)                                       | party (`id`)                                          |
| portal_release (`released_by`)                                              | app_user (`id`)                                       |
| portal_release (`deal_id`)                                                  | deal (`id`)                                           |
| portal_release (`website_slug`, `website_revision`)                         | deal_client_website_revision (`slug`, `revision`)     |
| portal_session (`partner_user_id`)                                          | app_user (`id`)                                       |
| portal_session (`deal_id`)                                                  | deal (`id`)                                           |
| portal_session (`email_id`)                                                 | party_email (`id`)                                    |
| portal_session (`party_id`)                                                 | portal_contact (`party_id`)                           |
| portal_sign_in_link (`email_id`)                                            | party_email (`id`)                                    |
| portal_sign_in_link (`party_id`)                                            | portal_contact (`party_id`)                           |
| portal_sign_in_link (`challenge_digest`)                                    | portal_sign_in_challenge (`challenge_digest`)         |
| portal_tour_response (`party_id`)                                           | party (`id`)                                          |
| portal_tour_response (`tour_revision_id`)                                   | portal_tour_revision (`id`)                           |
| portal_tour_revision (`tour_plan_id`)                                       | tour_plan (`id`)                                      |
| portal_upload (`activity_id`)                                               | activity (`id`)                                       |
| portal_upload (`document_id`, `deal_id`)                                    | document (`id`, `deal_id`)                            |
| portal_upload (`request_id`, `deal_id`, `uploaded_by`)                      | portal_document_request (`id`, `deal_id`, `party_id`) |
| portal_website_redirect (`deal_id`)                                         | deal (`id`)                                           |
| portal_website_redirect (`legacy_slug`)                                     | deal_client_website (`slug`)                          |

## Connects to

Numbers count foreign keys between the two areas.

[Activity](viewpoint-activity.md) (2) · [Client websites](viewpoint-website.md) (3) · [Deals](viewpoint-deals.md) (10) · [Documents](viewpoint-documents.md) (1) · [People](viewpoint-people.md) (11) · [Property](viewpoint-property.md) (1) · [Tours](viewpoint-tours.md) (1) · [Users and jobs](viewpoint-users-jobs.md) (7)

## Tables

- portal_contact
- portal_document_request
- portal_enrollment
- portal_mail_delivery
- portal_message
- portal_message_notice
- portal_message_seen
- portal_presentation_release
- portal_preview_grant
- portal_property_reaction
- portal_release
- portal_session
- portal_sign_in_challenge
- portal_sign_in_link
- portal_tour_response
- portal_tour_revision
- portal_upload
- portal_website_redirect
