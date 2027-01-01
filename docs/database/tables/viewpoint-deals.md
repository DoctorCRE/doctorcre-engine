# Deals

Each line shows a connection. The foreign keys below name the exact columns.

### Deal

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal"]
  n0["Activity (area)"]
  center --- n0
  n1["Client portal (area)"]
  center --- n1
  n2["Client websites (area)"]
  center --- n2
  n3["Commissions (area)"]
  center --- n3
  n4["Deal field restore"]
  center --- n4
  n5["Deal kind"]
  center --- n5
  n6["Deal open name"]
  center --- n6
  n7["Deal origin"]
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
  center["Deal"]
  n0["Deal party"]
  center --- n0
  n1["Deal phase change"]
  center --- n1
  n2["Deal plan date"]
  center --- n2
  n3["Deal presentation crop"]
  center --- n3
  n4["Deal presentation revision"]
  center --- n4
  n5["Deal reason"]
  center --- n5
  n6["Deal service answer"]
  center --- n6
  n7["Deal town history"]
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
  center["Deal"]
  n0["Doc (area)"]
  center --- n0
  n1["Documents (area)"]
  center --- n1
  n2["Home and calendar (area)"]
  center --- n2
  n3["Imported deals (area)"]
  center --- n3
  n4["Invoices (area)"]
  center --- n4
  n5["Knowledge (area)"]
  center --- n5
  n6["Leases (area)"]
  center --- n6
  n7["Offers (area)"]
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
  center["Deal"]
  n0["People (area)"]
  center --- n0
  n1["Property (area)"]
  center --- n1
  n2["Relationships (area)"]
  center --- n2
  n3["Tours (area)"]
  center --- n3
  n4["Users and jobs (area)"]
  center --- n4
  n5["Vendors and territories (area)"]
  center --- n5
  n6["Weekly call (area)"]
  center --- n6
  n7["Workflows (area)"]
  center --- n7
```

### Deal field restore

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal field restore"]
  n0["Changes and preferences (area)"]
  center --- n0
  n1["Deal"]
  center --- n1
  center --- center
  n3["Users and jobs (area)"]
  center --- n3
```

### Deal kind

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal kind"]
  n0["Deal"]
  center --- n0
  n1["Knowledge (area)"]
  center --- n1
  n2["Typical length"]
  center --- n2
  n3["Users and jobs (area)"]
  center --- n3
  n4["Workflows (area)"]
  center --- n4
```

### Deal open name

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal open name"]
  n0["Deal"]
  center --- n0
```

### Deal origin

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal origin"]
  n0["Deal"]
  center --- n0
  n1["People (area)"]
  center --- n1
  n2["Relationships (area)"]
  center --- n2
  n3["Users and jobs (area)"]
  center --- n3
```

### Deal party

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal party"]
  n0["Client portal (area)"]
  center --- n0
  n1["Deal"]
  center --- n1
  n2["Deal service answer"]
  center --- n2
  n3["Leases (area)"]
  center --- n3
  n4["Offers (area)"]
  center --- n4
  n5["People (area)"]
  center --- n5
  n6["Relationships (area)"]
  center --- n6
  n7["Users and jobs (area)"]
  center --- n7
```

### Deal phase change

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal phase change"]
  n0["Activity (area)"]
  center --- n0
  n1["Deal"]
  center --- n1
  n2["Deal town history"]
  center --- n2
  n3["Imported deals (area)"]
  center --- n3
  n4["Invoices (area)"]
  center --- n4
  n5["Phase"]
  center --- n5
  n6["Users and jobs (area)"]
  center --- n6
```

### Deal plan date

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal plan date"]
  n0["Deal"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
  n2["Workflows (area)"]
  center --- n2
```

### Deal presentation crop

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal presentation crop"]
  n0["Deal"]
  center --- n0
  n1["Documents (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Deal presentation revision

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal presentation revision"]
  n0["Client portal (area)"]
  center --- n0
  n1["Deal"]
  center --- n1
  n2["Presentation approved brand"]
  center --- n2
  n3["Users and jobs (area)"]
  center --- n3
```

### Deal service answer

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal service answer"]
  n0["Deal"]
  center --- n0
  n1["Deal party"]
  center --- n1
  n2["Deal service offer"]
  center --- n2
  n3["People (area)"]
  center --- n3
  n4["Users and jobs (area)"]
  center --- n4
```

### Deal service offer

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal service offer"]
  n0["Deal service answer"]
  center --- n0
  n1["Deal service offer name"]
  center --- n1
  n2["People (area)"]
  center --- n2
  n3["Users and jobs (area)"]
  center --- n3
```

### Deal service offer name

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal service offer name"]
  n0["Deal service offer"]
  center --- n0
  n1["People (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Deal state

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal state"]
```

### Deal town history

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal town history"]
  n0["Deal"]
  center --- n0
  n1["Deal phase change"]
  center --- n1
  center --- center
  n3["Deal town history agent"]
  center --- n3
  n4["Property (area)"]
  center --- n4
  n5["Users and jobs (area)"]
  center --- n5
  n6["Vendors and territories (area)"]
  center --- n6
```

### Deal town history agent

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal town history agent"]
  n0["Deal town history"]
  center --- n0
  n1["People (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Deal reason

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal reason"]
  n0["Deal"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Phase

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Phase"]
  n0["Deal phase change"]
  center --- n0
  n1["Imported deals (area)"]
  center --- n1
  n2["Knowledge (area)"]
  center --- n2
  n3["Offers (area)"]
  center --- n3
  n4["Users and jobs (area)"]
  center --- n4
  n5["Workflows (area)"]
  center --- n5
```

### Presentation approved brand

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Presentation approved brand"]
  n0["Deal presentation revision"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Stage

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Stage"]
  n0["Leads (area)"]
  center --- n0
  n1["Offers (area)"]
  center --- n1
  n2["Relationships (area)"]
  center --- n2
  n3["Users and jobs (area)"]
  center --- n3
```

### Typical length

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Typical length"]
  n0["Deal kind"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
  n2["Workflows (area)"]
  center --- n2
```

## Foreign keys

| From table and columns                                               | To table and columns                               |
| -------------------------------------------------------------------- | -------------------------------------------------- |
| activity_about (`deal_id`)                                           | deal (`id`)                                        |
| call_purpose (`deal_id`)                                             | deal (`id`)                                        |
| commission (`deal_id`)                                               | deal (`id`)                                        |
| company_document_template (`deal_kind`)                              | deal_kind (`slug`)                                 |
| company_document_template (`phase`)                                  | phase (`slug`)                                     |
| contract_date_warning (`deal_id`)                                    | deal (`id`)                                        |
| critical_date (`deal_id`)                                            | deal (`id`)                                        |
| deal (`changed_by_user_id`)                                          | app_user (`id`)                                    |
| deal (`changed_for_user_id`)                                         | app_user (`id`)                                    |
| deal (`owner_user_id`)                                               | app_user (`id`)                                    |
| deal (`parked_by_user_id`)                                           | app_user (`id`)                                    |
| deal (`kind`)                                                        | deal_kind (`slug`)                                 |
| deal (`reason`)                                                      | deal_reason (`slug`)                               |
| deal (`changed_by_job`)                                              | job (`slug`)                                       |
| deal (`renews_lease_id`)                                             | lease (`id`)                                       |
| deal (`market_id`)                                                   | market (`id`)                                      |
| deal (`market_id`, `market_city`)                                    | market_city (`market_id`, `city`)                  |
| deal_attention_alert (`deal_id`)                                     | deal (`id`)                                        |
| deal_client_website (`deal_id`)                                      | deal (`id`)                                        |
| deal_field_restore (`actor_user_id`)                                 | app_user (`id`)                                    |
| deal_field_restore (`deal_change_id`)                                | change (`id`)                                      |
| deal_field_restore (`deal_id`)                                       | deal (`id`)                                        |
| deal_field_restore (`undoes_restore_id`, `deal_id`, `undoes_kind`)   | deal_field_restore (`id`, `deal_id`, `kind`)       |
| deal_invoice (`deal_id`)                                             | deal (`id`)                                        |
| deal_kind (`changed_by_user_id`)                                     | app_user (`id`)                                    |
| deal_kind (`changed_for_user_id`)                                    | app_user (`id`)                                    |
| deal_kind (`changed_by_job`)                                         | job (`slug`)                                       |
| deal_mail_change (`deal_id`)                                         | deal (`id`)                                        |
| deal_open_name (`deal_id`)                                           | deal (`id`)                                        |
| deal_origin (`changed_by_user_id`)                                   | app_user (`id`)                                    |
| deal_origin (`changed_for_user_id`)                                  | app_user (`id`)                                    |
| deal_origin (`deal_id`)                                              | deal (`id`)                                        |
| deal_origin (`introduction_id`)                                      | introduction (`id`)                                |
| deal_origin (`changed_by_job`)                                       | job (`slug`)                                       |
| deal_origin (`client_party_id`)                                      | party (`id`)                                       |
| deal_origin (`source_party_id`)                                      | party (`id`)                                       |
| deal_party (`changed_by_user_id`)                                    | app_user (`id`)                                    |
| deal_party (`changed_for_user_id`)                                   | app_user (`id`)                                    |
| deal_party (`deal_id`)                                               | deal (`id`)                                        |
| deal_party (`changed_by_job`)                                        | job (`slug`)                                       |
| deal_party (`party_id`)                                              | party (`id`)                                       |
| deal_party (`party_id`, `client_role`)                               | party_role (`party_id`, `role`)                    |
| deal_party (`role`)                                                  | role (`slug`)                                      |
| deal_phase_change (`call_activity_id`, `call_kind`)                  | activity (`id`, `kind`)                            |
| deal_phase_change (`call_activity_id`, `deal_id`)                    | activity_about (`activity_id`, `deal_id`)          |
| deal_phase_change (`changed_by_user_id`)                             | app_user (`id`)                                    |
| deal_phase_change (`changed_for_user_id`)                            | app_user (`id`)                                    |
| deal_phase_change (`deal_id`)                                        | deal (`id`)                                        |
| deal_phase_change (`changed_by_job`)                                 | job (`slug`)                                       |
| deal_phase_change (`phase`)                                          | phase (`slug`)                                     |
| deal_plan_date (`changed_by_user_id`)                                | app_user (`id`)                                    |
| deal_plan_date (`changed_for_user_id`)                               | app_user (`id`)                                    |
| deal_plan_date (`deal_id`)                                           | deal (`id`)                                        |
| deal_plan_date (`changed_by_job`)                                    | job (`slug`)                                       |
| deal_plan_date (`todo`)                                              | todo (`key`)                                       |
| deal_presentation_crop (`created_by`)                                | app_user (`id`)                                    |
| deal_presentation_crop (`deal_id`)                                   | deal (`id`)                                        |
| deal_presentation_crop (`document_id`, `deal_id`)                    | document (`id`, `deal_id`)                         |
| deal_presentation_revision (`saved_by`)                              | app_user (`id`)                                    |
| deal_presentation_revision (`deal_id`)                               | deal (`id`)                                        |
| deal_presentation_revision (`approved_brand_id`)                     | presentation_approved_brand (`id`)                 |
| deal_property (`deal_id`)                                            | deal (`id`)                                        |
| deal_reason (`changed_by_user_id`)                                   | app_user (`id`)                                    |
| deal_reason (`changed_for_user_id`)                                  | app_user (`id`)                                    |
| deal_reason (`changed_by_job`)                                       | job (`slug`)                                       |
| deal_service_answer (`changed_by_user_id`)                           | app_user (`id`)                                    |
| deal_service_answer (`changed_for_user_id`)                          | app_user (`id`)                                    |
| deal_service_answer (`deal_id`)                                      | deal (`id`)                                        |
| deal_service_answer (`deal_id`, `provider_party_id`, `service`)      | deal_party (`deal_id`, `party_id`, `role`)         |
| deal_service_answer (`changed_by_job`)                               | job (`slug`)                                       |
| deal_service_answer (`client_party_id`)                              | party (`id`)                                       |
| deal_service_offer (`changed_by_user_id`)                            | app_user (`id`)                                    |
| deal_service_offer (`changed_for_user_id`)                           | app_user (`id`)                                    |
| deal_service_offer (`offered_by_user_id`)                            | app_user (`id`)                                    |
| deal_service_offer (`deal_id`, `service`)                            | deal_service_answer (`deal_id`, `service`)         |
| deal_service_offer (`changed_by_job`)                                | job (`slug`)                                       |
| deal_service_offer (`client_party_id`)                               | party (`id`)                                       |
| deal_service_offer_name (`changed_by_user_id`)                       | app_user (`id`)                                    |
| deal_service_offer_name (`changed_for_user_id`)                      | app_user (`id`)                                    |
| deal_service_offer_name (`offer_id`)                                 | deal_service_offer (`id`)                          |
| deal_service_offer_name (`changed_by_job`)                           | job (`slug`)                                       |
| deal_service_offer_name (`firm_party_id`)                            | party (`id`)                                       |
| deal_service_offer_name (`provider_party_id`)                        | party (`id`)                                       |
| deal_todo_progress (`deal_id`)                                       | deal (`id`)                                        |
| deal_town_history (`changed_by_user_id`)                             | app_user (`id`)                                    |
| deal_town_history (`changed_for_user_id`)                            | app_user (`id`)                                    |
| deal_town_history (`confirmed_by_user_id`, `confirmer_is_partner`)   | app_user (`id`, `is_account_partner`)              |
| deal_town_history (`deal_id`)                                        | deal (`id`)                                        |
| deal_town_history (`deal_id`, `close_phase_at`)                      | deal_phase_change (`deal_id`, `happened_at`)       |
| deal_town_history (`supersedes_id`)                                  | deal_town_history (`id`)                           |
| deal_town_history (`changed_by_job`)                                 | job (`slug`)                                       |
| deal_town_history (`market_id`, `city`)                              | market_city (`market_id`, `city`)                  |
| deal_town_history (`property_id`)                                    | property (`id`)                                    |
| deal_town_history_agent (`changed_by_user_id`)                       | app_user (`id`)                                    |
| deal_town_history_agent (`changed_for_user_id`)                      | app_user (`id`)                                    |
| deal_town_history_agent (`history_id`)                               | deal_town_history (`id`)                           |
| deal_town_history_agent (`changed_by_job`)                           | job (`slug`)                                       |
| deal_town_history_agent (`party_id`)                                 | party (`id`)                                       |
| deal_watch_delivery (`deal_id`)                                      | deal (`id`)                                        |
| deal_watch_subscription (`deal_id`)                                  | deal (`id`)                                        |
| doc_deal_decision (`deal_id`)                                        | deal (`id`)                                        |
| doc_handled_deal_contact (`deal_id`)                                 | deal (`id`)                                        |
| doc_handled_deal_fact (`deal_id`)                                    | deal (`id`)                                        |
| doc_handled_playbook_step (`deal_id`)                                | deal (`id`)                                        |
| doc_judgment_destination (`deal_id`)                                 | deal (`id`)                                        |
| doc_judgment_job (`follow_up_deal_id`)                               | deal (`id`)                                        |
| doc_nudge_draft (`deal_id`)                                          | deal (`id`)                                        |
| doc_skill_session (`deal_id`)                                        | deal (`id`)                                        |
| document (`deal_id`)                                                 | deal (`id`)                                        |
| home_update (`deal_id`)                                              | deal (`id`)                                        |
| imported_automatic_phase_move (`deal_id`, `happened_at`)             | deal_phase_change (`deal_id`, `happened_at`)       |
| imported_automatic_phase_move (`prior_phase`)                        | phase (`slug`)                                     |
| imported_deal_board (`deal_id`)                                      | deal (`id`)                                        |
| imported_deal_board (`deal_id`, `phase_at`)                          | deal_phase_change (`deal_id`, `happened_at`)       |
| imported_deal_board (`phase`)                                        | phase (`slug`)                                     |
| imported_deal_history (`deal_id`)                                    | deal (`id`)                                        |
| imported_deal_invoiced (`deal_id`)                                   | deal (`id`)                                        |
| imported_deal_owner (`deal_id`)                                      | deal (`id`)                                        |
| imported_deal_party (`deal_id`)                                      | deal (`id`)                                        |
| introduction (`deal_id`)                                             | deal (`id`)                                        |
| introduction (`deal_id`, `introduced_party_id`, `maker_client_role`) | deal_party (`deal_id`, `party_id`, `role`)         |
| invoice_email (`deal_id`)                                            | deal (`id`)                                        |
| invoice_email (`deal_id`, `applied_phase_at`)                        | deal_phase_change (`deal_id`, `happened_at`)       |
| invoice_email (`deal_id`, `prior_phase_at`)                          | deal_phase_change (`deal_id`, `happened_at`)       |
| knowledge_scope (`deal_id`)                                          | deal (`id`)                                        |
| knowledge_scope (`deal_kind`)                                        | deal_kind (`slug`)                                 |
| knowledge_scope (`phase`)                                            | phase (`slug`)                                     |
| knowledge_source (`deal_id`)                                         | deal (`id`)                                        |
| lead_stage_move (`role`, `from_stage`)                               | stage (`role`, `slug`)                             |
| lead_stage_move (`role`, `to_stage`)                                 | stage (`role`, `slug`)                             |
| lease (`deal_id`)                                                    | deal (`id`)                                        |
| lease (`deal_id`, `party_id`, `client_role`)                         | deal_party (`deal_id`, `party_id`, `role`)         |
| next_step (`deal_id`)                                                | deal (`id`)                                        |
| offer (`deal_id`, `from_party_id`, `from_role`)                      | deal_party (`deal_id`, `party_id`, `role`)         |
| outside_id (`deal_id`)                                               | deal (`id`)                                        |
| party_role (`role`, `stage`)                                         | stage (`role`, `slug`)                             |
| payment_receipt_email (`deal_id`)                                    | deal (`id`)                                        |
| phase (`changed_by_user_id`)                                         | app_user (`id`)                                    |
| phase (`changed_for_user_id`)                                        | app_user (`id`)                                    |
| phase (`changed_by_job`)                                             | job (`slug`)                                       |
| playbook_override (`deal_id`)                                        | deal (`id`)                                        |
| playbook_snapshot (`deal_id`)                                        | deal (`id`)                                        |
| playbook_step (`phase`)                                              | phase (`slug`)                                     |
| portal_document_request (`deal_id`)                                  | deal (`id`)                                        |
| portal_enrollment (`deal_id`, `party_id`, `deal_party_role`)         | deal_party (`deal_id`, `party_id`, `role`)         |
| portal_mail_delivery (`deal_id`)                                     | deal (`id`)                                        |
| portal_message (`deal_id`)                                           | deal (`id`)                                        |
| portal_message_seen (`deal_id`)                                      | deal (`id`)                                        |
| portal_presentation_release (`deal_id`, `draft_revision`)            | deal_presentation_revision (`deal_id`, `revision`) |
| portal_preview_grant (`deal_id`)                                     | deal (`id`)                                        |
| portal_release (`deal_id`)                                           | deal (`id`)                                        |
| portal_session (`deal_id`)                                           | deal (`id`)                                        |
| portal_website_redirect (`deal_id`)                                  | deal (`id`)                                        |
| presentation_approved_brand (`approved_by`)                          | app_user (`id`)                                    |
| proposal (`deal_id`)                                                 | deal (`id`)                                        |
| proposal (`filed_deal_id`)                                           | deal (`id`)                                        |
| proposal (`from_phase`)                                              | phase (`slug`)                                     |
| proposal (`to_phase`)                                                | phase (`slug`)                                     |
| proposal (`lead_role`, `from_stage`)                                 | stage (`role`, `slug`)                             |
| proposal (`lead_role`, `to_stage`)                                   | stage (`role`, `slug`)                             |
| referral_outcome (`deal_id`)                                         | deal (`id`)                                        |
| space_need (`deal_id`)                                               | deal (`id`)                                        |
| stage (`changed_by_user_id`)                                         | app_user (`id`)                                    |
| stage (`changed_for_user_id`)                                        | app_user (`id`)                                    |
| stage (`changed_by_job`)                                             | job (`slug`)                                       |
| stage (`role`)                                                       | role (`slug`)                                      |
| tour_plan (`deal_id`)                                                | deal (`id`)                                        |
| typical_length (`changed_by_user_id`)                                | app_user (`id`)                                    |
| typical_length (`changed_for_user_id`)                               | app_user (`id`)                                    |
| typical_length (`deal_kind`)                                         | deal_kind (`slug`)                                 |
| typical_length (`changed_by_job`)                                    | job (`slug`)                                       |
| typical_length (`todo`)                                              | todo (`key`)                                       |
| weekly_call_deal (`deal_id`)                                         | deal (`id`)                                        |
| weekly_call_excerpt (`proposed_deal_id`)                             | deal (`id`)                                        |
| weekly_review (`deal_id`)                                            | deal (`id`)                                        |
| workflow (`deal_kind`)                                               | deal_kind (`slug`)                                 |

## Connects to

Numbers count foreign keys between the two areas.

[Activity](viewpoint-activity.md) (6) · [Changes and preferences](viewpoint-changes-preferences.md) (1) · [Client portal](viewpoint-client-portal.md) (10) · [Client websites](viewpoint-website.md) (1) · [Commissions](viewpoint-commissions.md) (1) · [Doc](viewpoint-doc.md) (8) · [Documents](viewpoint-documents.md) (2) · [Home and calendar](viewpoint-home-calendar.md) (5) · [Imported deals](viewpoint-imported-deals.md) (9) · [Invoices](viewpoint-invoices.md) (5) · [Knowledge](viewpoint-knowledge.md) (6) · [Leads](viewpoint-leads.md) (2) · [Leases](viewpoint-leases.md) (4) · [Offers](viewpoint-offers.md) (8) · [People](viewpoint-people.md) (9) · [Property](viewpoint-property.md) (3) · [Relationships](viewpoint-relationships.md) (8) · [Tours](viewpoint-tours.md) (1) · [Users and jobs](viewpoint-users-jobs.md) (53) · [Vendors and territories](viewpoint-vendors-territories.md) (3) · [Weekly call](viewpoint-weekly-call.md) (2) · [Workflows](viewpoint-workflows.md) (7)

## Tables

- deal
- deal_field_restore
- deal_kind
- deal_open_name
- deal_origin
- deal_party
- deal_phase_change
- deal_plan_date
- deal_presentation_crop
- deal_presentation_revision
- deal_service_answer
- deal_service_offer
- deal_service_offer_name
- deal_state
- deal_town_history
- deal_town_history_agent
- deal_reason
- phase
- presentation_approved_brand
- stage
- typical_length
