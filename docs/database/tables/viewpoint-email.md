# Email

Each line shows a connection. The foreign keys below name the exact columns.

### Email

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Email"]
  n0["Activity (area)"]
  center --- n0
  n1["Email document"]
  center --- n1
  n2["Email mailbox"]
  center --- n2
  n3["Email recipient"]
  center --- n3
  n4["Email summary"]
  center --- n4
  n5["Offers (area)"]
  center --- n5
  n6["People (area)"]
  center --- n6
  n7["Reply draft"]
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
  center["Email"]
  n0["Reply draft review basis"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
  n2["Workflows (area)"]
  center --- n2
```

### Email document

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Email document"]
  n0["Documents (area)"]
  center --- n0
  n1["Email"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Email mailbox

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Email mailbox"]
  n0["Doc (area)"]
  center --- n0
  n1["Email"]
  center --- n1
  n2["Leads (area)"]
  center --- n2
  n3["Reply draft release"]
  center --- n3
  n4["Reply draft sent capture"]
  center --- n4
  n5["Users and jobs (area)"]
  center --- n5
```

### Email recipient

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Email recipient"]
  n0["Email"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### First time sender email

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["First time sender email"]
  n0["Users and jobs (area)"]
  center --- n0
```

### Email summary

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Email summary"]
  n0["Email"]
  center --- n0
```

### Reply draft

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Reply draft"]
  n0["Doc (area)"]
  center --- n0
  n1["Email"]
  center --- n1
  n2["Home and calendar (area)"]
  center --- n2
  n3["Reply draft document"]
  center --- n3
  n4["Reply draft release"]
  center --- n4
  n5["Reply draft review basis"]
  center --- n5
  n6["Users and jobs (area)"]
  center --- n6
```

### Reply draft document

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Reply draft document"]
  n0["Documents (area)"]
  center --- n0
  n1["Reply draft"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Reply draft release

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Reply draft release"]
  n0["Doc (area)"]
  center --- n0
  n1["Email mailbox"]
  center --- n1
  n2["Reply draft"]
  center --- n2
  center --- center
```

### Reply draft review basis

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Reply draft review basis"]
  n0["Email"]
  center --- n0
  n1["Reply draft"]
  center --- n1
```

### Reply draft sent capture

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Reply draft sent capture"]
  n0["Email mailbox"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

## Foreign keys

| From table and columns                                            | To table and columns                     |
| ----------------------------------------------------------------- | ---------------------------------------- |
| deal_mail_change (`activity_id`)                                  | email (`activity_id`)                    |
| deal_todo_mail_proof (`activity_id`)                              | email (`activity_id`)                    |
| doc_deal_decision (`reply_id`, `owner_user_id`)                   | reply_draft (`id`, `owner_user_id`)      |
| doc_handled_mail (`activity_id`, `owner_user_id`)                 | email_mailbox (`activity_id`, `user_id`) |
| doc_judgment_job (`activity_id`, `owner_user_id`)                 | email_mailbox (`activity_id`, `user_id`) |
| doc_voice_private (`activity_id`, `owner_user_id`)                | email_mailbox (`activity_id`, `user_id`) |
| email (`activity_id`, `activity_kind`)                            | activity (`id`, `kind`)                  |
| email (`changed_by_user_id`)                                      | app_user (`id`)                          |
| email (`changed_for_user_id`)                                     | app_user (`id`)                          |
| email (`changed_by_job`)                                          | job (`slug`)                             |
| email_document (`changed_by_user_id`)                             | app_user (`id`)                          |
| email_document (`changed_for_user_id`)                            | app_user (`id`)                          |
| email_document (`document_id`)                                    | document (`id`)                          |
| email_document (`email_activity_id`)                              | email (`activity_id`)                    |
| email_document (`changed_by_job`)                                 | job (`slug`)                             |
| email_mailbox (`changed_by_user_id`)                              | app_user (`id`)                          |
| email_mailbox (`changed_for_user_id`)                             | app_user (`id`)                          |
| email_mailbox (`user_id`)                                         | app_user (`id`)                          |
| email_mailbox (`activity_id`)                                     | email (`activity_id`)                    |
| email_mailbox (`changed_by_job`)                                  | job (`slug`)                             |
| email_recipient (`changed_by_user_id`)                            | app_user (`id`)                          |
| email_recipient (`changed_for_user_id`)                           | app_user (`id`)                          |
| email_recipient (`activity_id`)                                   | email (`activity_id`)                    |
| email_recipient (`changed_by_job`)                                | job (`slug`)                             |
| email_summary (`activity_id`)                                     | email (`activity_id`)                    |
| first_time_sender_email (`mailbox_user_id`, `is_account_partner`) | app_user (`id`, `is_account_partner`)    |
| home_mark (`reply_draft_id`, `user_id`)                           | reply_draft (`id`, `owner_user_id`)      |
| lead_email_source (`activity_id`, `mailbox_user_id`)              | email_mailbox (`activity_id`, `user_id`) |
| outside_id (`email_activity_id`)                                  | email (`activity_id`)                    |
| reply_draft (`changed_by_user_id`)                                | app_user (`id`)                          |
| reply_draft (`changed_for_user_id`)                               | app_user (`id`)                          |
| reply_draft (`owner_user_id`)                                     | app_user (`id`)                          |
| reply_draft (`confirmed_doc_turn_id`, `owner_user_id`)            | doc_turn (`id`, `owner_user_id`)         |
| reply_draft (`doc_work_id`)                                       | doc_work (`id`)                          |
| reply_draft (`email_activity_id`)                                 | email (`activity_id`)                    |
| reply_draft (`changed_by_job`)                                    | job (`slug`)                             |
| reply_draft (`proposed_by_job`)                                   | job (`slug`)                             |
| reply_draft_document (`changed_by_user_id`)                       | app_user (`id`)                          |
| reply_draft_document (`changed_for_user_id`)                      | app_user (`id`)                          |
| reply_draft_document (`document_id`)                              | document (`id`)                          |
| reply_draft_document (`changed_by_job`)                           | job (`slug`)                             |
| reply_draft_document (`reply_draft_id`)                           | reply_draft (`id`)                       |
| reply_draft_release (`doc_email_draft_id`, `mailbox_user_id`)     | doc_email_draft (`id`, `owner_user_id`)  |
| reply_draft_release (`email_activity_id`, `mailbox_user_id`)      | email_mailbox (`activity_id`, `user_id`) |
| reply_draft_release (`home_draft_id`, `mailbox_user_id`)          | reply_draft (`id`, `owner_user_id`)      |
| reply_draft_release (`previous_attempt_id`)                       | reply_draft_release (`attempt_id`)       |
| reply_draft_review_basis (`review_activity_id`)                   | email (`activity_id`)                    |
| reply_draft_review_basis (`draft_id`)                             | reply_draft (`id`)                       |
| reply_draft_sent_capture (`mailbox_user_id`)                      | app_user (`id`)                          |
| reply_draft_sent_capture (`email_activity_id`, `mailbox_user_id`) | email_mailbox (`activity_id`, `user_id`) |

## Connects to

Numbers count foreign keys between the two areas.

[Activity](viewpoint-activity.md) (1) · [Doc](viewpoint-doc.md) (7) · [Documents](viewpoint-documents.md) (2) · [Home and calendar](viewpoint-home-calendar.md) (1) · [Leads](viewpoint-leads.md) (1) · [Offers](viewpoint-offers.md) (1) · [People](viewpoint-people.md) (1) · [Users and jobs](viewpoint-users-jobs.md) (23) · [Workflows](viewpoint-workflows.md) (1)

## Tables

- email
- email_document
- email_mailbox
- email_recipient
- first_time_sender_email
- email_summary
- reply_draft
- reply_draft_document
- reply_draft_release
- reply_draft_review_basis
- reply_draft_sent_capture
