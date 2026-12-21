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
  n6["Tours (area)"]
  center --- n6
  n7["Users and jobs (area)"]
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
  n0["Weekly call (area)"]
  center --- n0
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
  n0["Users and jobs (area)"]
  center --- n0
```

## Foreign keys

| From table and columns                                                                                    | To table and columns                                                                                  |
| --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| [activity](next.activity.md) (`calendar_review_user_id`)                                                  | [app_user](next.app_user.md) (`id`)                                                                   |
| [activity](next.activity.md) (`call_owner_user_id`)                                                       | [app_user](next.app_user.md) (`id`)                                                                   |
| [activity](next.activity.md) (`changed_by_user_id`)                                                       | [app_user](next.app_user.md) (`id`)                                                                   |
| [activity](next.activity.md) (`changed_for_user_id`)                                                      | [app_user](next.app_user.md) (`id`)                                                                   |
| [activity](next.activity.md) (`changed_by_job`)                                                           | [job](next.job.md) (`slug`)                                                                           |
| [activity](next.activity.md) (`from_party_id`)                                                            | [party](next.party.md) (`id`)                                                                         |
| [activity_about](next.activity_about.md) (`activity_id`)                                                  | [activity](next.activity.md) (`id`)                                                                   |
| [activity_about](next.activity_about.md) (`changed_by_user_id`)                                           | [app_user](next.app_user.md) (`id`)                                                                   |
| [activity_about](next.activity_about.md) (`changed_for_user_id`)                                          | [app_user](next.app_user.md) (`id`)                                                                   |
| [activity_about](next.activity_about.md) (`deal_id`)                                                      | [deal](next.deal.md) (`id`)                                                                           |
| [activity_about](next.activity_about.md) (`changed_by_job`)                                               | [job](next.job.md) (`slug`)                                                                           |
| [activity_about](next.activity_about.md) (`party_id`)                                                     | [party](next.party.md) (`id`)                                                                         |
| [activity_about](next.activity_about.md) (`property_id`)                                                  | [property](next.property.md) (`id`)                                                                   |
| [activity_document_citation](next.activity_document_citation.md) (`activity_id`, `activity_kind`)         | [activity](next.activity.md) (`id`, `kind`)                                                           |
| [activity_document_citation](next.activity_document_citation.md) (`activity_id`, `deal_id`)               | [activity_about](next.activity_about.md) (`activity_id`, `deal_id`)                                   |
| [activity_document_citation](next.activity_document_citation.md) (`changed_by_user_id`)                   | [app_user](next.app_user.md) (`id`)                                                                   |
| [activity_document_citation](next.activity_document_citation.md) (`changed_for_user_id`)                  | [app_user](next.app_user.md) (`id`)                                                                   |
| [activity_document_citation](next.activity_document_citation.md) (`comment_id`)                           | [deal_document_comment](next.deal_document_comment.md) (`id`)                                         |
| [activity_document_citation](next.activity_document_citation.md) (`document_id`, `deal_id`)               | [document](next.document.md) (`id`, `deal_id`)                                                        |
| [activity_document_citation](next.activity_document_citation.md) (`extraction_id`)                        | [document_extraction](next.document_extraction.md) (`id`)                                             |
| [activity_document_citation](next.activity_document_citation.md) (`changed_by_job`)                       | [job](next.job.md) (`slug`)                                                                           |
| [call_capture_deal](next.call_capture_deal.md) (`source_session_id`)                                      | [call_capture_session](next.call_capture_session.md) (`source_session_id`)                            |
| [call_capture_effect](next.call_capture_effect.md) (`source_session_id`, `deal_id`)                       | [call_capture_deal](next.call_capture_deal.md) (`source_session_id`, `deal_id`)                       |
| [call_capture_effect](next.call_capture_effect.md) (`source_session_id`, `deal_id`, `recipient_party_id`) | [call_capture_recipient](next.call_capture_recipient.md) (`source_session_id`, `deal_id`, `party_id`) |
| [call_capture_effect](next.call_capture_effect.md) (`proposal_id`)                                        | [proposal](next.proposal.md) (`id`)                                                                   |
| [call_capture_recipient](next.call_capture_recipient.md) (`source_session_id`, `deal_id`)                 | [call_capture_deal](next.call_capture_deal.md) (`source_session_id`, `deal_id`)                       |
| [call_capture_session](next.call_capture_session.md) (`activity_id`)                                      | [activity](next.activity.md) (`id`)                                                                   |
| [call_capture_session](next.call_capture_session.md) (`owner_user_id`)                                    | [app_user](next.app_user.md) (`id`)                                                                   |
| [call_purpose](next.call_purpose.md) (`activity_id`, `activity_kind`)                                     | [activity](next.activity.md) (`id`, `kind`)                                                           |
| [call_purpose](next.call_purpose.md) (`deal_id`)                                                          | [deal](next.deal.md) (`id`)                                                                           |
| [call_purpose](next.call_purpose.md) (`todo_key`)                                                         | [todo](next.todo.md) (`key`)                                                                          |
| [deal_attention_alert](next.deal_attention_alert.md) (`owner_user_id`)                                    | [app_user](next.app_user.md) (`id`)                                                                   |
| [deal_attention_alert](next.deal_attention_alert.md) (`deal_id`)                                          | [deal](next.deal.md) (`id`)                                                                           |
| [deal_phase_change](next.deal_phase_change.md) (`call_activity_id`, `call_kind`)                          | [activity](next.activity.md) (`id`, `kind`)                                                           |
| [deal_phase_change](next.deal_phase_change.md) (`call_activity_id`, `deal_id`)                            | [activity_about](next.activity_about.md) (`activity_id`, `deal_id`)                                   |
| [doc_deal_decision](next.doc_deal_decision.md) (`activity_id`)                                            | [activity](next.activity.md) (`id`)                                                                   |
| [doc_handled_deal_fact](next.doc_handled_deal_fact.md) (`source_activity_id`)                             | [activity](next.activity.md) (`id`)                                                                   |
| [doc_handled_playbook_step](next.doc_handled_playbook_step.md) (`source_activity_id`)                     | [activity](next.activity.md) (`id`)                                                                   |
| [email](next.email.md) (`activity_id`, `activity_kind`)                                                   | [activity](next.activity.md) (`id`, `kind`)                                                           |
| [home_mark](next.home_mark.md) (`call_follow_up_id`)                                                      | [next_step](next.next_step.md) (`home_call_follow_up_id`)                                             |
| [home_mark](next.home_mark.md) (`next_step_id`)                                                           | [next_step](next.next_step.md) (`home_step_id`)                                                       |
| [knowledge_source](next.knowledge_source.md) (`activity_id`)                                              | [activity](next.activity.md) (`id`)                                                                   |
| [lead_email_source](next.lead_email_source.md) (`activity_id`, `party_id`)                                | [activity_about](next.activity_about.md) (`activity_id`, `party_id`)                                  |
| [lead_opportunity_review](next.lead_opportunity_review.md) (`qualification_activity_id`)                  | [activity](next.activity.md) (`id`)                                                                   |
| [lead_stage_move](next.lead_stage_move.md) (`activity_id`)                                                | [activity](next.activity.md) (`id`)                                                                   |
| [lead_stage_move](next.lead_stage_move.md) (`activity_id`, `party_id`)                                    | [activity_about](next.activity_about.md) (`activity_id`, `party_id`)                                  |
| [next_step](next.next_step.md) (`call_activity_id`, `call_kind`)                                          | [activity](next.activity.md) (`id`, `kind`)                                                           |
| [next_step](next.next_step.md) (`call_activity_id`, `deal_id`)                                            | [activity_about](next.activity_about.md) (`activity_id`, `deal_id`)                                   |
| [next_step](next.next_step.md) (`changed_by_user_id`)                                                     | [app_user](next.app_user.md) (`id`)                                                                   |
| [next_step](next.next_step.md) (`changed_for_user_id`)                                                    | [app_user](next.app_user.md) (`id`)                                                                   |
| [next_step](next.next_step.md) (`deal_id`)                                                                | [deal](next.deal.md) (`id`)                                                                           |
| [next_step](next.next_step.md) (`changed_by_job`)                                                         | [job](next.job.md) (`slug`)                                                                           |
| [next_step](next.next_step.md) (`repeat_predecessor_id`)                                                  | [next_step](next.next_step.md) (`id`)                                                                 |
| [next_step](next.next_step.md) (`call_contact_party_id`)                                                  | [party](next.party.md) (`id`)                                                                         |
| [next_step](next.next_step.md) (`owner_party_id`)                                                         | [party](next.party.md) (`id`)                                                                         |
| [next_step](next.next_step.md) (`party_id`)                                                               | [party](next.party.md) (`id`)                                                                         |
| [next_step](next.next_step.md) (`property_id`)                                                            | [property](next.property.md) (`id`)                                                                   |
| [partner_ask](next.partner_ask.md) (`note_id`, `note_kind`)                                               | [activity](next.activity.md) (`id`, `kind`)                                                           |
| [partner_ask](next.partner_ask.md) (`reply_id`, `note_kind`)                                              | [activity](next.activity.md) (`id`, `kind`)                                                           |
| [partner_ask](next.partner_ask.md) (`note_id`, `deal_id`)                                                 | [activity_about](next.activity_about.md) (`activity_id`, `deal_id`)                                   |
| [partner_ask](next.partner_ask.md) (`note_id`, `party_id`)                                                | [activity_about](next.activity_about.md) (`activity_id`, `party_id`)                                  |
| [partner_ask](next.partner_ask.md) (`reply_id`, `deal_id`)                                                | [activity_about](next.activity_about.md) (`activity_id`, `deal_id`)                                   |
| [partner_ask](next.partner_ask.md) (`reply_id`, `party_id`)                                               | [activity_about](next.activity_about.md) (`activity_id`, `party_id`)                                  |
| [partner_ask](next.partner_ask.md) (`result_step_id`, `deal_id`)                                          | [next_step](next.next_step.md) (`id`, `deal_id`)                                                      |
| [partner_ask](next.partner_ask.md) (`result_step_id`, `party_id`)                                         | [next_step](next.next_step.md) (`id`, `party_id`)                                                     |
| [partner_ask](next.partner_ask.md) (`step_id`, `deal_id`)                                                 | [next_step](next.next_step.md) (`id`, `deal_id`)                                                      |
| [partner_ask](next.partner_ask.md) (`step_id`, `party_id`)                                                | [next_step](next.next_step.md) (`id`, `party_id`)                                                     |
| [portal_message](next.portal_message.md) (`activity_id`)                                                  | [activity](next.activity.md) (`id`)                                                                   |
| [portal_upload](next.portal_upload.md) (`activity_id`)                                                    | [activity](next.activity.md) (`id`)                                                                   |
| [proposal](next.proposal.md) (`activity_id`, `activity_kind`)                                             | [activity](next.activity.md) (`id`, `kind`)                                                           |
| [proposal](next.proposal.md) (`activity_id`, `call_deal_id`)                                              | [activity_about](next.activity_about.md) (`activity_id`, `deal_id`)                                   |
| [proposal](next.proposal.md) (`activity_id`, `held_deal_id`)                                              | [activity_about](next.activity_about.md) (`activity_id`, `deal_id`)                                   |
| [proposal](next.proposal.md) (`activity_id`, `party_id`)                                                  | [activity_about](next.activity_about.md) (`activity_id`, `party_id`)                                  |
| [proposal](next.proposal.md) (`merged_step_id`)                                                           | [next_step](next.next_step.md) (`id`)                                                                 |
| [proposal](next.proposal.md) (`next_step_id`, `deal_id`)                                                  | [next_step](next.next_step.md) (`id`, `deal_id`)                                                      |
| [tour_plan](next.tour_plan.md) (`completed_activity_id`, `completed_activity_kind`)                       | [activity](next.activity.md) (`id`, `kind`)                                                           |
| [tour_plan](next.tour_plan.md) (`completed_activity_id`, `deal_id`)                                       | [activity_about](next.activity_about.md) (`activity_id`, `deal_id`)                                   |
| [weekly_call_excerpt](next.weekly_call_excerpt.md) (`note_activity_id`, `note_kind`)                      | [activity](next.activity.md) (`id`, `kind`)                                                           |

## Connects to

Numbers count foreign keys between the two areas.

[Client portal](viewpoint-client-portal.md) (2) · [Deals](viewpoint-deals.md) (6) · [Doc](viewpoint-doc.md) (3) · [Documents](viewpoint-documents.md) (3) · [Email](viewpoint-email.md) (1) · [Home and calendar](viewpoint-home-calendar.md) (12) · [Knowledge](viewpoint-knowledge.md) (1) · [Leads](viewpoint-leads.md) (4) · [Offers](viewpoint-offers.md) (7) · [People](viewpoint-people.md) (5) · [Property](viewpoint-property.md) (2) · [Tours](viewpoint-tours.md) (2) · [Users and jobs](viewpoint-users-jobs.md) (16) · [Weekly call](viewpoint-weekly-call.md) (1) · [Workflows](viewpoint-workflows.md) (1)

## Tables

- [Activity](next.activity.md)
- [Activity about](next.activity_about.md)
- [Activity document citation](next.activity_document_citation.md)
- [Call capture deal](next.call_capture_deal.md)
- [Call capture effect](next.call_capture_effect.md)
- [Call capture recipient](next.call_capture_recipient.md)
- [Call capture session](next.call_capture_session.md)
- [Call purpose](next.call_purpose.md)
- [Deal attention alert](next.deal_attention_alert.md)
- [Next step](next.next_step.md)
