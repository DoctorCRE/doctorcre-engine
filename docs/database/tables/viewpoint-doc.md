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

### Doc action policy

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc action policy"]
  n0["Doc action preference"]
  center --- n0
```

### Doc action preference

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc action preference"]
  n0["Doc action policy"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Doc approval request

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc approval request"]
  n0["Doc grant"]
  center --- n0
  n1["Doc turn"]
  center --- n1
```

### Doc brief

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc brief"]
  n0["Users and jobs (area)"]
  center --- n0
```

### Doc chat share

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc chat share"]
  n0["Doc conversation"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Doc child job

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc child job"]
  center --- center
  n1["Doc turn"]
  center --- n1
  n2["Home and calendar (area)"]
  center --- n2
  n3["People (area)"]
  center --- n3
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
  n0["Doc chat share"]
  center --- n0
  center --- center
  n2["Doc email draft"]
  center --- n2
  n3["Doc provider thread"]
  center --- n3
  n4["Doc skill session"]
  center --- n4
  n5["Doc standing job"]
  center --- n5
  n6["Doc standing occurrence"]
  center --- n6
  n7["Doc turn"]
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
  center["Doc conversation"]
  n0["Users and jobs (area)"]
  center --- n0
```

### Doc deal decision

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc deal decision"]
  n0["Activity (area)"]
  center --- n0
  n1["Changes and preferences (area)"]
  center --- n1
  n2["Deals (area)"]
  center --- n2
  n3["Doc email draft"]
  center --- n3
  n4["Email (area)"]
  center --- n4
  n5["Users and jobs (area)"]
  center --- n5
```

### Doc debrief draft

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc debrief draft"]
  n0["Doc email draft"]
  center --- n0
  n1["Doc turn"]
  center --- n1
  n2["People (area)"]
  center --- n2
```

### Doc nudge draft

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc nudge draft"]
  n0["Deals (area)"]
  center --- n0
  n1["Doc email draft"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Doc email draft

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc email draft"]
  n0["Changes and preferences (area)"]
  center --- n0
  n1["Doc conversation"]
  center --- n1
  n2["Doc deal decision"]
  center --- n2
  n3["Doc debrief draft"]
  center --- n3
  n4["Doc nudge draft"]
  center --- n4
  n5["Doc turn"]
  center --- n5
  n6["Email (area)"]
  center --- n6
```

### Doc event

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc event"]
  n0["Doc work"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
  n2["Weekly call (area)"]
  center --- n2
```

### Doc grant

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc grant"]
  n0["Doc approval request"]
  center --- n0
```

### Doc skill push event

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc skill push event"]
  n0["Home and calendar (area)"]
  center --- n0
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

### Doc local filing

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc local filing"]
  n0["Doc turn"]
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

### Doc provider thread

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc provider thread"]
  n0["Doc conversation"]
  center --- n0
  n1["Doc turn"]
  center --- n1
```

### Doc skill session

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc skill session"]
  n0["Deals (area)"]
  center --- n0
  n1["Doc conversation"]
  center --- n1
  n2["Doc turn"]
  center --- n2
  n3["Relationships (area)"]
  center --- n3
```

### Doc standing job

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc standing job"]
  n0["Doc conversation"]
  center --- n0
  n1["Doc standing occurrence"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Doc standing occurrence

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc standing occurrence"]
  n0["Doc conversation"]
  center --- n0
  n1["Doc standing job"]
  center --- n1
  n2["Doc turn"]
  center --- n2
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
  n1["Doc approval request"]
  center --- n1
  n2["Doc child job"]
  center --- n2
  n3["Doc conversation"]
  center --- n3
  n4["Doc debrief draft"]
  center --- n4
  n5["Doc email draft"]
  center --- n5
  n6["Doc knowledge revision"]
  center --- n6
  n7["Doc local filing"]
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
  center["Doc turn"]
  n0["Doc ontology revision"]
  center --- n0
  n1["Doc provider thread"]
  center --- n1
  n2["Doc skill session"]
  center --- n2
  n3["Doc standing occurrence"]
  center --- n3
  n4["Doc turn attachment"]
  center --- n4
  n5["Email (area)"]
  center --- n5
  n6["Home and calendar (area)"]
  center --- n6
  n7["Weekly call (area)"]
  center --- n7
```

### Doc turn attachment

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc turn attachment"]
  n0["Doc turn"]
  center --- n0
```

### Doc draft rewrite

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc draft rewrite"]
  n0["Users and jobs (area)"]
  center --- n0
```

### Doc memory note

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc memory note"]
  n0["Users and jobs (area)"]
  center --- n0
```

### Doc exclusion rule

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc exclusion rule"]
  n0["Users and jobs (area)"]
  center --- n0
```

### Doc preference

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc preference"]
  n0["Doc preference key"]
  center --- n0
  n1["Doc preference option"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Doc preference key

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc preference key"]
  n0["Doc preference"]
  center --- n0
  n1["Doc preference option"]
  center --- n1
```

### Doc preference learning

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc preference learning"]
  n0["Users and jobs (area)"]
  center --- n0
```

### Doc preference option

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc preference option"]
  n0["Doc preference"]
  center --- n0
  n1["Doc preference key"]
  center --- n1
```

### Doc preference signal

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc preference signal"]
  n0["Users and jobs (area)"]
  center --- n0
```

### Doc handled mail

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc handled mail"]
  n0["Changes and preferences (area)"]
  center --- n0
  n1["Email (area)"]
  center --- n1
```

### Doc handled playbook step

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc handled playbook step"]
  n0["Activity (area)"]
  center --- n0
  n1["Deals (area)"]
  center --- n1
  n2["Doc work"]
  center --- n2
  n3["Users and jobs (area)"]
  center --- n3
  n4["Workflows (area)"]
  center --- n4
```

### Doc handled deal fact

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc handled deal fact"]
  n0["Activity (area)"]
  center --- n0
  n1["Deals (area)"]
  center --- n1
  n2["Doc work"]
  center --- n2
  n3["Users and jobs (area)"]
  center --- n3
```

### Doc voice curator

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc voice curator"]
  n0["Users and jobs (area)"]
  center --- n0
```

### Doc voice private

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc voice private"]
  n0["Email (area)"]
  center --- n0
```

### Doc voice house

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc voice house"]
```

### Doc work

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc work"]
  n0["Doc event"]
  center --- n0
  n1["Doc handled deal fact"]
  center --- n1
  n2["Doc handled playbook step"]
  center --- n2
  n3["Email (area)"]
  center --- n3
  n4["Offers (area)"]
  center --- n4
  n5["Users and jobs (area)"]
  center --- n5
  n6["Weekly call (area)"]
  center --- n6
```

### Doc watch

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc watch"]
  n0["Users and jobs (area)"]
  center --- n0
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

### Doc ontology revision

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc ontology revision"]
  n0["Doc turn"]
  center --- n0
  n1["Ontology (area)"]
  center --- n1
```

### Email template

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Email template"]
  n0["Email template trigger"]
  center --- n0
  n1["Email template variant"]
  center --- n1
  n2["Knowledge (area)"]
  center --- n2
```

### Email template part

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Email template part"]
  n0["Email template variant"]
  center --- n0
```

### Email template trigger

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Email template trigger"]
  n0["Email template"]
  center --- n0
```

### Email template variant

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Email template variant"]
  n0["Email template"]
  center --- n0
  n1["Email template part"]
  center --- n1
```

## Foreign keys

| From table and columns                                                                                               | To table and columns                                                                                           |
| -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| [claude_proposal](next.claude_proposal.md) (`owner_user_id`, `owner_is_partner`)                                     | [app_user](next.app_user.md) (`id`, `is_account_partner`)                                                      |
| [doc_action_preference](next.doc_action_preference.md) (`owner_user_id`, `is_account_partner`)                       | [app_user](next.app_user.md) (`id`, `is_account_partner`)                                                      |
| [doc_action_preference](next.doc_action_preference.md) (`action_kind`)                                               | [doc_action_policy](next.doc_action_policy.md) (`action_kind`)                                                 |
| [doc_approval_request](next.doc_approval_request.md) (`turn_id`, `owner_user_id`)                                    | [doc_turn](next.doc_turn.md) (`id`, `owner_user_id`)                                                           |
| [doc_brief](next.doc_brief.md) (`owner_user_id`)                                                                     | [app_user](next.app_user.md) (`id`)                                                                            |
| [doc_chat_share](next.doc_chat_share.md) (`recipient_user_id`, `is_account_partner`)                                 | [app_user](next.app_user.md) (`id`, `is_account_partner`)                                                      |
| [doc_chat_share](next.doc_chat_share.md) (`conversation_id`, `owner_user_id`)                                        | [doc_conversation](next.doc_conversation.md) (`id`, `owner_user_id`)                                           |
| [doc_child_job](next.doc_child_job.md) (`retry_of`, `owner_user_id`, `conversation_id`, `parent_turn_id`, `lead_id`) | [doc_child_job](next.doc_child_job.md) (`id`, `owner_user_id`, `conversation_id`, `parent_turn_id`, `lead_id`) |
| [doc_child_job](next.doc_child_job.md) (`parent_turn_id`, `owner_user_id`, `conversation_id`)                        | [doc_turn](next.doc_turn.md) (`id`, `owner_user_id`, `conversation_id`)                                        |
| [doc_child_job](next.doc_child_job.md) (`lead_id`)                                                                   | [party](next.party.md) (`id`)                                                                                  |
| [doc_conversation](next.doc_conversation.md) (`owner_user_id`, `is_account_partner`)                                 | [app_user](next.app_user.md) (`id`, `is_account_partner`)                                                      |
| [doc_conversation](next.doc_conversation.md) (`forked_from_conversation_id`, `owner_user_id`)                        | [doc_conversation](next.doc_conversation.md) (`id`, `owner_user_id`)                                           |
| [doc_conversation](next.doc_conversation.md) (`forked_from_turn_id`, `owner_user_id`)                                | [doc_turn](next.doc_turn.md) (`id`, `owner_user_id`)                                                           |
| [doc_deal_decision](next.doc_deal_decision.md) (`activity_id`)                                                       | [activity](next.activity.md) (`id`)                                                                            |
| [doc_deal_decision](next.doc_deal_decision.md) (`owner_user_id`)                                                     | [app_user](next.app_user.md) (`id`)                                                                            |
| [doc_deal_decision](next.doc_deal_decision.md) (`note_change_id`)                                                    | [change](next.change.md) (`id`)                                                                                |
| [doc_deal_decision](next.doc_deal_decision.md) (`deal_id`)                                                           | [deal](next.deal.md) (`id`)                                                                                    |
| [doc_deal_decision](next.doc_deal_decision.md) (`client_turn_id`, `owner_user_id`)                                   | [doc_email_draft](next.doc_email_draft.md) (`id`, `owner_user_id`)                                             |
| [doc_deal_decision](next.doc_deal_decision.md) (`reply_id`, `owner_user_id`)                                         | [reply_draft](next.reply_draft.md) (`id`, `owner_user_id`)                                                     |
| [doc_debrief_draft](next.doc_debrief_draft.md) (`draft_turn_id`, `owner_user_id`)                                    | [doc_email_draft](next.doc_email_draft.md) (`id`, `owner_user_id`)                                             |
| [doc_debrief_draft](next.doc_debrief_draft.md) (`debrief_id`, `owner_user_id`)                                       | [doc_turn](next.doc_turn.md) (`id`, `owner_user_id`)                                                           |
| [doc_debrief_draft](next.doc_debrief_draft.md) (`recipient_party_id`)                                                | [party](next.party.md) (`id`)                                                                                  |
| [doc_draft_rewrite](next.doc_draft_rewrite.md) (`owner_user_id`, `is_account_partner`)                               | [app_user](next.app_user.md) (`id`, `is_account_partner`)                                                      |
| [doc_email_draft](next.doc_email_draft.md) (`conversation_id`, `owner_user_id`)                                      | [doc_conversation](next.doc_conversation.md) (`id`, `owner_user_id`)                                           |
| [doc_email_draft](next.doc_email_draft.md) (`id`, `owner_user_id`)                                                   | [doc_turn](next.doc_turn.md) (`id`, `owner_user_id`)                                                           |
| [doc_email_draft](next.doc_email_draft.md) (`approval_id`)                                                           | [save_receipt](next.save_receipt.md) (`idempotency_key`)                                                       |
| [doc_email_draft](next.doc_email_draft.md) (`plan_line_key`)                                                         | [save_receipt](next.save_receipt.md) (`idempotency_key`)                                                       |
| [doc_event](next.doc_event.md) (`owner_user_id`)                                                                     | [app_user](next.app_user.md) (`id`)                                                                            |
| [doc_event](next.doc_event.md) (`job_id`)                                                                            | [doc_work](next.doc_work.md) (`id`)                                                                            |
| [doc_exclusion_rule](next.doc_exclusion_rule.md) (`owner_user_id`)                                                   | [app_user](next.app_user.md) (`id`)                                                                            |
| [doc_grant](next.doc_grant.md) (`id`, `owner_user_id`, `decision`)                                                   | [doc_approval_request](next.doc_approval_request.md) (`id`, `owner_user_id`, `decision`)                       |
| [doc_handled_deal_fact](next.doc_handled_deal_fact.md) (`source_activity_id`)                                        | [activity](next.activity.md) (`id`)                                                                            |
| [doc_handled_deal_fact](next.doc_handled_deal_fact.md) (`owner_user_id`, `is_account_partner`)                       | [app_user](next.app_user.md) (`id`, `is_account_partner`)                                                      |
| [doc_handled_deal_fact](next.doc_handled_deal_fact.md) (`undone_by_user_id`)                                         | [app_user](next.app_user.md) (`id`)                                                                            |
| [doc_handled_deal_fact](next.doc_handled_deal_fact.md) (`deal_id`)                                                   | [deal](next.deal.md) (`id`)                                                                                    |
| [doc_handled_deal_fact](next.doc_handled_deal_fact.md) (`doc_work_id`)                                               | [doc_work](next.doc_work.md) (`id`)                                                                            |
| [doc_handled_mail](next.doc_handled_mail.md) (`change_id`)                                                           | [change](next.change.md) (`id`)                                                                                |
| [doc_handled_mail](next.doc_handled_mail.md) (`activity_id`, `owner_user_id`)                                        | [email_mailbox](next.email_mailbox.md) (`activity_id`, `user_id`)                                              |
| [doc_handled_playbook_step](next.doc_handled_playbook_step.md) (`source_activity_id`)                                | [activity](next.activity.md) (`id`)                                                                            |
| [doc_handled_playbook_step](next.doc_handled_playbook_step.md) (`owner_user_id`, `is_account_partner`)               | [app_user](next.app_user.md) (`id`, `is_account_partner`)                                                      |
| [doc_handled_playbook_step](next.doc_handled_playbook_step.md) (`undone_by_user_id`)                                 | [app_user](next.app_user.md) (`id`)                                                                            |
| [doc_handled_playbook_step](next.doc_handled_playbook_step.md) (`deal_id`)                                           | [deal](next.deal.md) (`id`)                                                                                    |
| [doc_handled_playbook_step](next.doc_handled_playbook_step.md) (`deal_id`, `todo_key`)                               | [deal_todo_progress](next.deal_todo_progress.md) (`deal_id`, `todo_key`)                                       |
| [doc_handled_playbook_step](next.doc_handled_playbook_step.md) (`doc_work_id`)                                       | [doc_work](next.doc_work.md) (`id`)                                                                            |
| [doc_handled_playbook_step](next.doc_handled_playbook_step.md) (`todo_key`)                                          | [todo](next.todo.md) (`key`)                                                                                   |
| [doc_judgment_destination](next.doc_judgment_destination.md) (`deal_id`)                                             | [deal](next.deal.md) (`id`)                                                                                    |
| [doc_judgment_destination](next.doc_judgment_destination.md) (`job_id`, `job_kind`)                                  | [doc_judgment_job](next.doc_judgment_job.md) (`id`, `kind`)                                                    |
| [doc_judgment_destination](next.doc_judgment_destination.md) (`vendor_id`)                                           | [party](next.party.md) (`id`)                                                                                  |
| [doc_judgment_destination](next.doc_judgment_destination.md) (`vendor_id`, `vendor_role`)                            | [party_role](next.party_role.md) (`party_id`, `role`)                                                          |
| [doc_judgment_job](next.doc_judgment_job.md) (`owner_user_id`, `is_account_partner`)                                 | [app_user](next.app_user.md) (`id`, `is_account_partner`)                                                      |
| [doc_judgment_job](next.doc_judgment_job.md) (`follow_up_deal_id`)                                                   | [deal](next.deal.md) (`id`)                                                                                    |
| [doc_judgment_job](next.doc_judgment_job.md) (`id`, `first_destination`)                                             | [doc_judgment_destination](next.doc_judgment_destination.md) (`job_id`, `position`)                            |
| [doc_judgment_job](next.doc_judgment_job.md) (`activity_id`, `owner_user_id`)                                        | [email_mailbox](next.email_mailbox.md) (`activity_id`, `user_id`)                                              |
| [doc_knowledge_revision](next.doc_knowledge_revision.md) (`turn_id`)                                                 | [doc_turn](next.doc_turn.md) (`id`)                                                                            |
| [doc_knowledge_revision](next.doc_knowledge_revision.md) (`item_id`, `version`)                                      | [knowledge_revision](next.knowledge_revision.md) (`item_id`, `version`)                                        |
| [doc_link](next.doc_link.md) (`owner_user_id`, `is_account_partner`)                                                 | [app_user](next.app_user.md) (`id`, `is_account_partner`)                                                      |
| [doc_link_provider](next.doc_link_provider.md) (`owner_user_id`)                                                     | [doc_link](next.doc_link.md) (`owner_user_id`)                                                                 |
| [doc_local_filing](next.doc_local_filing.md) (`turn_id`, `owner_user_id`)                                            | [doc_turn](next.doc_turn.md) (`id`, `owner_user_id`)                                                           |
| [doc_memory_note](next.doc_memory_note.md) (`owner_user_id`)                                                         | [app_user](next.app_user.md) (`id`)                                                                            |
| [doc_model_choice](next.doc_model_choice.md) (`owner_user_id`, `is_account_partner`)                                 | [app_user](next.app_user.md) (`id`, `is_account_partner`)                                                      |
| [doc_nudge_draft](next.doc_nudge_draft.md) (`owner_user_id`)                                                         | [app_user](next.app_user.md) (`id`)                                                                            |
| [doc_nudge_draft](next.doc_nudge_draft.md) (`deal_id`)                                                               | [deal](next.deal.md) (`id`)                                                                                    |
| [doc_nudge_draft](next.doc_nudge_draft.md) (`draft_turn_id`, `owner_user_id`)                                        | [doc_email_draft](next.doc_email_draft.md) (`id`, `owner_user_id`)                                             |
| [doc_ontology_revision](next.doc_ontology_revision.md) (`turn_id`)                                                   | [doc_turn](next.doc_turn.md) (`id`)                                                                            |
| [doc_ontology_revision](next.doc_ontology_revision.md) (`release_key`, `kind`, `key`, `version`)                     | [ontology_release_revision](next.ontology_release_revision.md) (`release_key`, `kind`, `key`, `version`)       |
| [doc_preference](next.doc_preference.md) (`changed_by_user_id`, `is_account_partner`)                                | [app_user](next.app_user.md) (`id`, `is_account_partner`)                                                      |
| [doc_preference](next.doc_preference.md) (`owner_user_id`, `is_account_partner`)                                     | [app_user](next.app_user.md) (`id`, `is_account_partner`)                                                      |
| [doc_preference](next.doc_preference.md) (`key`, `scope`)                                                            | [doc_preference_key](next.doc_preference_key.md) (`key`, `scope`)                                              |
| [doc_preference](next.doc_preference.md) (`key`, `value`)                                                            | [doc_preference_option](next.doc_preference_option.md) (`key`, `value`)                                        |
| [doc_preference_key](next.doc_preference_key.md) (`key`, `default_value`)                                            | [doc_preference_option](next.doc_preference_option.md) (`key`, `value`)                                        |
| [doc_preference_learning](next.doc_preference_learning.md) (`user_id`)                                               | [app_user](next.app_user.md) (`id`)                                                                            |
| [doc_preference_option](next.doc_preference_option.md) (`key`)                                                       | [doc_preference_key](next.doc_preference_key.md) (`key`)                                                       |
| [doc_preference_signal](next.doc_preference_signal.md) (`user_id`)                                                   | [app_user](next.app_user.md) (`id`)                                                                            |
| [doc_provider_thread](next.doc_provider_thread.md) (`conversation_id`, `owner_user_id`)                              | [doc_conversation](next.doc_conversation.md) (`id`, `owner_user_id`)                                           |
| [doc_provider_thread](next.doc_provider_thread.md) (`last_synced_turn_id`, `owner_user_id`, `conversation_id`)       | [doc_turn](next.doc_turn.md) (`id`, `owner_user_id`, `conversation_id`)                                        |
| [doc_skill_push_event](next.doc_skill_push_event.md) (`user_id`, `event_key`)                                        | [home_update](next.home_update.md) (`user_id`, `event_key`)                                                    |
| [doc_skill_session](next.doc_skill_session.md) (`deal_id`)                                                           | [deal](next.deal.md) (`id`)                                                                                    |
| [doc_skill_session](next.doc_skill_session.md) (`conversation_id`, `owner_user_id`)                                  | [doc_conversation](next.doc_conversation.md) (`id`, `owner_user_id`)                                           |
| [doc_skill_session](next.doc_skill_session.md) (`conversation_id`, `completed_position`)                             | [doc_turn](next.doc_turn.md) (`conversation_id`, `position`)                                                   |
| [doc_skill_session](next.doc_skill_session.md) (`lead_id`, `lead_role`)                                              | [party_role](next.party_role.md) (`party_id`, `role`)                                                          |
| [doc_skill_session](next.doc_skill_session.md) (`vendor_id`, `vendor_role`)                                          | [party_role](next.party_role.md) (`party_id`, `role`)                                                          |
| [doc_standing_job](next.doc_standing_job.md) (`owner_user_id`, `is_account_partner`)                                 | [app_user](next.app_user.md) (`id`, `is_account_partner`)                                                      |
| [doc_standing_job](next.doc_standing_job.md) (`conversation_id`, `owner_user_id`)                                    | [doc_conversation](next.doc_conversation.md) (`id`, `owner_user_id`)                                           |
| [doc_standing_occurrence](next.doc_standing_occurrence.md) (`conversation_id`, `owner_user_id`)                      | [doc_conversation](next.doc_conversation.md) (`id`, `owner_user_id`)                                           |
| [doc_standing_occurrence](next.doc_standing_occurrence.md) (`result_conversation_id`, `owner_user_id`)               | [doc_conversation](next.doc_conversation.md) (`id`, `owner_user_id`)                                           |
| [doc_standing_occurrence](next.doc_standing_occurrence.md) (`job_id`, `owner_user_id`)                               | [doc_standing_job](next.doc_standing_job.md) (`id`, `owner_user_id`)                                           |
| [doc_standing_occurrence](next.doc_standing_occurrence.md) (`turn_id`, `owner_user_id`)                              | [doc_turn](next.doc_turn.md) (`id`, `owner_user_id`)                                                           |
| [doc_turn](next.doc_turn.md) (`conversation_id`, `owner_user_id`)                                                    | [doc_conversation](next.doc_conversation.md) (`id`, `owner_user_id`)                                           |
| [doc_turn](next.doc_turn.md) (`confirmation_key`)                                                                    | [save_receipt](next.save_receipt.md) (`idempotency_key`)                                                       |
| [doc_turn_attachment](next.doc_turn_attachment.md) (`turn_id`, `owner_user_id`)                                      | [doc_turn](next.doc_turn.md) (`id`, `owner_user_id`)                                                           |
| [doc_voice_curator](next.doc_voice_curator.md) (`user_id`, `partner`)                                                | [app_user](next.app_user.md) (`id`, `is_account_partner`)                                                      |
| [doc_voice_private](next.doc_voice_private.md) (`activity_id`, `owner_user_id`)                                      | [email_mailbox](next.email_mailbox.md) (`activity_id`, `user_id`)                                              |
| [doc_watch](next.doc_watch.md) (`owner_user_id`, `is_account_partner`)                                               | [app_user](next.app_user.md) (`id`, `is_account_partner`)                                                      |
| [doc_work](next.doc_work.md) (`decided_by_user_id`)                                                                  | [app_user](next.app_user.md) (`id`)                                                                            |
| [doc_work](next.doc_work.md) (`owner_user_id`)                                                                       | [app_user](next.app_user.md) (`id`)                                                                            |
| [doc_work](next.doc_work.md) (`event_id`)                                                                            | [doc_event](next.doc_event.md) (`id`)                                                                          |
| [email_template_part](next.email_template_part.md) (`variant_id`)                                                    | [email_template_variant](next.email_template_variant.md) (`id`)                                                |
| [email_template_trigger](next.email_template_trigger.md) (`template_key`)                                            | [email_template](next.email_template.md) (`key`)                                                               |
| [email_template_variant](next.email_template_variant.md) (`template_key`)                                            | [email_template](next.email_template.md) (`key`)                                                               |
| [home_update](next.home_update.md) (`doc_child_job_id`, `user_id`, `doc_conversation_id`, `doc_turn_id`, `lead_id`)  | [doc_child_job](next.doc_child_job.md) (`id`, `owner_user_id`, `conversation_id`, `parent_turn_id`, `lead_id`) |
| [home_update](next.home_update.md) (`doc_turn_id`, `user_id`, `doc_conversation_id`)                                 | [doc_turn](next.doc_turn.md) (`id`, `owner_user_id`, `conversation_id`)                                        |
| [introduction](next.introduction.md) (`source_job_id`)                                                               | [doc_judgment_job](next.doc_judgment_job.md) (`id`)                                                            |
| [knowledge_concept_link](next.knowledge_concept_link.md) (`email_template_key`)                                      | [email_template](next.email_template.md) (`key`)                                                               |
| [proposal](next.proposal.md) (`doc_work_id`)                                                                         | [doc_work](next.doc_work.md) (`id`)                                                                            |
| [reply_draft](next.reply_draft.md) (`confirmed_doc_turn_id`, `owner_user_id`)                                        | [doc_turn](next.doc_turn.md) (`id`, `owner_user_id`)                                                           |
| [reply_draft](next.reply_draft.md) (`doc_work_id`)                                                                   | [doc_work](next.doc_work.md) (`id`)                                                                            |
| [reply_draft_release](next.reply_draft_release.md) (`doc_email_draft_id`, `mailbox_user_id`)                         | [doc_email_draft](next.doc_email_draft.md) (`id`, `owner_user_id`)                                             |
| [weekly_call_input](next.weekly_call_input.md) (`extraction_work_id`)                                                | [doc_work](next.doc_work.md) (`id`)                                                                            |
| [weekly_update](next.weekly_update.md) (`event_id`)                                                                  | [doc_event](next.doc_event.md) (`id`)                                                                          |
| [weekly_update](next.weekly_update.md) (`turn_id`, `owner_user_id`)                                                  | [doc_turn](next.doc_turn.md) (`id`, `owner_user_id`)                                                           |

## Connects to

Numbers count foreign keys between the two areas.

[Activity](viewpoint-activity.md) (3) · [Changes and preferences](viewpoint-changes-preferences.md) (5) · [Deals](viewpoint-deals.md) (7) · [Email](viewpoint-email.md) (7) · [Home and calendar](viewpoint-home-calendar.md) (3) · [Knowledge](viewpoint-knowledge.md) (2) · [Offers](viewpoint-offers.md) (1) · [Ontology](viewpoint-ontology.md) (1) · [People](viewpoint-people.md) (3) · [Relationships](viewpoint-relationships.md) (4) · [Users and jobs](viewpoint-users-jobs.md) (27) · [Weekly call](viewpoint-weekly-call.md) (3) · [Workflows](viewpoint-workflows.md) (2)

## Tables

- [Claude proposal](next.claude_proposal.md)
- [Doc action policy](next.doc_action_policy.md)
- [Doc action preference](next.doc_action_preference.md)
- [Doc approval request](next.doc_approval_request.md)
- [Doc brief](next.doc_brief.md)
- [Doc chat share](next.doc_chat_share.md)
- [Doc child job](next.doc_child_job.md)
- [Doc conversation](next.doc_conversation.md)
- [Doc deal decision](next.doc_deal_decision.md)
- [Doc debrief draft](next.doc_debrief_draft.md)
- [Doc nudge draft](next.doc_nudge_draft.md)
- [Doc email draft](next.doc_email_draft.md)
- [Doc event](next.doc_event.md)
- [Doc grant](next.doc_grant.md)
- [Doc skill push event](next.doc_skill_push_event.md)
- [Doc judgment destination](next.doc_judgment_destination.md)
- [Doc judgment job](next.doc_judgment_job.md)
- [Follow up dispatch](next.follow_up_dispatch.md)
- [Doc link](next.doc_link.md)
- [Doc link provider](next.doc_link_provider.md)
- [Doc local filing](next.doc_local_filing.md)
- [Doc model choice](next.doc_model_choice.md)
- [Doc provider thread](next.doc_provider_thread.md)
- [Doc skill session](next.doc_skill_session.md)
- [Doc standing job](next.doc_standing_job.md)
- [Doc standing occurrence](next.doc_standing_occurrence.md)
- [Doc turn](next.doc_turn.md)
- [Doc turn attachment](next.doc_turn_attachment.md)
- [Doc draft rewrite](next.doc_draft_rewrite.md)
- [Doc memory note](next.doc_memory_note.md)
- [Doc exclusion rule](next.doc_exclusion_rule.md)
- [Doc preference](next.doc_preference.md)
- [Doc preference key](next.doc_preference_key.md)
- [Doc preference learning](next.doc_preference_learning.md)
- [Doc preference option](next.doc_preference_option.md)
- [Doc preference signal](next.doc_preference_signal.md)
- [Doc handled mail](next.doc_handled_mail.md)
- [Doc handled playbook step](next.doc_handled_playbook_step.md)
- [Doc handled deal fact](next.doc_handled_deal_fact.md)
- [Doc voice curator](next.doc_voice_curator.md)
- [Doc voice private](next.doc_voice_private.md)
- [Doc voice house](next.doc_voice_house.md)
- [Doc work](next.doc_work.md)
- [Doc watch](next.doc_watch.md)
- [Doc knowledge revision](next.doc_knowledge_revision.md)
- [Doc ontology revision](next.doc_ontology_revision.md)
- [Email template](next.email_template.md)
- [Email template part](next.email_template_part.md)
- [Email template trigger](next.email_template_trigger.md)
- [Email template variant](next.email_template_variant.md)
