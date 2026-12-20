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

| From table and columns                                                                                | To table and columns                                               |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| [deal_mail_change](next.deal_mail_change.md) (`activity_id`)                                          | [email](next.email.md) (`activity_id`)                             |
| [deal_todo_mail_proof](next.deal_todo_mail_proof.md) (`activity_id`)                                  | [email](next.email.md) (`activity_id`)                             |
| [doc_deal_decision](next.doc_deal_decision.md) (`reply_id`, `owner_user_id`)                          | [reply_draft](next.reply_draft.md) (`id`, `owner_user_id`)         |
| [doc_handled_mail](next.doc_handled_mail.md) (`activity_id`, `owner_user_id`)                         | [email_mailbox](next.email_mailbox.md) (`activity_id`, `user_id`)  |
| [doc_judgment_job](next.doc_judgment_job.md) (`activity_id`, `owner_user_id`)                         | [email_mailbox](next.email_mailbox.md) (`activity_id`, `user_id`)  |
| [doc_voice_private](next.doc_voice_private.md) (`activity_id`, `owner_user_id`)                       | [email_mailbox](next.email_mailbox.md) (`activity_id`, `user_id`)  |
| [email](next.email.md) (`activity_id`, `activity_kind`)                                               | [activity](next.activity.md) (`id`, `kind`)                        |
| [email](next.email.md) (`changed_by_user_id`)                                                         | [app_user](next.app_user.md) (`id`)                                |
| [email](next.email.md) (`changed_for_user_id`)                                                        | [app_user](next.app_user.md) (`id`)                                |
| [email](next.email.md) (`changed_by_job`)                                                             | [job](next.job.md) (`slug`)                                        |
| [email_document](next.email_document.md) (`changed_by_user_id`)                                       | [app_user](next.app_user.md) (`id`)                                |
| [email_document](next.email_document.md) (`changed_for_user_id`)                                      | [app_user](next.app_user.md) (`id`)                                |
| [email_document](next.email_document.md) (`document_id`)                                              | [document](next.document.md) (`id`)                                |
| [email_document](next.email_document.md) (`email_activity_id`)                                        | [email](next.email.md) (`activity_id`)                             |
| [email_document](next.email_document.md) (`changed_by_job`)                                           | [job](next.job.md) (`slug`)                                        |
| [email_mailbox](next.email_mailbox.md) (`changed_by_user_id`)                                         | [app_user](next.app_user.md) (`id`)                                |
| [email_mailbox](next.email_mailbox.md) (`changed_for_user_id`)                                        | [app_user](next.app_user.md) (`id`)                                |
| [email_mailbox](next.email_mailbox.md) (`user_id`)                                                    | [app_user](next.app_user.md) (`id`)                                |
| [email_mailbox](next.email_mailbox.md) (`activity_id`)                                                | [email](next.email.md) (`activity_id`)                             |
| [email_mailbox](next.email_mailbox.md) (`changed_by_job`)                                             | [job](next.job.md) (`slug`)                                        |
| [email_recipient](next.email_recipient.md) (`changed_by_user_id`)                                     | [app_user](next.app_user.md) (`id`)                                |
| [email_recipient](next.email_recipient.md) (`changed_for_user_id`)                                    | [app_user](next.app_user.md) (`id`)                                |
| [email_recipient](next.email_recipient.md) (`activity_id`)                                            | [email](next.email.md) (`activity_id`)                             |
| [email_recipient](next.email_recipient.md) (`changed_by_job`)                                         | [job](next.job.md) (`slug`)                                        |
| [email_summary](next.email_summary.md) (`activity_id`)                                                | [email](next.email.md) (`activity_id`)                             |
| [first_time_sender_email](next.first_time_sender_email.md) (`mailbox_user_id`, `is_account_partner`)  | [app_user](next.app_user.md) (`id`, `is_account_partner`)          |
| [home_mark](next.home_mark.md) (`reply_draft_id`, `user_id`)                                          | [reply_draft](next.reply_draft.md) (`id`, `owner_user_id`)         |
| [lead_email_source](next.lead_email_source.md) (`activity_id`, `mailbox_user_id`)                     | [email_mailbox](next.email_mailbox.md) (`activity_id`, `user_id`)  |
| [outside_id](next.outside_id.md) (`email_activity_id`)                                                | [email](next.email.md) (`activity_id`)                             |
| [reply_draft](next.reply_draft.md) (`changed_by_user_id`)                                             | [app_user](next.app_user.md) (`id`)                                |
| [reply_draft](next.reply_draft.md) (`changed_for_user_id`)                                            | [app_user](next.app_user.md) (`id`)                                |
| [reply_draft](next.reply_draft.md) (`owner_user_id`)                                                  | [app_user](next.app_user.md) (`id`)                                |
| [reply_draft](next.reply_draft.md) (`confirmed_doc_turn_id`, `owner_user_id`)                         | [doc_turn](next.doc_turn.md) (`id`, `owner_user_id`)               |
| [reply_draft](next.reply_draft.md) (`doc_work_id`)                                                    | [doc_work](next.doc_work.md) (`id`)                                |
| [reply_draft](next.reply_draft.md) (`email_activity_id`)                                              | [email](next.email.md) (`activity_id`)                             |
| [reply_draft](next.reply_draft.md) (`changed_by_job`)                                                 | [job](next.job.md) (`slug`)                                        |
| [reply_draft](next.reply_draft.md) (`proposed_by_job`)                                                | [job](next.job.md) (`slug`)                                        |
| [reply_draft_document](next.reply_draft_document.md) (`changed_by_user_id`)                           | [app_user](next.app_user.md) (`id`)                                |
| [reply_draft_document](next.reply_draft_document.md) (`changed_for_user_id`)                          | [app_user](next.app_user.md) (`id`)                                |
| [reply_draft_document](next.reply_draft_document.md) (`document_id`)                                  | [document](next.document.md) (`id`)                                |
| [reply_draft_document](next.reply_draft_document.md) (`changed_by_job`)                               | [job](next.job.md) (`slug`)                                        |
| [reply_draft_document](next.reply_draft_document.md) (`reply_draft_id`)                               | [reply_draft](next.reply_draft.md) (`id`)                          |
| [reply_draft_release](next.reply_draft_release.md) (`doc_email_draft_id`, `mailbox_user_id`)          | [doc_email_draft](next.doc_email_draft.md) (`id`, `owner_user_id`) |
| [reply_draft_release](next.reply_draft_release.md) (`email_activity_id`, `mailbox_user_id`)           | [email_mailbox](next.email_mailbox.md) (`activity_id`, `user_id`)  |
| [reply_draft_release](next.reply_draft_release.md) (`home_draft_id`, `mailbox_user_id`)               | [reply_draft](next.reply_draft.md) (`id`, `owner_user_id`)         |
| [reply_draft_release](next.reply_draft_release.md) (`previous_attempt_id`)                            | [reply_draft_release](next.reply_draft_release.md) (`attempt_id`)  |
| [reply_draft_review_basis](next.reply_draft_review_basis.md) (`review_activity_id`)                   | [email](next.email.md) (`activity_id`)                             |
| [reply_draft_review_basis](next.reply_draft_review_basis.md) (`draft_id`)                             | [reply_draft](next.reply_draft.md) (`id`)                          |
| [reply_draft_sent_capture](next.reply_draft_sent_capture.md) (`mailbox_user_id`)                      | [app_user](next.app_user.md) (`id`)                                |
| [reply_draft_sent_capture](next.reply_draft_sent_capture.md) (`email_activity_id`, `mailbox_user_id`) | [email_mailbox](next.email_mailbox.md) (`activity_id`, `user_id`)  |

## Connects to

Numbers count foreign keys between the two areas.

[Activity](viewpoint-activity.md) (1) · [Doc](viewpoint-doc.md) (7) · [Documents](viewpoint-documents.md) (2) · [Home and calendar](viewpoint-home-calendar.md) (1) · [Leads](viewpoint-leads.md) (1) · [Offers](viewpoint-offers.md) (1) · [People](viewpoint-people.md) (1) · [Users and jobs](viewpoint-users-jobs.md) (23) · [Workflows](viewpoint-workflows.md) (1)

## Tables

- [Email](next.email.md)
- [Email document](next.email_document.md)
- [Email mailbox](next.email_mailbox.md)
- [Email recipient](next.email_recipient.md)
- [First time sender email](next.first_time_sender_email.md)
- [Email summary](next.email_summary.md)
- [Reply draft](next.reply_draft.md)
- [Reply draft document](next.reply_draft_document.md)
- [Reply draft release](next.reply_draft_release.md)
- [Reply draft review basis](next.reply_draft_review_basis.md)
- [Reply draft sent capture](next.reply_draft_sent_capture.md)
