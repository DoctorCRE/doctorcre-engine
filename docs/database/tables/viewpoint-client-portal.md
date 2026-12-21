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

| From table and columns                                                                                          | To table and columns                                                                      |
| --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| [portal_contact](next.portal_contact.md) (`party_id`)                                                           | [party](next.party.md) (`id`)                                                             |
| [portal_contact](next.portal_contact.md) (`email_id`, `party_id`)                                               | [party_email](next.party_email.md) (`id`, `party_id`)                                     |
| [portal_document_request](next.portal_document_request.md) (`requested_by`)                                     | [app_user](next.app_user.md) (`id`)                                                       |
| [portal_document_request](next.portal_document_request.md) (`deal_id`)                                          | [deal](next.deal.md) (`id`)                                                               |
| [portal_document_request](next.portal_document_request.md) (`party_id`)                                         | [party](next.party.md) (`id`)                                                             |
| [portal_enrollment](next.portal_enrollment.md) (`enrolled_by`)                                                  | [app_user](next.app_user.md) (`id`)                                                       |
| [portal_enrollment](next.portal_enrollment.md) (`deal_id`, `party_id`, `deal_party_role`)                       | [deal_party](next.deal_party.md) (`deal_id`, `party_id`, `role`)                          |
| [portal_enrollment](next.portal_enrollment.md) (`party_id`)                                                     | [portal_contact](next.portal_contact.md) (`party_id`)                                     |
| [portal_mail_delivery](next.portal_mail_delivery.md) (`sender_user_id`)                                         | [app_user](next.app_user.md) (`id`)                                                       |
| [portal_mail_delivery](next.portal_mail_delivery.md) (`deal_id`)                                                | [deal](next.deal.md) (`id`)                                                               |
| [portal_mail_delivery](next.portal_mail_delivery.md) (`party_id`)                                               | [party](next.party.md) (`id`)                                                             |
| [portal_mail_delivery](next.portal_mail_delivery.md) (`retry_of`)                                               | [portal_mail_delivery](next.portal_mail_delivery.md) (`id`)                               |
| [portal_message](next.portal_message.md) (`activity_id`)                                                        | [activity](next.activity.md) (`id`)                                                       |
| [portal_message](next.portal_message.md) (`author_user_id`)                                                     | [app_user](next.app_user.md) (`id`)                                                       |
| [portal_message](next.portal_message.md) (`deal_id`)                                                            | [deal](next.deal.md) (`id`)                                                               |
| [portal_message](next.portal_message.md) (`author_party_id`)                                                    | [party](next.party.md) (`id`)                                                             |
| [portal_message_notice](next.portal_message_notice.md) (`party_id`)                                             | [party](next.party.md) (`id`)                                                             |
| [portal_message_notice](next.portal_message_notice.md) (`message_id`)                                           | [portal_message](next.portal_message.md) (`id`)                                           |
| [portal_message_seen](next.portal_message_seen.md) (`deal_id`)                                                  | [deal](next.deal.md) (`id`)                                                               |
| [portal_message_seen](next.portal_message_seen.md) (`party_id`)                                                 | [party](next.party.md) (`id`)                                                             |
| [portal_presentation_release](next.portal_presentation_release.md) (`deal_id`, `draft_revision`)                | [deal_presentation_revision](next.deal_presentation_revision.md) (`deal_id`, `revision`)  |
| [portal_presentation_release](next.portal_presentation_release.md) (`release_id`, `deal_id`, `kind`)            | [portal_release](next.portal_release.md) (`id`, `deal_id`, `kind`)                        |
| [portal_preview_grant](next.portal_preview_grant.md) (`partner_user_id`)                                        | [app_user](next.app_user.md) (`id`)                                                       |
| [portal_preview_grant](next.portal_preview_grant.md) (`deal_id`)                                                | [deal](next.deal.md) (`id`)                                                               |
| [portal_preview_grant](next.portal_preview_grant.md) (`party_id`)                                               | [portal_contact](next.portal_contact.md) (`party_id`)                                     |
| [portal_property_reaction](next.portal_property_reaction.md) (`legacy_website_slug`, `legacy_website_revision`) | [deal_client_website_revision](next.deal_client_website_revision.md) (`slug`, `revision`) |
| [portal_property_reaction](next.portal_property_reaction.md) (`deal_id`, `property_id`)                         | [deal_property](next.deal_property.md) (`deal_id`, `property_id`)                         |
| [portal_property_reaction](next.portal_property_reaction.md) (`party_id`)                                       | [party](next.party.md) (`id`)                                                             |
| [portal_release](next.portal_release.md) (`released_by`)                                                        | [app_user](next.app_user.md) (`id`)                                                       |
| [portal_release](next.portal_release.md) (`deal_id`)                                                            | [deal](next.deal.md) (`id`)                                                               |
| [portal_release](next.portal_release.md) (`website_slug`, `website_revision`)                                   | [deal_client_website_revision](next.deal_client_website_revision.md) (`slug`, `revision`) |
| [portal_session](next.portal_session.md) (`partner_user_id`)                                                    | [app_user](next.app_user.md) (`id`)                                                       |
| [portal_session](next.portal_session.md) (`deal_id`)                                                            | [deal](next.deal.md) (`id`)                                                               |
| [portal_session](next.portal_session.md) (`email_id`)                                                           | [party_email](next.party_email.md) (`id`)                                                 |
| [portal_session](next.portal_session.md) (`party_id`)                                                           | [portal_contact](next.portal_contact.md) (`party_id`)                                     |
| [portal_sign_in_link](next.portal_sign_in_link.md) (`email_id`)                                                 | [party_email](next.party_email.md) (`id`)                                                 |
| [portal_sign_in_link](next.portal_sign_in_link.md) (`party_id`)                                                 | [portal_contact](next.portal_contact.md) (`party_id`)                                     |
| [portal_sign_in_link](next.portal_sign_in_link.md) (`challenge_digest`)                                         | [portal_sign_in_challenge](next.portal_sign_in_challenge.md) (`challenge_digest`)         |
| [portal_tour_response](next.portal_tour_response.md) (`party_id`)                                               | [party](next.party.md) (`id`)                                                             |
| [portal_tour_response](next.portal_tour_response.md) (`tour_revision_id`)                                       | [portal_tour_revision](next.portal_tour_revision.md) (`id`)                               |
| [portal_tour_revision](next.portal_tour_revision.md) (`tour_plan_id`)                                           | [tour_plan](next.tour_plan.md) (`id`)                                                     |
| [portal_upload](next.portal_upload.md) (`activity_id`)                                                          | [activity](next.activity.md) (`id`)                                                       |
| [portal_upload](next.portal_upload.md) (`document_id`, `deal_id`)                                               | [document](next.document.md) (`id`, `deal_id`)                                            |
| [portal_upload](next.portal_upload.md) (`request_id`, `deal_id`, `uploaded_by`)                                 | [portal_document_request](next.portal_document_request.md) (`id`, `deal_id`, `party_id`)  |
| [portal_website_redirect](next.portal_website_redirect.md) (`deal_id`)                                          | [deal](next.deal.md) (`id`)                                                               |
| [portal_website_redirect](next.portal_website_redirect.md) (`legacy_slug`)                                      | [deal_client_website](next.deal_client_website.md) (`slug`)                               |

## Connects to

Numbers count foreign keys between the two areas.

[Activity](viewpoint-activity.md) (2) · [Client websites](viewpoint-website.md) (3) · [Deals](viewpoint-deals.md) (10) · [Documents](viewpoint-documents.md) (1) · [People](viewpoint-people.md) (11) · [Property](viewpoint-property.md) (1) · [Tours](viewpoint-tours.md) (1) · [Users and jobs](viewpoint-users-jobs.md) (7)

## Tables

- [Portal contact](next.portal_contact.md)
- [Portal document request](next.portal_document_request.md)
- [Portal enrollment](next.portal_enrollment.md)
- [Portal mail delivery](next.portal_mail_delivery.md)
- [Portal message](next.portal_message.md)
- [Portal message notice](next.portal_message_notice.md)
- [Portal message seen](next.portal_message_seen.md)
- [Portal presentation release](next.portal_presentation_release.md)
- [Portal preview grant](next.portal_preview_grant.md)
- [Portal property reaction](next.portal_property_reaction.md)
- [Portal release](next.portal_release.md)
- [Portal session](next.portal_session.md)
- [Portal sign in challenge](next.portal_sign_in_challenge.md)
- [Portal sign in link](next.portal_sign_in_link.md)
- [Portal tour response](next.portal_tour_response.md)
- [Portal tour revision](next.portal_tour_revision.md)
- [Portal upload](next.portal_upload.md)
- [Portal website redirect](next.portal_website_redirect.md)
