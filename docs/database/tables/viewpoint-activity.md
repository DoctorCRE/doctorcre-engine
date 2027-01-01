# Activity

Each line shows a connection. The foreign keys below name the exact columns.

### Activity

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Activity"]
  n0["Activity about"]
  center --- n0
  n1["Activity document citation"]
  center --- n1
  n2["Call capture session"]
  center --- n2
  n3["Call purpose"]
  center --- n3
  n4["Client portal (area)"]
  center --- n4
  n5["Deals (area)"]
  center --- n5
  n6["Doc (area)"]
  center --- n6
  n7["Email (area)"]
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
  center["Activity"]
  n0["Home and calendar (area)"]
  center --- n0
  n1["Knowledge (area)"]
  center --- n1
  n2["Leads (area)"]
  center --- n2
  n3["Next step"]
  center --- n3
  n4["Offers (area)"]
  center --- n4
  n5["People (area)"]
  center --- n5
  n6["Relationships (area)"]
  center --- n6
  n7["Tours (area)"]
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
  center["Activity"]
  n0["Users and jobs (area)"]
  center --- n0
  n1["Weekly call (area)"]
  center --- n1
```

### Activity about

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Activity about"]
  n0["Activity"]
  center --- n0
  n1["Activity document citation"]
  center --- n1
  n2["Deals (area)"]
  center --- n2
  n3["Home and calendar (area)"]
  center --- n3
  n4["Leads (area)"]
  center --- n4
  n5["Next step"]
  center --- n5
  n6["Offers (area)"]
  center --- n6
  n7["People (area)"]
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
  center["Activity about"]
  n0["Property (area)"]
  center --- n0
  n1["Tours (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Activity document citation

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Activity document citation"]
  n0["Activity"]
  center --- n0
  n1["Activity about"]
  center --- n1
  n2["Documents (area)"]
  center --- n2
  n3["Users and jobs (area)"]
  center --- n3
```

### Call capture deal

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Call capture deal"]
  n0["Call capture effect"]
  center --- n0
  n1["Call capture recipient"]
  center --- n1
  n2["Call capture session"]
  center --- n2
```

### Call capture effect

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Call capture effect"]
  n0["Call capture deal"]
  center --- n0
  n1["Call capture recipient"]
  center --- n1
  n2["Offers (area)"]
  center --- n2
```

### Call capture recipient

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Call capture recipient"]
  n0["Call capture deal"]
  center --- n0
  n1["Call capture effect"]
  center --- n1
```

### Call capture session

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Call capture session"]
  n0["Activity"]
  center --- n0
  n1["Call capture deal"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Call purpose

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Call purpose"]
  n0["Activity"]
  center --- n0
  n1["Deals (area)"]
  center --- n1
  n2["Workflows (area)"]
  center --- n2
```

### Deal attention alert

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal attention alert"]
  n0["Deals (area)"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Next step

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Next step"]
  n0["Activity"]
  center --- n0
  n1["Activity about"]
  center --- n1
  n2["Deals (area)"]
  center --- n2
  n3["Home and calendar (area)"]
  center --- n3
  center --- center
  n5["Offers (area)"]
  center --- n5
  n6["People (area)"]
  center --- n6
  n7["Property (area)"]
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
  center["Next step"]
  n0["Relationships (area)"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

## Foreign keys

| From table and columns                                                     | To table and columns                                                |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| activity (`calendar_review_user_id`)                                       | app_user (`id`)                                                     |
| activity (`call_owner_user_id`)                                            | app_user (`id`)                                                     |
| activity (`changed_by_user_id`)                                            | app_user (`id`)                                                     |
| activity (`changed_for_user_id`)                                           | app_user (`id`)                                                     |
| activity (`changed_by_job`)                                                | job (`slug`)                                                        |
| activity (`from_party_id`)                                                 | party (`id`)                                                        |
| activity_about (`activity_id`)                                             | activity (`id`)                                                     |
| activity_about (`changed_by_user_id`)                                      | app_user (`id`)                                                     |
| activity_about (`changed_for_user_id`)                                     | app_user (`id`)                                                     |
| activity_about (`deal_id`)                                                 | deal (`id`)                                                         |
| activity_about (`changed_by_job`)                                          | job (`slug`)                                                        |
| activity_about (`party_id`)                                                | party (`id`)                                                        |
| activity_about (`property_id`)                                             | property (`id`)                                                     |
| activity_document_citation (`activity_id`, `activity_kind`)                | activity (`id`, `kind`)                                             |
| activity_document_citation (`activity_id`, `deal_id`)                      | activity_about (`activity_id`, `deal_id`)                           |
| activity_document_citation (`changed_by_user_id`)                          | app_user (`id`)                                                     |
| activity_document_citation (`changed_for_user_id`)                         | app_user (`id`)                                                     |
| activity_document_citation (`comment_id`)                                  | deal_document_comment (`id`)                                        |
| activity_document_citation (`document_id`, `deal_id`)                      | document (`id`, `deal_id`)                                          |
| activity_document_citation (`extraction_id`)                               | document_extraction (`id`)                                          |
| activity_document_citation (`changed_by_job`)                              | job (`slug`)                                                        |
| call_capture_deal (`source_session_id`)                                    | call_capture_session (`source_session_id`)                          |
| call_capture_effect (`source_session_id`, `deal_id`)                       | call_capture_deal (`source_session_id`, `deal_id`)                  |
| call_capture_effect (`source_session_id`, `deal_id`, `recipient_party_id`) | call_capture_recipient (`source_session_id`, `deal_id`, `party_id`) |
| call_capture_effect (`proposal_id`)                                        | proposal (`id`)                                                     |
| call_capture_recipient (`source_session_id`, `deal_id`)                    | call_capture_deal (`source_session_id`, `deal_id`)                  |
| call_capture_session (`activity_id`)                                       | activity (`id`)                                                     |
| call_capture_session (`owner_user_id`)                                     | app_user (`id`)                                                     |
| call_purpose (`activity_id`, `activity_kind`)                              | activity (`id`, `kind`)                                             |
| call_purpose (`deal_id`)                                                   | deal (`id`)                                                         |
| call_purpose (`todo_key`)                                                  | todo (`key`)                                                        |
| connector_ask (`next_step_id`)                                             | next_step (`id`)                                                    |
| deal_attention_alert (`owner_user_id`)                                     | app_user (`id`)                                                     |
| deal_attention_alert (`deal_id`)                                           | deal (`id`)                                                         |
| deal_phase_change (`call_activity_id`, `call_kind`)                        | activity (`id`, `kind`)                                             |
| deal_phase_change (`call_activity_id`, `deal_id`)                          | activity_about (`activity_id`, `deal_id`)                           |
| doc_deal_decision (`activity_id`)                                          | activity (`id`)                                                     |
| doc_handled_deal_contact (`identity_activity_id`)                          | activity (`id`)                                                     |
| doc_handled_deal_contact (`role_activity_id`)                              | activity (`id`)                                                     |
| doc_handled_deal_contact (`source_activity_id`)                            | activity (`id`)                                                     |
| doc_handled_deal_fact (`source_activity_id`)                               | activity (`id`)                                                     |
| doc_handled_playbook_step (`source_activity_id`)                           | activity (`id`)                                                     |
| email (`activity_id`, `activity_kind`)                                     | activity (`id`, `kind`)                                             |
| home_mark (`call_follow_up_id`)                                            | next_step (`home_call_follow_up_id`)                                |
| home_mark (`next_step_id`)                                                 | next_step (`home_step_id`)                                          |
| introduction_dismissal (`activity_id`)                                     | activity (`id`)                                                     |
| knowledge_source (`activity_id`)                                           | activity (`id`)                                                     |
| lead_email_source (`activity_id`, `party_id`)                              | activity_about (`activity_id`, `party_id`)                          |
| lead_opportunity_review (`qualification_activity_id`)                      | activity (`id`)                                                     |
| lead_stage_move (`activity_id`)                                            | activity (`id`)                                                     |
| lead_stage_move (`activity_id`, `party_id`)                                | activity_about (`activity_id`, `party_id`)                          |
| next_step (`call_activity_id`, `call_kind`)                                | activity (`id`, `kind`)                                             |
| next_step (`call_activity_id`, `deal_id`)                                  | activity_about (`activity_id`, `deal_id`)                           |
| next_step (`changed_by_user_id`)                                           | app_user (`id`)                                                     |
| next_step (`changed_for_user_id`)                                          | app_user (`id`)                                                     |
| next_step (`deal_id`)                                                      | deal (`id`)                                                         |
| next_step (`changed_by_job`)                                               | job (`slug`)                                                        |
| next_step (`repeat_predecessor_id`)                                        | next_step (`id`)                                                    |
| next_step (`call_contact_party_id`)                                        | party (`id`)                                                        |
| next_step (`owner_party_id`)                                               | party (`id`)                                                        |
| next_step (`party_id`)                                                     | party (`id`)                                                        |
| next_step (`property_id`)                                                  | property (`id`)                                                     |
| partner_ask (`note_id`, `note_kind`)                                       | activity (`id`, `kind`)                                             |
| partner_ask (`reply_id`, `note_kind`)                                      | activity (`id`, `kind`)                                             |
| partner_ask (`note_id`, `deal_id`)                                         | activity_about (`activity_id`, `deal_id`)                           |
| partner_ask (`note_id`, `party_id`)                                        | activity_about (`activity_id`, `party_id`)                          |
| partner_ask (`reply_id`, `deal_id`)                                        | activity_about (`activity_id`, `deal_id`)                           |
| partner_ask (`reply_id`, `party_id`)                                       | activity_about (`activity_id`, `party_id`)                          |
| partner_ask (`result_step_id`, `deal_id`)                                  | next_step (`id`, `deal_id`)                                         |
| partner_ask (`result_step_id`, `party_id`)                                 | next_step (`id`, `party_id`)                                        |
| partner_ask (`step_id`, `deal_id`)                                         | next_step (`id`, `deal_id`)                                         |
| partner_ask (`step_id`, `party_id`)                                        | next_step (`id`, `party_id`)                                        |
| portal_message (`activity_id`)                                             | activity (`id`)                                                     |
| portal_upload (`activity_id`)                                              | activity (`id`)                                                     |
| proposal (`activity_id`, `activity_kind`)                                  | activity (`id`, `kind`)                                             |
| proposal (`activity_id`, `call_deal_id`)                                   | activity_about (`activity_id`, `deal_id`)                           |
| proposal (`activity_id`, `held_deal_id`)                                   | activity_about (`activity_id`, `deal_id`)                           |
| proposal (`activity_id`, `party_id`)                                       | activity_about (`activity_id`, `party_id`)                          |
| proposal (`merged_step_id`)                                                | next_step (`id`)                                                    |
| proposal (`next_step_id`, `deal_id`)                                       | next_step (`id`, `deal_id`)                                         |
| tour_plan (`completed_activity_id`, `completed_activity_kind`)             | activity (`id`, `kind`)                                             |
| tour_plan (`completed_activity_id`, `deal_id`)                             | activity_about (`activity_id`, `deal_id`)                           |
| weekly_call_excerpt (`note_activity_id`, `note_kind`)                      | activity (`id`, `kind`)                                             |

## Connects to

Numbers count foreign keys between the two areas.

[Client portal](viewpoint-client-portal.md) (2) · [Deals](viewpoint-deals.md) (6) · [Doc](viewpoint-doc.md) (6) · [Documents](viewpoint-documents.md) (3) · [Email](viewpoint-email.md) (1) · [Home and calendar](viewpoint-home-calendar.md) (12) · [Knowledge](viewpoint-knowledge.md) (1) · [Leads](viewpoint-leads.md) (4) · [Offers](viewpoint-offers.md) (7) · [People](viewpoint-people.md) (5) · [Property](viewpoint-property.md) (2) · [Relationships](viewpoint-relationships.md) (2) · [Tours](viewpoint-tours.md) (2) · [Users and jobs](viewpoint-users-jobs.md) (16) · [Weekly call](viewpoint-weekly-call.md) (1) · [Workflows](viewpoint-workflows.md) (1)

## Tables

- activity
- activity_about
- activity_document_citation
- call_capture_deal
- call_capture_effect
- call_capture_recipient
- call_capture_session
- call_purpose
- deal_attention_alert
- next_step
