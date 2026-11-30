# Doc

Each line shows a connection. The foreign keys below name the exact columns.

### Claude proposal

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Claude proposal"]
  n0["Users and jobs (area)"]
  center --- n0
```

### Doc conversation

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc conversation"]
  n0["Doc turn"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Doc judgment destination

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc judgment destination"]
  n0["Deals (area)"]
  center --- n0
  n1["Doc judgment job"]
  center --- n1
  n2["People (area)"]
  center --- n2
  n3["Relationships (area)"]
  center --- n3
```

### Doc judgment job

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc judgment job"]
  n0["Deals (area)"]
  center --- n0
  n1["Doc judgment destination"]
  center --- n1
  n2["Email (area)"]
  center --- n2
  n3["Relationships (area)"]
  center --- n3
  n4["Users and jobs (area)"]
  center --- n4
```

### Follow up dispatch

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Follow up dispatch"]
```

### Doc link

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc link"]
  n0["Doc link provider"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Doc link provider

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc link provider"]
  n0["Doc link"]
  center --- n0
```

### Doc model choice

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc model choice"]
  n0["Users and jobs (area)"]
  center --- n0
```

### Doc turn

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc turn"]
  n0["Changes and preferences (area)"]
  center --- n0
  n1["Doc conversation"]
  center --- n1
  n2["Doc knowledge revision"]
  center --- n2
  n3["Email (area)"]
  center --- n3
```

### Doc knowledge revision

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc knowledge revision"]
  n0["Doc turn"]
  center --- n0
  n1["Knowledge (area)"]
  center --- n1
```

## Foreign keys

| From table and columns                                                                    | To table and columns                                                                |
| ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| [claude_proposal](next.claude_proposal.md) (`owner_user_id`, `owner_is_partner`)          | [app_user](next.app_user.md) (`id`, `is_account_partner`)                           |
| [doc_conversation](next.doc_conversation.md) (`owner_user_id`, `is_account_partner`)      | [app_user](next.app_user.md) (`id`, `is_account_partner`)                           |
| [doc_judgment_destination](next.doc_judgment_destination.md) (`deal_id`)                  | [deal](next.deal.md) (`id`)                                                         |
| [doc_judgment_destination](next.doc_judgment_destination.md) (`job_id`, `job_kind`)       | [doc_judgment_job](next.doc_judgment_job.md) (`id`, `kind`)                         |
| [doc_judgment_destination](next.doc_judgment_destination.md) (`vendor_id`)                | [party](next.party.md) (`id`)                                                       |
| [doc_judgment_destination](next.doc_judgment_destination.md) (`vendor_id`, `vendor_role`) | [party_role](next.party_role.md) (`party_id`, `role`)                               |
| [doc_judgment_job](next.doc_judgment_job.md) (`owner_user_id`, `is_account_partner`)      | [app_user](next.app_user.md) (`id`, `is_account_partner`)                           |
| [doc_judgment_job](next.doc_judgment_job.md) (`follow_up_deal_id`)                        | [deal](next.deal.md) (`id`)                                                         |
| [doc_judgment_job](next.doc_judgment_job.md) (`id`, `first_destination`)                  | [doc_judgment_destination](next.doc_judgment_destination.md) (`job_id`, `position`) |
| [doc_judgment_job](next.doc_judgment_job.md) (`activity_id`, `owner_user_id`)             | [email_mailbox](next.email_mailbox.md) (`activity_id`, `user_id`)                   |
| [doc_knowledge_revision](next.doc_knowledge_revision.md) (`turn_id`)                      | [doc_turn](next.doc_turn.md) (`id`)                                                 |
| [doc_knowledge_revision](next.doc_knowledge_revision.md) (`item_id`, `version`)           | [knowledge_revision](next.knowledge_revision.md) (`item_id`, `version`)             |
| [doc_link](next.doc_link.md) (`owner_user_id`, `is_account_partner`)                      | [app_user](next.app_user.md) (`id`, `is_account_partner`)                           |
| [doc_link_provider](next.doc_link_provider.md) (`owner_user_id`)                          | [doc_link](next.doc_link.md) (`owner_user_id`)                                      |
| [doc_model_choice](next.doc_model_choice.md) (`owner_user_id`, `is_account_partner`)      | [app_user](next.app_user.md) (`id`, `is_account_partner`)                           |
| [doc_turn](next.doc_turn.md) (`conversation_id`, `owner_user_id`)                         | [doc_conversation](next.doc_conversation.md) (`id`, `owner_user_id`)                |
| [doc_turn](next.doc_turn.md) (`confirmation_key`)                                         | [save_receipt](next.save_receipt.md) (`idempotency_key`)                            |
| [introduction](next.introduction.md) (`source_job_id`)                                    | [doc_judgment_job](next.doc_judgment_job.md) (`id`)                                 |
| [reply_draft](next.reply_draft.md) (`confirmed_doc_turn_id`, `owner_user_id`)             | [doc_turn](next.doc_turn.md) (`id`, `owner_user_id`)                                |

## Connects to

Numbers count foreign keys between the two areas.

[Changes and preferences](viewpoint-changes-preferences.md) (1) · [Deals](viewpoint-deals.md) (2) · [Email](viewpoint-email.md) (2) · [Knowledge](viewpoint-knowledge.md) (1) · [People](viewpoint-people.md) (1) · [Relationships](viewpoint-relationships.md) (2) · [Users and jobs](viewpoint-users-jobs.md) (5)

## Tables

- [Claude proposal](next.claude_proposal.md)
- [Doc conversation](next.doc_conversation.md)
- [Doc judgment destination](next.doc_judgment_destination.md)
- [Doc judgment job](next.doc_judgment_job.md)
- [Follow up dispatch](next.follow_up_dispatch.md)
- [Doc link](next.doc_link.md)
- [Doc link provider](next.doc_link_provider.md)
- [Doc model choice](next.doc_model_choice.md)
- [Doc turn](next.doc_turn.md)
- [Doc knowledge revision](next.doc_knowledge_revision.md)
