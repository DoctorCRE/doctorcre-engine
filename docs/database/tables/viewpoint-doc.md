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

### Doc handled deal contact

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Doc handled deal contact"]
  n0["Activity (area)"]
  center --- n0
  n1["Deals (area)"]
  center --- n1
  n2["Doc work"]
  center --- n2
  n3["People (area)"]
  center --- n3
  n4["Relationships (area)"]
  center --- n4
  n5["Users and jobs (area)"]
  center --- n5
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
  n1["Doc handled deal contact"]
  center --- n1
  n2["Doc handled deal fact"]
  center --- n2
  n3["Doc handled playbook step"]
  center --- n3
  n4["Email (area)"]
  center --- n4
  n5["Offers (area)"]
  center --- n5
  n6["Users and jobs (area)"]
  center --- n6
  n7["Weekly call (area)"]
  center --- n7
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

| From table and columns                                                                       | To table and columns                                                                  |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| claude_proposal (`owner_user_id`, `owner_is_partner`)                                        | app_user (`id`, `is_account_partner`)                                                 |
| doc_action_preference (`owner_user_id`, `is_account_partner`)                                | app_user (`id`, `is_account_partner`)                                                 |
| doc_action_preference (`action_kind`)                                                        | doc_action_policy (`action_kind`)                                                     |
| doc_approval_request (`turn_id`, `owner_user_id`)                                            | doc_turn (`id`, `owner_user_id`)                                                      |
| doc_brief (`owner_user_id`)                                                                  | app_user (`id`)                                                                       |
| doc_chat_share (`recipient_user_id`, `is_account_partner`)                                   | app_user (`id`, `is_account_partner`)                                                 |
| doc_chat_share (`conversation_id`, `owner_user_id`)                                          | doc_conversation (`id`, `owner_user_id`)                                              |
| doc_child_job (`retry_of`, `owner_user_id`, `conversation_id`, `parent_turn_id`, `lead_id`)  | doc_child_job (`id`, `owner_user_id`, `conversation_id`, `parent_turn_id`, `lead_id`) |
| doc_child_job (`parent_turn_id`, `owner_user_id`, `conversation_id`)                         | doc_turn (`id`, `owner_user_id`, `conversation_id`)                                   |
| doc_child_job (`lead_id`)                                                                    | party (`id`)                                                                          |
| doc_conversation (`owner_user_id`, `is_account_partner`)                                     | app_user (`id`, `is_account_partner`)                                                 |
| doc_conversation (`forked_from_conversation_id`, `owner_user_id`)                            | doc_conversation (`id`, `owner_user_id`)                                              |
| doc_conversation (`forked_from_turn_id`, `owner_user_id`)                                    | doc_turn (`id`, `owner_user_id`)                                                      |
| doc_deal_decision (`activity_id`)                                                            | activity (`id`)                                                                       |
| doc_deal_decision (`owner_user_id`)                                                          | app_user (`id`)                                                                       |
| doc_deal_decision (`note_change_id`)                                                         | change (`id`)                                                                         |
| doc_deal_decision (`deal_id`)                                                                | deal (`id`)                                                                           |
| doc_deal_decision (`client_turn_id`, `owner_user_id`)                                        | doc_email_draft (`id`, `owner_user_id`)                                               |
| doc_deal_decision (`reply_id`, `owner_user_id`)                                              | reply_draft (`id`, `owner_user_id`)                                                   |
| doc_debrief_draft (`draft_turn_id`, `owner_user_id`)                                         | doc_email_draft (`id`, `owner_user_id`)                                               |
| doc_debrief_draft (`debrief_id`, `owner_user_id`)                                            | doc_turn (`id`, `owner_user_id`)                                                      |
| doc_debrief_draft (`recipient_party_id`)                                                     | party (`id`)                                                                          |
| doc_draft_rewrite (`owner_user_id`, `is_account_partner`)                                    | app_user (`id`, `is_account_partner`)                                                 |
| doc_email_draft (`conversation_id`, `owner_user_id`)                                         | doc_conversation (`id`, `owner_user_id`)                                              |
| doc_email_draft (`id`, `owner_user_id`)                                                      | doc_turn (`id`, `owner_user_id`)                                                      |
| doc_email_draft (`approval_id`)                                                              | save_receipt (`idempotency_key`)                                                      |
| doc_email_draft (`plan_line_key`)                                                            | save_receipt (`idempotency_key`)                                                      |
| doc_event (`owner_user_id`)                                                                  | app_user (`id`)                                                                       |
| doc_event (`job_id`)                                                                         | doc_work (`id`)                                                                       |
| doc_exclusion_rule (`owner_user_id`)                                                         | app_user (`id`)                                                                       |
| doc_grant (`id`, `owner_user_id`, `decision`)                                                | doc_approval_request (`id`, `owner_user_id`, `decision`)                              |
| doc_handled_deal_contact (`identity_activity_id`)                                            | activity (`id`)                                                                       |
| doc_handled_deal_contact (`role_activity_id`)                                                | activity (`id`)                                                                       |
| doc_handled_deal_contact (`source_activity_id`)                                              | activity (`id`)                                                                       |
| doc_handled_deal_contact (`owner_user_id`, `is_account_partner`)                             | app_user (`id`, `is_account_partner`)                                                 |
| doc_handled_deal_contact (`undone_by_user_id`)                                               | app_user (`id`)                                                                       |
| doc_handled_deal_contact (`deal_id`)                                                         | deal (`id`)                                                                           |
| doc_handled_deal_contact (`doc_work_id`)                                                     | doc_work (`id`)                                                                       |
| doc_handled_deal_contact (`created_company_id`)                                              | party (`id`)                                                                          |
| doc_handled_deal_contact (`party_id`)                                                        | party (`id`)                                                                          |
| doc_handled_deal_contact (`role`)                                                            | role (`slug`)                                                                         |
| doc_handled_deal_fact (`source_activity_id`)                                                 | activity (`id`)                                                                       |
| doc_handled_deal_fact (`owner_user_id`, `is_account_partner`)                                | app_user (`id`, `is_account_partner`)                                                 |
| doc_handled_deal_fact (`undone_by_user_id`)                                                  | app_user (`id`)                                                                       |
| doc_handled_deal_fact (`deal_id`)                                                            | deal (`id`)                                                                           |
| doc_handled_deal_fact (`doc_work_id`)                                                        | doc_work (`id`)                                                                       |
| doc_handled_mail (`change_id`)                                                               | change (`id`)                                                                         |
| doc_handled_mail (`activity_id`, `owner_user_id`)                                            | email_mailbox (`activity_id`, `user_id`)                                              |
| doc_handled_playbook_step (`source_activity_id`)                                             | activity (`id`)                                                                       |
| doc_handled_playbook_step (`owner_user_id`, `is_account_partner`)                            | app_user (`id`, `is_account_partner`)                                                 |
| doc_handled_playbook_step (`undone_by_user_id`)                                              | app_user (`id`)                                                                       |
| doc_handled_playbook_step (`deal_id`)                                                        | deal (`id`)                                                                           |
| doc_handled_playbook_step (`deal_id`, `todo_key`)                                            | deal_todo_progress (`deal_id`, `todo_key`)                                            |
| doc_handled_playbook_step (`doc_work_id`)                                                    | doc_work (`id`)                                                                       |
| doc_handled_playbook_step (`todo_key`)                                                       | todo (`key`)                                                                          |
| doc_judgment_destination (`deal_id`)                                                         | deal (`id`)                                                                           |
| doc_judgment_destination (`job_id`, `job_kind`)                                              | doc_judgment_job (`id`, `kind`)                                                       |
| doc_judgment_destination (`vendor_id`)                                                       | party (`id`)                                                                          |
| doc_judgment_destination (`vendor_id`, `vendor_role`)                                        | party_role (`party_id`, `role`)                                                       |
| doc_judgment_job (`owner_user_id`, `is_account_partner`)                                     | app_user (`id`, `is_account_partner`)                                                 |
| doc_judgment_job (`follow_up_deal_id`)                                                       | deal (`id`)                                                                           |
| doc_judgment_job (`id`, `first_destination`)                                                 | doc_judgment_destination (`job_id`, `position`)                                       |
| doc_judgment_job (`activity_id`, `owner_user_id`)                                            | email_mailbox (`activity_id`, `user_id`)                                              |
| doc_knowledge_revision (`turn_id`)                                                           | doc_turn (`id`)                                                                       |
| doc_knowledge_revision (`item_id`, `version`)                                                | knowledge_revision (`item_id`, `version`)                                             |
| doc_link (`owner_user_id`, `is_account_partner`)                                             | app_user (`id`, `is_account_partner`)                                                 |
| doc_link_provider (`owner_user_id`)                                                          | doc_link (`owner_user_id`)                                                            |
| doc_local_filing (`turn_id`, `owner_user_id`)                                                | doc_turn (`id`, `owner_user_id`)                                                      |
| doc_memory_note (`owner_user_id`)                                                            | app_user (`id`)                                                                       |
| doc_model_choice (`owner_user_id`, `is_account_partner`)                                     | app_user (`id`, `is_account_partner`)                                                 |
| doc_nudge_draft (`owner_user_id`)                                                            | app_user (`id`)                                                                       |
| doc_nudge_draft (`deal_id`)                                                                  | deal (`id`)                                                                           |
| doc_nudge_draft (`draft_turn_id`, `owner_user_id`)                                           | doc_email_draft (`id`, `owner_user_id`)                                               |
| doc_ontology_revision (`turn_id`)                                                            | doc_turn (`id`)                                                                       |
| doc_ontology_revision (`release_key`, `kind`, `key`, `version`)                              | ontology_release_revision (`release_key`, `kind`, `key`, `version`)                   |
| doc_preference (`changed_by_user_id`, `is_account_partner`)                                  | app_user (`id`, `is_account_partner`)                                                 |
| doc_preference (`owner_user_id`, `is_account_partner`)                                       | app_user (`id`, `is_account_partner`)                                                 |
| doc_preference (`key`, `scope`)                                                              | doc_preference_key (`key`, `scope`)                                                   |
| doc_preference (`key`, `value`)                                                              | doc_preference_option (`key`, `value`)                                                |
| doc_preference_key (`key`, `default_value`)                                                  | doc_preference_option (`key`, `value`)                                                |
| doc_preference_learning (`user_id`)                                                          | app_user (`id`)                                                                       |
| doc_preference_option (`key`)                                                                | doc_preference_key (`key`)                                                            |
| doc_preference_signal (`user_id`)                                                            | app_user (`id`)                                                                       |
| doc_provider_thread (`conversation_id`, `owner_user_id`)                                     | doc_conversation (`id`, `owner_user_id`)                                              |
| doc_provider_thread (`last_synced_turn_id`, `owner_user_id`, `conversation_id`)              | doc_turn (`id`, `owner_user_id`, `conversation_id`)                                   |
| doc_skill_push_event (`user_id`, `event_key`)                                                | home_update (`user_id`, `event_key`)                                                  |
| doc_skill_session (`deal_id`)                                                                | deal (`id`)                                                                           |
| doc_skill_session (`conversation_id`, `owner_user_id`)                                       | doc_conversation (`id`, `owner_user_id`)                                              |
| doc_skill_session (`conversation_id`, `completed_position`)                                  | doc_turn (`conversation_id`, `position`)                                              |
| doc_skill_session (`lead_id`, `lead_role`)                                                   | party_role (`party_id`, `role`)                                                       |
| doc_skill_session (`vendor_id`, `vendor_role`)                                               | party_role (`party_id`, `role`)                                                       |
| doc_standing_job (`owner_user_id`, `is_account_partner`)                                     | app_user (`id`, `is_account_partner`)                                                 |
| doc_standing_job (`conversation_id`, `owner_user_id`)                                        | doc_conversation (`id`, `owner_user_id`)                                              |
| doc_standing_occurrence (`conversation_id`, `owner_user_id`)                                 | doc_conversation (`id`, `owner_user_id`)                                              |
| doc_standing_occurrence (`result_conversation_id`, `owner_user_id`)                          | doc_conversation (`id`, `owner_user_id`)                                              |
| doc_standing_occurrence (`job_id`, `owner_user_id`)                                          | doc_standing_job (`id`, `owner_user_id`)                                              |
| doc_standing_occurrence (`turn_id`, `owner_user_id`)                                         | doc_turn (`id`, `owner_user_id`)                                                      |
| doc_turn (`conversation_id`, `owner_user_id`)                                                | doc_conversation (`id`, `owner_user_id`)                                              |
| doc_turn (`confirmation_key`)                                                                | save_receipt (`idempotency_key`)                                                      |
| doc_turn_attachment (`turn_id`, `owner_user_id`)                                             | doc_turn (`id`, `owner_user_id`)                                                      |
| doc_voice_curator (`user_id`, `partner`)                                                     | app_user (`id`, `is_account_partner`)                                                 |
| doc_voice_private (`activity_id`, `owner_user_id`)                                           | email_mailbox (`activity_id`, `user_id`)                                              |
| doc_watch (`owner_user_id`, `is_account_partner`)                                            | app_user (`id`, `is_account_partner`)                                                 |
| doc_work (`decided_by_user_id`)                                                              | app_user (`id`)                                                                       |
| doc_work (`owner_user_id`)                                                                   | app_user (`id`)                                                                       |
| doc_work (`event_id`)                                                                        | doc_event (`id`)                                                                      |
| email_template_part (`variant_id`)                                                           | email_template_variant (`id`)                                                         |
| email_template_trigger (`template_key`)                                                      | email_template (`key`)                                                                |
| email_template_variant (`template_key`)                                                      | email_template (`key`)                                                                |
| home_update (`doc_child_job_id`, `user_id`, `doc_conversation_id`, `doc_turn_id`, `lead_id`) | doc_child_job (`id`, `owner_user_id`, `conversation_id`, `parent_turn_id`, `lead_id`) |
| home_update (`doc_turn_id`, `user_id`, `doc_conversation_id`)                                | doc_turn (`id`, `owner_user_id`, `conversation_id`)                                   |
| introduction (`source_job_id`)                                                               | doc_judgment_job (`id`)                                                               |
| knowledge_concept_link (`email_template_key`)                                                | email_template (`key`)                                                                |
| proposal (`doc_work_id`)                                                                     | doc_work (`id`)                                                                       |
| reply_draft (`confirmed_doc_turn_id`, `owner_user_id`)                                       | doc_turn (`id`, `owner_user_id`)                                                      |
| reply_draft (`doc_work_id`)                                                                  | doc_work (`id`)                                                                       |
| reply_draft_release (`doc_email_draft_id`, `mailbox_user_id`)                                | doc_email_draft (`id`, `owner_user_id`)                                               |
| weekly_call_input (`extraction_work_id`)                                                     | doc_work (`id`)                                                                       |
| weekly_update (`event_id`)                                                                   | doc_event (`id`)                                                                      |
| weekly_update (`turn_id`, `owner_user_id`)                                                   | doc_turn (`id`, `owner_user_id`)                                                      |

## Connects to

Numbers count foreign keys between the two areas.

[Activity](viewpoint-activity.md) (6) · [Changes and preferences](viewpoint-changes-preferences.md) (5) · [Deals](viewpoint-deals.md) (8) · [Email](viewpoint-email.md) (7) · [Home and calendar](viewpoint-home-calendar.md) (3) · [Knowledge](viewpoint-knowledge.md) (2) · [Offers](viewpoint-offers.md) (1) · [Ontology](viewpoint-ontology.md) (1) · [People](viewpoint-people.md) (5) · [Relationships](viewpoint-relationships.md) (5) · [Users and jobs](viewpoint-users-jobs.md) (29) · [Weekly call](viewpoint-weekly-call.md) (3) · [Workflows](viewpoint-workflows.md) (2)

## Tables

- claude_proposal
- doc_action_policy
- doc_action_preference
- doc_approval_request
- doc_brief
- doc_chat_share
- doc_child_job
- doc_conversation
- doc_deal_decision
- doc_debrief_draft
- doc_nudge_draft
- doc_email_draft
- doc_event
- doc_grant
- doc_skill_push_event
- doc_judgment_destination
- doc_judgment_job
- follow_up_dispatch
- doc_link
- doc_link_provider
- doc_local_filing
- doc_model_choice
- doc_provider_thread
- doc_skill_session
- doc_standing_job
- doc_standing_occurrence
- doc_turn
- doc_turn_attachment
- doc_draft_rewrite
- doc_memory_note
- doc_exclusion_rule
- doc_preference
- doc_preference_key
- doc_preference_learning
- doc_preference_option
- doc_preference_signal
- doc_handled_mail
- doc_handled_playbook_step
- doc_handled_deal_fact
- doc_handled_deal_contact
- doc_voice_curator
- doc_voice_private
- doc_voice_house
- doc_work
- doc_watch
- doc_knowledge_revision
- doc_ontology_revision
- email_template
- email_template_part
- email_template_trigger
- email_template_variant
