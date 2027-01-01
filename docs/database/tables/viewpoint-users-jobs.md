# Users and jobs

Each line shows a connection. The foreign keys below name the exact columns.

### App user

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["App user"]
  n0["Activity (area)"]
  center --- n0
  n1["Changes and preferences (area)"]
  center --- n1
  n2["Client portal (area)"]
  center --- n2
  n3["Client websites (area)"]
  center --- n3
  n4["Clients (area)"]
  center --- n4
  n5["Commissions (area)"]
  center --- n5
  n6["Deals (area)"]
  center --- n6
  n7["Doc (area)"]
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
  center["App user"]
  n0["Documents (area)"]
  center --- n0
  n1["Email (area)"]
  center --- n1
  n2["Home and calendar (area)"]
  center --- n2
  n3["Imported deals (area)"]
  center --- n3
  n4["Invoices (area)"]
  center --- n4
  n5["Job health"]
  center --- n5
  n6["Job run"]
  center --- n6
  n7["Knowledge (area)"]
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
  center["App user"]
  n0["Leads (area)"]
  center --- n0
  n1["Leases (area)"]
  center --- n1
  n2["Marketing categories (area)"]
  center --- n2
  n3["Marketing posts (area)"]
  center --- n3
  n4["Marketing review (area)"]
  center --- n4
  n5["Offers (area)"]
  center --- n5
  n6["Ontology (area)"]
  center --- n6
  n7["Paid ads (area)"]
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
  center["App user"]
  n0["People (area)"]
  center --- n0
  n1["Property (area)"]
  center --- n1
  n2["Relationships (area)"]
  center --- n2
  n3["Social accounts (area)"]
  center --- n3
  n4["Territory Radar (area)"]
  center --- n4
  n5["Tours (area)"]
  center --- n5
  n6["Vendors and territories (area)"]
  center --- n6
  n7["Weekly call (area)"]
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
  center["App user"]
  n0["Workflows (area)"]
  center --- n0
```

### Job

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Job"]
  n0["Activity (area)"]
  center --- n0
  n1["Changes and preferences (area)"]
  center --- n1
  n2["Client websites (area)"]
  center --- n2
  n3["Clients (area)"]
  center --- n3
  n4["Commissions (area)"]
  center --- n4
  n5["Deals (area)"]
  center --- n5
  n6["Documents (area)"]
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
  center["Job"]
  n0["Home and calendar (area)"]
  center --- n0
  n1["Imported deals (area)"]
  center --- n1
  n2["Invoices (area)"]
  center --- n2
  n3["Knowledge (area)"]
  center --- n3
  n4["Leads (area)"]
  center --- n4
  n5["Leases (area)"]
  center --- n5
  n6["Marketing categories (area)"]
  center --- n6
  n7["Marketing posts (area)"]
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
  center["Job"]
  n0["Marketing review (area)"]
  center --- n0
  n1["Offers (area)"]
  center --- n1
  n2["Ontology (area)"]
  center --- n2
  n3["People (area)"]
  center --- n3
  n4["Property (area)"]
  center --- n4
  n5["Relationships (area)"]
  center --- n5
  n6["Social accounts (area)"]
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
  center["Job"]
  n0["Vendors and territories (area)"]
  center --- n0
  n1["Workflows (area)"]
  center --- n1
```

### Job health

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Job health"]
  n0["App user"]
  center --- n0
```

### Job run

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Job run"]
  n0["App user"]
  center --- n0
```

## Foreign keys

| From table and columns                                                      | To table and columns                  |
| --------------------------------------------------------------------------- | ------------------------------------- |
| activity (`calendar_review_user_id`)                                        | app_user (`id`)                       |
| activity (`call_owner_user_id`)                                             | app_user (`id`)                       |
| activity (`changed_by_user_id`)                                             | app_user (`id`)                       |
| activity (`changed_for_user_id`)                                            | app_user (`id`)                       |
| activity (`changed_by_job`)                                                 | job (`slug`)                          |
| activity_about (`changed_by_user_id`)                                       | app_user (`id`)                       |
| activity_about (`changed_for_user_id`)                                      | app_user (`id`)                       |
| activity_about (`changed_by_job`)                                           | job (`slug`)                          |
| activity_document_citation (`changed_by_user_id`)                           | app_user (`id`)                       |
| activity_document_citation (`changed_for_user_id`)                          | app_user (`id`)                       |
| activity_document_citation (`changed_by_job`)                               | job (`slug`)                          |
| ad (`created_by_user_id`)                                                   | app_user (`id`)                       |
| ad_approval (`approved_by_user_id`, `by_account_partner`)                   | app_user (`id`, `is_account_partner`) |
| ad_control (`requested_by_user_id`)                                         | app_user (`id`)                       |
| ad_version (`created_by_user_id`)                                           | app_user (`id`)                       |
| app_user (`id`, `kind`)                                                     | party (`id`, `kind`)                  |
| attention_interrupt_delivery (`user_id`)                                    | app_user (`id`)                       |
| attention_release_assignment (`recipient_id`, `is_account_partner`)         | app_user (`id`, `is_account_partner`) |
| attention_sweep_delivery (`user_id`, `is_account_partner`)                  | app_user (`id`, `is_account_partner`) |
| brokerage_split_tier (`changed_by_user_id`)                                 | app_user (`id`)                       |
| brokerage_split_tier (`changed_for_user_id`)                                | app_user (`id`)                       |
| brokerage_split_tier (`user_id`)                                            | app_user (`id`)                       |
| brokerage_split_tier (`changed_by_job`)                                     | job (`slug`)                          |
| building_ownership (`changed_by_user_id`)                                   | app_user (`id`)                       |
| building_ownership (`changed_for_user_id`)                                  | app_user (`id`)                       |
| building_ownership (`changed_by_job`)                                       | job (`slug`)                          |
| calendar_agenda (`changed_by_user_id`)                                      | app_user (`id`)                       |
| calendar_agenda (`changed_for_user_id`)                                     | app_user (`id`)                       |
| calendar_agenda (`user_id`)                                                 | app_user (`id`)                       |
| calendar_agenda (`changed_by_job`)                                          | job (`slug`)                          |
| calendar_occurrence (`user_id`)                                             | app_user (`id`)                       |
| calendar_review_dismissal (`changed_by_user_id`)                            | app_user (`id`)                       |
| calendar_review_dismissal (`changed_for_user_id`)                           | app_user (`id`)                       |
| calendar_review_dismissal (`user_id`)                                       | app_user (`id`)                       |
| calendar_review_dismissal (`changed_by_job`)                                | job (`slug`)                          |
| call_capture_session (`owner_user_id`)                                      | app_user (`id`)                       |
| candidate (`changed_by_user_id`)                                            | app_user (`id`)                       |
| candidate (`changed_for_user_id`)                                           | app_user (`id`)                       |
| candidate (`changed_by_job`)                                                | job (`slug`)                          |
| change (`changed_by_user_id`)                                               | app_user (`id`)                       |
| change (`changed_for_user_id`)                                              | app_user (`id`)                       |
| change (`changed_by_job`)                                                   | job (`slug`)                          |
| claim_type (`changed_by_user_id`)                                           | app_user (`id`)                       |
| claim_type (`changed_for_user_id`)                                          | app_user (`id`)                       |
| claim_type (`changed_by_job`)                                               | job (`slug`)                          |
| claude_proposal (`owner_user_id`, `owner_is_partner`)                       | app_user (`id`, `is_account_partner`) |
| client (`changed_by_user_id`)                                               | app_user (`id`)                       |
| client (`changed_for_user_id`)                                              | app_user (`id`)                       |
| client (`owner_user_id`)                                                    | app_user (`id`)                       |
| client (`changed_by_job`)                                                   | job (`slug`)                          |
| client_brand (`changed_by_user_id`)                                         | app_user (`id`)                       |
| client_brand (`changed_for_user_id`)                                        | app_user (`id`)                       |
| client_brand (`changed_by_job`)                                             | job (`slug`)                          |
| client_research (`changed_by_user_id`)                                      | app_user (`id`)                       |
| client_research (`changed_for_user_id`)                                     | app_user (`id`)                       |
| client_research (`changed_by_job`)                                          | job (`slug`)                          |
| client_research_fact (`changed_by_user_id`)                                 | app_user (`id`)                       |
| client_research_fact (`changed_for_user_id`)                                | app_user (`id`)                       |
| client_research_fact (`changed_by_job`)                                     | job (`slug`)                          |
| client_type (`changed_by_user_id`)                                          | app_user (`id`)                       |
| client_type (`changed_for_user_id`)                                         | app_user (`id`)                       |
| client_type (`changed_by_job`)                                              | job (`slug`)                          |
| client_vertical (`changed_by_user_id`)                                      | app_user (`id`)                       |
| client_vertical (`changed_for_user_id`)                                     | app_user (`id`)                       |
| client_vertical (`changed_by_job`)                                          | job (`slug`)                          |
| commission (`changed_by_user_id`)                                           | app_user (`id`)                       |
| commission (`changed_for_user_id`)                                          | app_user (`id`)                       |
| commission (`changed_by_job`)                                               | job (`slug`)                          |
| commission_payment (`changed_by_user_id`)                                   | app_user (`id`)                       |
| commission_payment (`changed_for_user_id`)                                  | app_user (`id`)                       |
| commission_payment (`changed_by_job`)                                       | job (`slug`)                          |
| commission_share (`changed_by_user_id`)                                     | app_user (`id`)                       |
| commission_share (`changed_for_user_id`)                                    | app_user (`id`)                       |
| commission_share (`changed_by_job`)                                         | job (`slug`)                          |
| commission_tier (`changed_by_user_id`)                                      | app_user (`id`)                       |
| commission_tier (`changed_for_user_id`)                                     | app_user (`id`)                       |
| commission_tier (`partner_user_id`)                                         | app_user (`id`)                       |
| commission_tier (`user_id`)                                                 | app_user (`id`)                       |
| commission_tier (`changed_by_job`)                                          | job (`slug`)                          |
| company_document_template (`changed_by_user_id`)                            | app_user (`id`)                       |
| company_document_template (`changed_for_user_id`)                           | app_user (`id`)                       |
| company_document_template (`changed_by_job`)                                | job (`slug`)                          |
| connector_ask (`assigned_to_user_id`)                                       | app_user (`id`)                       |
| connector_ask (`changed_by_user_id`)                                        | app_user (`id`)                       |
| connector_ask (`changed_for_user_id`)                                       | app_user (`id`)                       |
| connector_ask (`requested_by_user_id`)                                      | app_user (`id`)                       |
| connector_ask (`changed_by_job`)                                            | job (`slug`)                          |
| contract_date_warning (`owner_id`)                                          | app_user (`id`)                       |
| contract_date_warning_preference (`user_id`)                                | app_user (`id`)                       |
| contract_date_warning_preference (`user_id`, `is_account_partner`)          | app_user (`id`, `is_account_partner`) |
| corporate_vendor (`changed_by_user_id`)                                     | app_user (`id`)                       |
| corporate_vendor (`changed_for_user_id`)                                    | app_user (`id`)                       |
| corporate_vendor (`changed_by_job`)                                         | job (`slug`)                          |
| corporate_vendor_category (`changed_by_user_id`)                            | app_user (`id`)                       |
| corporate_vendor_category (`changed_for_user_id`)                           | app_user (`id`)                       |
| corporate_vendor_category (`changed_by_job`)                                | job (`slug`)                          |
| critical_date (`changed_by_user_id`)                                        | app_user (`id`)                       |
| critical_date (`changed_for_user_id`)                                       | app_user (`id`)                       |
| critical_date (`confirmed_by_user_id`)                                      | app_user (`id`)                       |
| critical_date (`resolved_by_user_id`)                                       | app_user (`id`)                       |
| critical_date (`changed_by_job`)                                            | job (`slug`)                          |
| deal (`changed_by_user_id`)                                                 | app_user (`id`)                       |
| deal (`changed_for_user_id`)                                                | app_user (`id`)                       |
| deal (`owner_user_id`)                                                      | app_user (`id`)                       |
| deal (`parked_by_user_id`)                                                  | app_user (`id`)                       |
| deal (`changed_by_job`)                                                     | job (`slug`)                          |
| deal_attention_alert (`owner_user_id`)                                      | app_user (`id`)                       |
| deal_client_website (`changed_by_user_id`)                                  | app_user (`id`)                       |
| deal_client_website (`changed_for_user_id`)                                 | app_user (`id`)                       |
| deal_client_website (`changed_by_job`)                                      | job (`slug`)                          |
| deal_client_website_grant (`user_id`)                                       | app_user (`id`)                       |
| deal_document_comment (`author_user_id`)                                    | app_user (`id`)                       |
| deal_document_comment (`changed_by_user_id`)                                | app_user (`id`)                       |
| deal_document_comment (`changed_for_user_id`)                               | app_user (`id`)                       |
| deal_document_comment (`changed_by_job`)                                    | job (`slug`)                          |
| deal_field_restore (`actor_user_id`)                                        | app_user (`id`)                       |
| deal_kind (`changed_by_user_id`)                                            | app_user (`id`)                       |
| deal_kind (`changed_for_user_id`)                                           | app_user (`id`)                       |
| deal_kind (`changed_by_job`)                                                | job (`slug`)                          |
| deal_mail_change (`decided_by`)                                             | app_user (`id`)                       |
| deal_origin (`changed_by_user_id`)                                          | app_user (`id`)                       |
| deal_origin (`changed_for_user_id`)                                         | app_user (`id`)                       |
| deal_origin (`changed_by_job`)                                              | job (`slug`)                          |
| deal_party (`changed_by_user_id`)                                           | app_user (`id`)                       |
| deal_party (`changed_for_user_id`)                                          | app_user (`id`)                       |
| deal_party (`changed_by_job`)                                               | job (`slug`)                          |
| deal_phase_change (`changed_by_user_id`)                                    | app_user (`id`)                       |
| deal_phase_change (`changed_for_user_id`)                                   | app_user (`id`)                       |
| deal_phase_change (`changed_by_job`)                                        | job (`slug`)                          |
| deal_plan_date (`changed_by_user_id`)                                       | app_user (`id`)                       |
| deal_plan_date (`changed_for_user_id`)                                      | app_user (`id`)                       |
| deal_plan_date (`changed_by_job`)                                           | job (`slug`)                          |
| deal_presentation_crop (`created_by`)                                       | app_user (`id`)                       |
| deal_presentation_revision (`saved_by`)                                     | app_user (`id`)                       |
| deal_property (`changed_by_user_id`)                                        | app_user (`id`)                       |
| deal_property (`changed_for_user_id`)                                       | app_user (`id`)                       |
| deal_property (`changed_by_job`)                                            | job (`slug`)                          |
| deal_reason (`changed_by_user_id`)                                          | app_user (`id`)                       |
| deal_reason (`changed_for_user_id`)                                         | app_user (`id`)                       |
| deal_reason (`changed_by_job`)                                              | job (`slug`)                          |
| deal_service_answer (`changed_by_user_id`)                                  | app_user (`id`)                       |
| deal_service_answer (`changed_for_user_id`)                                 | app_user (`id`)                       |
| deal_service_answer (`changed_by_job`)                                      | job (`slug`)                          |
| deal_service_offer (`changed_by_user_id`)                                   | app_user (`id`)                       |
| deal_service_offer (`changed_for_user_id`)                                  | app_user (`id`)                       |
| deal_service_offer (`offered_by_user_id`)                                   | app_user (`id`)                       |
| deal_service_offer (`changed_by_job`)                                       | job (`slug`)                          |
| deal_service_offer_name (`changed_by_user_id`)                              | app_user (`id`)                       |
| deal_service_offer_name (`changed_for_user_id`)                             | app_user (`id`)                       |
| deal_service_offer_name (`changed_by_job`)                                  | job (`slug`)                          |
| deal_todo_progress (`changed_by_user_id`)                                   | app_user (`id`)                       |
| deal_todo_progress (`changed_for_user_id`)                                  | app_user (`id`)                       |
| deal_todo_progress (`changed_by_job`)                                       | job (`slug`)                          |
| deal_town_history (`changed_by_user_id`)                                    | app_user (`id`)                       |
| deal_town_history (`changed_for_user_id`)                                   | app_user (`id`)                       |
| deal_town_history (`confirmed_by_user_id`, `confirmer_is_partner`)          | app_user (`id`, `is_account_partner`) |
| deal_town_history (`changed_by_job`)                                        | job (`slug`)                          |
| deal_town_history_agent (`changed_by_user_id`)                              | app_user (`id`)                       |
| deal_town_history_agent (`changed_for_user_id`)                             | app_user (`id`)                       |
| deal_town_history_agent (`changed_by_job`)                                  | job (`slug`)                          |
| deal_watch_cursor (`user_id`)                                               | app_user (`id`)                       |
| deal_watch_delivery (`user_id`)                                             | app_user (`id`)                       |
| deal_watch_subscription (`user_id`)                                         | app_user (`id`)                       |
| design_template (`changed_by_user_id`)                                      | app_user (`id`)                       |
| design_template (`changed_for_user_id`)                                     | app_user (`id`)                       |
| design_template (`changed_by_job`)                                          | job (`slug`)                          |
| do_not_contact (`changed_by_user_id`)                                       | app_user (`id`)                       |
| do_not_contact (`changed_for_user_id`)                                      | app_user (`id`)                       |
| do_not_contact (`changed_by_job`)                                           | job (`slug`)                          |
| doc_action_preference (`owner_user_id`, `is_account_partner`)               | app_user (`id`, `is_account_partner`) |
| doc_brief (`owner_user_id`)                                                 | app_user (`id`)                       |
| doc_chat_share (`recipient_user_id`, `is_account_partner`)                  | app_user (`id`, `is_account_partner`) |
| doc_conversation (`owner_user_id`, `is_account_partner`)                    | app_user (`id`, `is_account_partner`) |
| doc_deal_decision (`owner_user_id`)                                         | app_user (`id`)                       |
| doc_draft_rewrite (`owner_user_id`, `is_account_partner`)                   | app_user (`id`, `is_account_partner`) |
| doc_event (`owner_user_id`)                                                 | app_user (`id`)                       |
| doc_exclusion_rule (`owner_user_id`)                                        | app_user (`id`)                       |
| doc_handled_deal_contact (`owner_user_id`, `is_account_partner`)            | app_user (`id`, `is_account_partner`) |
| doc_handled_deal_contact (`undone_by_user_id`)                              | app_user (`id`)                       |
| doc_handled_deal_fact (`owner_user_id`, `is_account_partner`)               | app_user (`id`, `is_account_partner`) |
| doc_handled_deal_fact (`undone_by_user_id`)                                 | app_user (`id`)                       |
| doc_handled_playbook_step (`owner_user_id`, `is_account_partner`)           | app_user (`id`, `is_account_partner`) |
| doc_handled_playbook_step (`undone_by_user_id`)                             | app_user (`id`)                       |
| doc_judgment_job (`owner_user_id`, `is_account_partner`)                    | app_user (`id`, `is_account_partner`) |
| doc_link (`owner_user_id`, `is_account_partner`)                            | app_user (`id`, `is_account_partner`) |
| doc_memory_note (`owner_user_id`)                                           | app_user (`id`)                       |
| doc_model_choice (`owner_user_id`, `is_account_partner`)                    | app_user (`id`, `is_account_partner`) |
| doc_nudge_draft (`owner_user_id`)                                           | app_user (`id`)                       |
| doc_preference (`changed_by_user_id`, `is_account_partner`)                 | app_user (`id`, `is_account_partner`) |
| doc_preference (`owner_user_id`, `is_account_partner`)                      | app_user (`id`, `is_account_partner`) |
| doc_preference_learning (`user_id`)                                         | app_user (`id`)                       |
| doc_preference_signal (`user_id`)                                           | app_user (`id`)                       |
| doc_standing_job (`owner_user_id`, `is_account_partner`)                    | app_user (`id`, `is_account_partner`) |
| doc_voice_curator (`user_id`, `partner`)                                    | app_user (`id`, `is_account_partner`) |
| doc_watch (`owner_user_id`, `is_account_partner`)                           | app_user (`id`, `is_account_partner`) |
| doc_work (`decided_by_user_id`)                                             | app_user (`id`)                       |
| doc_work (`owner_user_id`)                                                  | app_user (`id`)                       |
| document (`changed_by_user_id`)                                             | app_user (`id`)                       |
| document (`changed_for_user_id`)                                            | app_user (`id`)                       |
| document (`changed_by_job`)                                                 | job (`slug`)                          |
| document_extraction (`changed_by_user_id`)                                  | app_user (`id`)                       |
| document_extraction (`changed_for_user_id`)                                 | app_user (`id`)                       |
| document_extraction (`changed_by_job`)                                      | job (`slug`)                          |
| document_kind (`changed_by_user_id`)                                        | app_user (`id`)                       |
| document_kind (`changed_for_user_id`)                                       | app_user (`id`)                       |
| document_kind (`changed_by_job`)                                            | job (`slug`)                          |
| email (`changed_by_user_id`)                                                | app_user (`id`)                       |
| email (`changed_for_user_id`)                                               | app_user (`id`)                       |
| email (`changed_by_job`)                                                    | job (`slug`)                          |
| email_document (`changed_by_user_id`)                                       | app_user (`id`)                       |
| email_document (`changed_for_user_id`)                                      | app_user (`id`)                       |
| email_document (`changed_by_job`)                                           | job (`slug`)                          |
| email_mailbox (`changed_by_user_id`)                                        | app_user (`id`)                       |
| email_mailbox (`changed_for_user_id`)                                       | app_user (`id`)                       |
| email_mailbox (`user_id`)                                                   | app_user (`id`)                       |
| email_mailbox (`changed_by_job`)                                            | job (`slug`)                          |
| email_recipient (`changed_by_user_id`)                                      | app_user (`id`)                       |
| email_recipient (`changed_for_user_id`)                                     | app_user (`id`)                       |
| email_recipient (`changed_by_job`)                                          | job (`slug`)                          |
| first_time_sender_email (`mailbox_user_id`, `is_account_partner`)           | app_user (`id`, `is_account_partner`) |
| home_mark (`changed_by_user_id`)                                            | app_user (`id`)                       |
| home_mark (`changed_for_user_id`)                                           | app_user (`id`)                       |
| home_mark (`user_id`)                                                       | app_user (`id`)                       |
| home_mark (`changed_by_job`)                                                | job (`slug`)                          |
| home_update (`changed_by_user_id`)                                          | app_user (`id`)                       |
| home_update (`changed_for_user_id`)                                         | app_user (`id`)                       |
| home_update (`user_id`)                                                     | app_user (`id`)                       |
| home_update (`changed_by_job`)                                              | job (`slug`)                          |
| home_vendor_focus (`user_id`)                                               | app_user (`id`)                       |
| how_found (`changed_by_user_id`)                                            | app_user (`id`)                       |
| how_found (`changed_for_user_id`)                                           | app_user (`id`)                       |
| how_found (`changed_by_job`)                                                | job (`slug`)                          |
| idea (`changed_by_user_id`)                                                 | app_user (`id`)                       |
| idea (`changed_for_user_id`)                                                | app_user (`id`)                       |
| idea (`changed_by_job`)                                                     | job (`slug`)                          |
| imported_change (`changed_by_user_id`)                                      | app_user (`id`)                       |
| imported_change (`changed_for_user_id`)                                     | app_user (`id`)                       |
| imported_change (`changed_by_job`)                                          | job (`slug`)                          |
| imported_deal_board (`changed_by_user_id`)                                  | app_user (`id`)                       |
| imported_deal_board (`changed_for_user_id`)                                 | app_user (`id`)                       |
| imported_deal_board (`changed_by_job`)                                      | job (`slug`)                          |
| imported_deal_history (`changed_by_user_id`)                                | app_user (`id`)                       |
| imported_deal_history (`changed_by_job`)                                    | job (`slug`)                          |
| imported_deal_invoiced (`changed_by_user_id`)                               | app_user (`id`)                       |
| imported_deal_invoiced (`changed_for_user_id`)                              | app_user (`id`)                       |
| imported_deal_invoiced (`changed_by_job`)                                   | job (`slug`)                          |
| imported_deal_owner (`changed_by_user_id`)                                  | app_user (`id`)                       |
| imported_deal_owner (`changed_for_user_id`)                                 | app_user (`id`)                       |
| imported_deal_owner (`user_id`)                                             | app_user (`id`)                       |
| imported_deal_owner (`changed_by_job`)                                      | job (`slug`)                          |
| imported_deal_party (`changed_by_user_id`)                                  | app_user (`id`)                       |
| imported_deal_party (`changed_for_user_id`)                                 | app_user (`id`)                       |
| imported_deal_party (`changed_by_job`)                                      | job (`slug`)                          |
| introduction (`changed_by_user_id`)                                         | app_user (`id`)                       |
| introduction (`changed_for_user_id`)                                        | app_user (`id`)                       |
| introduction (`introduced_by_user_id`)                                      | app_user (`id`)                       |
| introduction (`changed_by_job`)                                             | job (`slug`)                          |
| introduction_dismissal (`changed_by_user_id`)                               | app_user (`id`)                       |
| introduction_dismissal (`changed_for_user_id`)                              | app_user (`id`)                       |
| introduction_dismissal (`changed_by_job`)                                   | job (`slug`)                          |
| invoice_email (`changed_by_user_id`)                                        | app_user (`id`)                       |
| invoice_email (`changed_for_user_id`)                                       | app_user (`id`)                       |
| invoice_email (`changed_by_job`)                                            | job (`slug`)                          |
| invoice_mailbox (`changed_by_user_id`)                                      | app_user (`id`)                       |
| invoice_mailbox (`changed_for_user_id`)                                     | app_user (`id`)                       |
| invoice_mailbox (`changed_by_job`)                                          | job (`slug`)                          |
| job_health (`owner_user_id`)                                                | app_user (`id`)                       |
| job_run (`owner_user_id`)                                                   | app_user (`id`)                       |
| knowledge_concept (`changed_by_user_id`)                                    | app_user (`id`)                       |
| knowledge_concept (`changed_for_user_id`)                                   | app_user (`id`)                       |
| knowledge_concept (`changed_by_job`)                                        | job (`slug`)                          |
| knowledge_concept_link (`changed_by_user_id`)                               | app_user (`id`)                       |
| knowledge_concept_link (`changed_for_user_id`)                              | app_user (`id`)                       |
| knowledge_concept_link (`changed_by_job`)                                   | job (`slug`)                          |
| knowledge_concept_synonym (`changed_by_user_id`)                            | app_user (`id`)                       |
| knowledge_concept_synonym (`changed_for_user_id`)                           | app_user (`id`)                       |
| knowledge_concept_synonym (`changed_by_job`)                                | job (`slug`)                          |
| knowledge_item (`changed_by_user_id`)                                       | app_user (`id`)                       |
| knowledge_item (`changed_for_user_id`)                                      | app_user (`id`)                       |
| knowledge_item (`private_to_user_id`, `owner_is_partner`)                   | app_user (`id`, `is_account_partner`) |
| knowledge_item (`changed_by_job`)                                           | job (`slug`)                          |
| knowledge_revision (`approved_by_user_id`, `approver_is_partner`)           | app_user (`id`, `is_account_partner`) |
| knowledge_revision (`changed_by_user_id`)                                   | app_user (`id`)                       |
| knowledge_revision (`changed_for_user_id`)                                  | app_user (`id`)                       |
| knowledge_revision (`changed_by_job`)                                       | job (`slug`)                          |
| knowledge_revision_topic (`changed_by_user_id`)                             | app_user (`id`)                       |
| knowledge_revision_topic (`changed_for_user_id`)                            | app_user (`id`)                       |
| knowledge_revision_topic (`changed_by_job`)                                 | job (`slug`)                          |
| knowledge_scope (`changed_by_user_id`)                                      | app_user (`id`)                       |
| knowledge_scope (`changed_for_user_id`)                                     | app_user (`id`)                       |
| knowledge_scope (`changed_by_job`)                                          | job (`slug`)                          |
| knowledge_source (`changed_by_user_id`)                                     | app_user (`id`)                       |
| knowledge_source (`changed_for_user_id`)                                    | app_user (`id`)                       |
| knowledge_source (`changed_by_job`)                                         | job (`slug`)                          |
| knowledge_supersession (`changed_by_user_id`)                               | app_user (`id`)                       |
| knowledge_supersession (`changed_for_user_id`)                              | app_user (`id`)                       |
| knowledge_supersession (`changed_by_job`)                                   | job (`slug`)                          |
| knowledge_topic (`changed_by_user_id`)                                      | app_user (`id`)                       |
| knowledge_topic (`changed_for_user_id`)                                     | app_user (`id`)                       |
| knowledge_topic (`changed_by_job`)                                          | job (`slug`)                          |
| lead_contact_draft (`changed_by_user_id`)                                   | app_user (`id`)                       |
| lead_contact_draft (`changed_for_user_id`)                                  | app_user (`id`)                       |
| lead_contact_draft (`owner_user_id`)                                        | app_user (`id`)                       |
| lead_contact_draft (`changed_by_job`)                                       | job (`slug`)                          |
| lead_email_attention (`acknowledged_by_user_id`, `acknowledger_is_partner`) | app_user (`id`, `is_account_partner`) |
| lead_email_evidence (`mailbox_user_id`)                                     | app_user (`id`)                       |
| lead_lane (`changed_by_user_id`)                                            | app_user (`id`)                       |
| lead_lane (`changed_for_user_id`)                                           | app_user (`id`)                       |
| lead_lane (`changed_by_job`)                                                | job (`slug`)                          |
| lead_opportunity_review (`reviewer_id`, `reviewer_is_partner`)              | app_user (`id`, `is_account_partner`) |
| lead_outreach_control (`changed_by_user_id`)                                | app_user (`id`)                       |
| lead_outreach_control (`changed_for_user_id`)                               | app_user (`id`)                       |
| lead_outreach_control (`owner_user_id`)                                     | app_user (`id`)                       |
| lead_outreach_control (`changed_by_job`)                                    | job (`slug`)                          |
| lead_outreach_draft_edit (`changed_by_user_id`)                             | app_user (`id`)                       |
| lead_outreach_draft_edit (`changed_for_user_id`)                            | app_user (`id`)                       |
| lead_outreach_draft_edit (`changed_by_job`)                                 | job (`slug`)                          |
| lead_outreach_send (`changed_by_user_id`)                                   | app_user (`id`)                       |
| lead_outreach_send (`changed_for_user_id`)                                  | app_user (`id`)                       |
| lead_outreach_send (`owner_user_id`)                                        | app_user (`id`)                       |
| lead_outreach_send (`changed_by_job`)                                       | job (`slug`)                          |
| lead_sequence (`changed_by_user_id`)                                        | app_user (`id`)                       |
| lead_sequence (`changed_for_user_id`)                                       | app_user (`id`)                       |
| lead_sequence (`changed_by_job`)                                            | job (`slug`)                          |
| lead_sequence_enrollment (`approved_by_user_id`)                            | app_user (`id`)                       |
| lead_sequence_enrollment (`changed_by_user_id`)                             | app_user (`id`)                       |
| lead_sequence_enrollment (`changed_for_user_id`)                            | app_user (`id`)                       |
| lead_sequence_enrollment (`owner_user_id`)                                  | app_user (`id`)                       |
| lead_sequence_enrollment (`changed_by_job`)                                 | job (`slug`)                          |
| lead_sequence_step (`changed_by_user_id`)                                   | app_user (`id`)                       |
| lead_sequence_step (`changed_for_user_id`)                                  | app_user (`id`)                       |
| lead_sequence_step (`changed_by_job`)                                       | job (`slug`)                          |
| lead_stage_move (`changed_by_user_id`)                                      | app_user (`id`)                       |
| lead_stage_move (`changed_for_user_id`)                                     | app_user (`id`)                       |
| lead_stage_move (`changed_by_job`)                                          | job (`slug`)                          |
| lead_walkin_log (`changed_by_user_id`)                                      | app_user (`id`)                       |
| lead_walkin_log (`changed_for_user_id`)                                     | app_user (`id`)                       |
| lead_walkin_log (`owner_user_id`)                                           | app_user (`id`)                       |
| lead_walkin_log (`changed_by_job`)                                          | job (`slug`)                          |
| lease (`changed_by_user_id`)                                                | app_user (`id`)                       |
| lease (`changed_for_user_id`)                                               | app_user (`id`)                       |
| lease (`changed_by_job`)                                                    | job (`slug`)                          |
| lease_option (`changed_by_user_id`)                                         | app_user (`id`)                       |
| lease_option (`changed_for_user_id`)                                        | app_user (`id`)                       |
| lease_option (`changed_by_job`)                                             | job (`slug`)                          |
| lease_suite (`changed_by_user_id`)                                          | app_user (`id`)                       |
| lease_suite (`changed_for_user_id`)                                         | app_user (`id`)                       |
| lease_suite (`changed_by_job`)                                              | job (`slug`)                          |
| lease_version (`changed_by_user_id`)                                        | app_user (`id`)                       |
| lease_version (`changed_for_user_id`)                                       | app_user (`id`)                       |
| lease_version (`changed_by_job`)                                            | job (`slug`)                          |
| market (`changed_by_user_id`)                                               | app_user (`id`)                       |
| market (`changed_for_user_id`)                                              | app_user (`id`)                       |
| market (`changed_by_job`)                                                   | job (`slug`)                          |
| market_city (`changed_by_user_id`)                                          | app_user (`id`)                       |
| market_city (`changed_for_user_id`)                                         | app_user (`id`)                       |
| market_city (`changed_by_job`)                                              | job (`slug`)                          |
| market_county (`changed_by_user_id`)                                        | app_user (`id`)                       |
| market_county (`changed_for_user_id`)                                       | app_user (`id`)                       |
| market_county (`changed_by_job`)                                            | job (`slug`)                          |
| marketing_inquiry_response (`responder_id`)                                 | app_user (`id`)                       |
| marketing_inquiry_seen (`seen_by_user_id`)                                  | app_user (`id`)                       |
| measurement (`changed_by_user_id`)                                          | app_user (`id`)                       |
| measurement (`changed_for_user_id`)                                         | app_user (`id`)                       |
| measurement (`changed_by_job`)                                              | job (`slug`)                          |
| merged_party (`changed_by_user_id`)                                         | app_user (`id`)                       |
| merged_party (`changed_for_user_id`)                                        | app_user (`id`)                       |
| merged_party (`changed_by_job`)                                             | job (`slug`)                          |
| morning_digest_delivery (`user_id`)                                         | app_user (`id`)                       |
| morning_digest_delivery (`user_id`, `is_account_partner`)                   | app_user (`id`, `is_account_partner`) |
| morning_digest_preference (`user_id`)                                       | app_user (`id`)                       |
| morning_digest_preference (`user_id`, `is_account_partner`)                 | app_user (`id`, `is_account_partner`) |
| name_permission (`changed_by_user_id`)                                      | app_user (`id`)                       |
| name_permission (`changed_for_user_id`)                                     | app_user (`id`)                       |
| name_permission (`granted_to_user_id`)                                      | app_user (`id`)                       |
| name_permission (`changed_by_job`)                                          | job (`slug`)                          |
| national_account (`changed_by_user_id`)                                     | app_user (`id`)                       |
| national_account (`changed_for_user_id`)                                    | app_user (`id`)                       |
| national_account (`changed_by_job`)                                         | job (`slug`)                          |
| national_account_owner (`changed_by_user_id`)                               | app_user (`id`)                       |
| national_account_owner (`changed_for_user_id`)                              | app_user (`id`)                       |
| national_account_owner (`owner_id`, `owner_is_partner`)                     | app_user (`id`, `is_account_partner`) |
| national_account_owner (`changed_by_job`)                                   | job (`slug`)                          |
| next_step (`changed_by_user_id`)                                            | app_user (`id`)                       |
| next_step (`changed_for_user_id`)                                           | app_user (`id`)                       |
| next_step (`changed_by_job`)                                                | job (`slug`)                          |
| offer (`changed_by_user_id`)                                                | app_user (`id`)                       |
| offer (`changed_for_user_id`)                                               | app_user (`id`)                       |
| offer (`changed_by_job`)                                                    | job (`slug`)                          |
| offer_claim (`changed_by_user_id`)                                          | app_user (`id`)                       |
| offer_claim (`changed_for_user_id`)                                         | app_user (`id`)                       |
| offer_claim (`changed_by_job`)                                              | job (`slug`)                          |
| offer_document (`changed_by_user_id`)                                       | app_user (`id`)                       |
| offer_document (`changed_for_user_id`)                                      | app_user (`id`)                       |
| offer_document (`changed_by_job`)                                           | job (`slug`)                          |
| ontology_revision (`changed_by_user_id`)                                    | app_user (`id`)                       |
| ontology_revision (`changed_for_user_id`)                                   | app_user (`id`)                       |
| ontology_revision (`decided_by_user_id`, `account_partner`)                 | app_user (`id`, `is_account_partner`) |
| ontology_revision (`changed_by_job`)                                        | job (`slug`)                          |
| ontology_revision (`decided_by_job`)                                        | job (`slug`)                          |
| outside_id (`changed_by_user_id`)                                           | app_user (`id`)                       |
| outside_id (`changed_for_user_id`)                                          | app_user (`id`)                       |
| outside_id (`changed_by_job`)                                               | job (`slug`)                          |
| partner_ask (`author_id`, `is_account_partner`)                             | app_user (`id`, `is_account_partner`) |
| partner_ask (`recipient_id`, `is_account_partner`)                          | app_user (`id`, `is_account_partner`) |
| partner_push_event (`user_id`)                                              | app_user (`id`)                       |
| party (`changed_by_user_id`)                                                | app_user (`id`)                       |
| party (`changed_for_user_id`)                                               | app_user (`id`)                       |
| party (`changed_by_job`)                                                    | job (`slug`)                          |
| party_company (`changed_by_user_id`)                                        | app_user (`id`)                       |
| party_company (`changed_for_user_id`)                                       | app_user (`id`)                       |
| party_company (`changed_by_job`)                                            | job (`slug`)                          |
| party_document (`changed_by_user_id`)                                       | app_user (`id`)                       |
| party_document (`changed_for_user_id`)                                      | app_user (`id`)                       |
| party_document (`changed_by_job`)                                           | job (`slug`)                          |
| party_email (`changed_by_user_id`)                                          | app_user (`id`)                       |
| party_email (`changed_for_user_id`)                                         | app_user (`id`)                       |
| party_email (`changed_by_job`)                                              | job (`slug`)                          |
| party_link (`changed_by_user_id`)                                           | app_user (`id`)                       |
| party_link (`changed_for_user_id`)                                          | app_user (`id`)                       |
| party_link (`recipient_user_id`)                                            | app_user (`id`)                       |
| party_link (`changed_by_job`)                                               | job (`slug`)                          |
| party_phone (`changed_by_user_id`)                                          | app_user (`id`)                       |
| party_phone (`changed_for_user_id`)                                         | app_user (`id`)                       |
| party_phone (`changed_by_job`)                                              | job (`slug`)                          |
| party_role (`changed_by_user_id`)                                           | app_user (`id`)                       |
| party_role (`changed_for_user_id`)                                          | app_user (`id`)                       |
| party_role (`owner_user_id`)                                                | app_user (`id`)                       |
| party_role (`changed_by_job`)                                               | job (`slug`)                          |
| party_specialty (`changed_by_user_id`)                                      | app_user (`id`)                       |
| party_specialty (`changed_for_user_id`)                                     | app_user (`id`)                       |
| party_specialty (`changed_by_job`)                                          | job (`slug`)                          |
| party_territory (`changed_by_user_id`)                                      | app_user (`id`)                       |
| party_territory (`changed_for_user_id`)                                     | app_user (`id`)                       |
| party_territory (`changed_by_job`)                                          | job (`slug`)                          |
| party_territory_review (`changed_by_user_id`)                               | app_user (`id`)                       |
| party_territory_review (`changed_for_user_id`)                              | app_user (`id`)                       |
| party_territory_review (`reviewed_by_user_id`)                              | app_user (`id`)                       |
| party_territory_review (`reviewed_for_user_id`)                             | app_user (`id`)                       |
| party_territory_review (`changed_by_job`)                                   | job (`slug`)                          |
| party_territory_review (`reviewed_by_job`)                                  | job (`slug`)                          |
| payment_receipt_email (`changed_by_user_id`)                                | app_user (`id`)                       |
| payment_receipt_email (`changed_for_user_id`)                               | app_user (`id`)                       |
| payment_receipt_email (`changed_by_job`)                                    | job (`slug`)                          |
| payment_receipt_mailbox (`changed_by_user_id`)                              | app_user (`id`)                       |
| payment_receipt_mailbox (`changed_for_user_id`)                             | app_user (`id`)                       |
| payment_receipt_mailbox (`changed_by_job`)                                  | job (`slug`)                          |
| phase (`changed_by_user_id`)                                                | app_user (`id`)                       |
| phase (`changed_for_user_id`)                                               | app_user (`id`)                       |
| phase (`changed_by_job`)                                                    | job (`slug`)                          |
| playbook_completion (`changed_by_user_id`)                                  | app_user (`id`)                       |
| playbook_completion (`changed_for_user_id`)                                 | app_user (`id`)                       |
| playbook_completion (`changed_by_job`)                                      | job (`slug`)                          |
| playbook_override (`changed_by_user_id`)                                    | app_user (`id`)                       |
| playbook_override (`changed_for_user_id`)                                   | app_user (`id`)                       |
| playbook_override (`changed_by_job`)                                        | job (`slug`)                          |
| playbook_snapshot (`prepared_by_user_id`)                                   | app_user (`id`)                       |
| playbook_snapshot (`released_by_user_id`)                                   | app_user (`id`)                       |
| playbook_step (`changed_by_user_id`)                                        | app_user (`id`)                       |
| playbook_step (`changed_for_user_id`)                                       | app_user (`id`)                       |
| playbook_step (`changed_by_job`)                                            | job (`slug`)                          |
| portal_document_request (`requested_by`)                                    | app_user (`id`)                       |
| portal_enrollment (`enrolled_by`)                                           | app_user (`id`)                       |
| portal_mail_delivery (`sender_user_id`)                                     | app_user (`id`)                       |
| portal_message (`author_user_id`)                                           | app_user (`id`)                       |
| portal_preview_grant (`partner_user_id`)                                    | app_user (`id`)                       |
| portal_release (`released_by`)                                              | app_user (`id`)                       |
| portal_session (`partner_user_id`)                                          | app_user (`id`)                       |
| post (`changed_by_user_id`)                                                 | app_user (`id`)                       |
| post (`changed_for_user_id`)                                                | app_user (`id`)                       |
| post (`changed_by_job`)                                                     | job (`slug`)                          |
| post_media (`changed_by_user_id`)                                           | app_user (`id`)                       |
| post_media (`changed_for_user_id`)                                          | app_user (`id`)                       |
| post_media (`changed_by_job`)                                               | job (`slug`)                          |
| post_review (`changed_by_user_id`)                                          | app_user (`id`)                       |
| post_review (`changed_for_user_id`)                                         | app_user (`id`)                       |
| post_review (`changed_by_job`)                                              | job (`slug`)                          |
| post_text (`changed_by_user_id`)                                            | app_user (`id`)                       |
| post_text (`changed_for_user_id`)                                           | app_user (`id`)                       |
| post_text (`changed_by_job`)                                                | job (`slug`)                          |
| post_visual_revision (`changed_by_user_id`)                                 | app_user (`id`)                       |
| post_visual_revision (`changed_for_user_id`)                                | app_user (`id`)                       |
| post_visual_revision (`requested_by_user_id`)                               | app_user (`id`)                       |
| post_visual_revision (`changed_by_job`)                                     | job (`slug`)                          |
| practice_stage (`changed_by_user_id`)                                       | app_user (`id`)                       |
| practice_stage (`changed_for_user_id`)                                      | app_user (`id`)                       |
| practice_stage (`changed_by_job`)                                           | job (`slug`)                          |
| presentation_approved_brand (`approved_by`)                                 | app_user (`id`)                       |
| property (`changed_by_user_id`)                                             | app_user (`id`)                       |
| property (`changed_for_user_id`)                                            | app_user (`id`)                       |
| property (`changed_by_job`)                                                 | job (`slug`)                          |
| property_market_city (`changed_by_user_id`)                                 | app_user (`id`)                       |
| property_market_city (`changed_for_user_id`)                                | app_user (`id`)                       |
| property_market_city (`changed_by_job`)                                     | job (`slug`)                          |
| proposal (`ball_user_id`)                                                   | app_user (`id`)                       |
| proposal (`ball_user_id`, `ball_is_account_partner`)                        | app_user (`id`, `is_account_partner`) |
| proposal (`changed_by_user_id`)                                             | app_user (`id`)                       |
| proposal (`changed_for_user_id`)                                            | app_user (`id`)                       |
| proposal (`decided_by_user_id`)                                             | app_user (`id`)                       |
| proposal (`changed_by_job`)                                                 | job (`slug`)                          |
| proposal (`proposed_by_job`)                                                | job (`slug`)                          |
| record_seen (`user_id`, `is_account_partner`)                               | app_user (`id`, `is_account_partner`) |
| record_visit_snapshot (`user_id`, `is_account_partner`)                     | app_user (`id`, `is_account_partner`) |
| referral_outcome (`changed_by_user_id`)                                     | app_user (`id`)                       |
| referral_outcome (`changed_for_user_id`)                                    | app_user (`id`)                       |
| referral_outcome (`changed_by_job`)                                         | job (`slug`)                          |
| reply_draft (`changed_by_user_id`)                                          | app_user (`id`)                       |
| reply_draft (`changed_for_user_id`)                                         | app_user (`id`)                       |
| reply_draft (`owner_user_id`)                                               | app_user (`id`)                       |
| reply_draft (`changed_by_job`)                                              | job (`slug`)                          |
| reply_draft (`proposed_by_job`)                                             | job (`slug`)                          |
| reply_draft_document (`changed_by_user_id`)                                 | app_user (`id`)                       |
| reply_draft_document (`changed_for_user_id`)                                | app_user (`id`)                       |
| reply_draft_document (`changed_by_job`)                                     | job (`slug`)                          |
| reply_draft_sent_capture (`mailbox_user_id`)                                | app_user (`id`)                       |
| role (`changed_by_user_id`)                                                 | app_user (`id`)                       |
| role (`changed_for_user_id`)                                                | app_user (`id`)                       |
| role (`changed_by_job`)                                                     | job (`slug`)                          |
| save_receipt (`knowledge_user_id`)                                          | app_user (`id`)                       |
| social_account (`changed_by_user_id`)                                       | app_user (`id`)                       |
| social_account (`changed_for_user_id`)                                      | app_user (`id`)                       |
| social_account (`owner_party_id`, `x_owned_by_partner`)                     | app_user (`id`, `is_account_partner`) |
| social_account (`changed_by_job`)                                           | job (`slug`)                          |
| social_sign_in (`signed_in_by_user_id`)                                     | app_user (`id`)                       |
| space_need (`changed_by_user_id`)                                           | app_user (`id`)                       |
| space_need (`changed_for_user_id`)                                          | app_user (`id`)                       |
| space_need (`changed_by_job`)                                               | job (`slug`)                          |
| specialty (`changed_by_user_id`)                                            | app_user (`id`)                       |
| specialty (`changed_for_user_id`)                                           | app_user (`id`)                       |
| specialty (`changed_by_job`)                                                | job (`slug`)                          |
| stage (`changed_by_user_id`)                                                | app_user (`id`)                       |
| stage (`changed_for_user_id`)                                               | app_user (`id`)                       |
| stage (`changed_by_job`)                                                    | job (`slug`)                          |
| suite (`changed_by_user_id`)                                                | app_user (`id`)                       |
| suite (`changed_for_user_id`)                                               | app_user (`id`)                       |
| suite (`changed_by_job`)                                                    | job (`slug`)                          |
| territory (`changed_by_user_id`)                                            | app_user (`id`)                       |
| territory (`changed_for_user_id`)                                           | app_user (`id`)                       |
| territory (`changed_by_job`)                                                | job (`slug`)                          |
| territory_piece (`changed_by_user_id`)                                      | app_user (`id`)                       |
| territory_piece (`changed_for_user_id`)                                     | app_user (`id`)                       |
| territory_piece (`changed_by_job`)                                          | job (`slug`)                          |
| territory_radar_delivery (`user_id`, `is_account_partner`)                  | app_user (`id`, `is_account_partner`) |
| territory_radar_partner_state (`user_id`, `is_account_partner`)             | app_user (`id`, `is_account_partner`) |
| todo (`changed_by_user_id`)                                                 | app_user (`id`)                       |
| todo (`changed_for_user_id`)                                                | app_user (`id`)                       |
| todo (`changed_by_job`)                                                     | job (`slug`)                          |
| tour_plan (`changed_by_user_id`)                                            | app_user (`id`)                       |
| tour_plan (`changed_for_user_id`)                                           | app_user (`id`)                       |
| tour_plan (`changed_by_job`)                                                | job (`slug`)                          |
| tour_stop (`changed_by_user_id`)                                            | app_user (`id`)                       |
| tour_stop (`changed_for_user_id`)                                           | app_user (`id`)                       |
| tour_stop (`changed_by_job`)                                                | job (`slug`)                          |
| typical_length (`changed_by_user_id`)                                       | app_user (`id`)                       |
| typical_length (`changed_for_user_id`)                                      | app_user (`id`)                       |
| typical_length (`changed_by_job`)                                           | job (`slug`)                          |
| updates_filing_check (`user_id`)                                            | app_user (`id`)                       |
| user_preference (`changed_by_user_id`)                                      | app_user (`id`)                       |
| user_preference (`changed_for_user_id`)                                     | app_user (`id`)                       |
| user_preference (`user_id`)                                                 | app_user (`id`)                       |
| user_preference (`changed_by_job`)                                          | job (`slug`)                          |
| vendor_loan_program (`changed_by_user_id`)                                  | app_user (`id`)                       |
| vendor_loan_program (`changed_for_user_id`)                                 | app_user (`id`)                       |
| vendor_loan_program (`changed_by_job`)                                      | job (`slug`)                          |
| vendor_vertical (`changed_by_user_id`)                                      | app_user (`id`)                       |
| vendor_vertical (`changed_for_user_id`)                                     | app_user (`id`)                       |
| vendor_vertical (`changed_by_job`)                                          | job (`slug`)                          |
| weekly_call (`opened_by_user_id`, `opened_by_partner`)                      | app_user (`id`, `is_account_partner`) |
| weekly_call_deal_owner (`owner_user_id`, `owner_is_partner`)                | app_user (`id`, `is_account_partner`) |
| weekly_call_excerpt (`decided_by_user_id`, `decided_by_partner`)            | app_user (`id`, `is_account_partner`) |
| weekly_call_input (`consented_by_user_id`, `consenting_partner`)            | app_user (`id`, `is_account_partner`) |
| weekly_review (`changed_by_user_id`)                                        | app_user (`id`)                       |
| weekly_review (`changed_by_user_id`, `reviewer_is_partner`)                 | app_user (`id`, `is_account_partner`) |
| weekly_review (`changed_for_user_id`)                                       | app_user (`id`)                       |
| weekly_review (`changed_by_job`)                                            | job (`slug`)                          |
| workflow (`changed_by_user_id`)                                             | app_user (`id`)                       |
| workflow (`changed_for_user_id`)                                            | app_user (`id`)                       |
| workflow (`changed_by_job`)                                                 | job (`slug`)                          |

## Connects to

Numbers count foreign keys between the two areas.

[Activity](viewpoint-activity.md) (16) · [Changes and preferences](viewpoint-changes-preferences.md) (17) · [Client portal](viewpoint-client-portal.md) (7) · [Client websites](viewpoint-website.md) (4) · [Clients](viewpoint-clients.md) (26) · [Commissions](viewpoint-commissions.md) (18) · [Deals](viewpoint-deals.md) (53) · [Doc](viewpoint-doc.md) (29) · [Documents](viewpoint-documents.md) (16) · [Email](viewpoint-email.md) (23) · [Home and calendar](viewpoint-home-calendar.md) (35) · [Imported deals](viewpoint-imported-deals.md) (15) · [Invoices](viewpoint-invoices.md) (12) · [Knowledge](viewpoint-knowledge.md) (38) · [Leads](viewpoint-leads.md) (42) · [Leases](viewpoint-leases.md) (17) · [Marketing categories](viewpoint-marketing-categories.md) (6) · [Marketing posts](viewpoint-marketing-posts.md) (6) · [Marketing review](viewpoint-marketing-review.md) (12) · [Offers](viewpoint-offers.md) (17) · [Ontology](viewpoint-ontology.md) (5) · [Paid ads](viewpoint-paid-ads.md) (4) · [People](viewpoint-people.md) (22) · [Property](viewpoint-property.md) (18) · [Relationships](viewpoint-relationships.md) (42) · [Social accounts](viewpoint-social-accounts.md) (5) · [Territory Radar](viewpoint-territory-radar.md) (2) · [Tours](viewpoint-tours.md) (6) · [Vendors and territories](viewpoint-vendors-territories.md) (39) · [Weekly call](viewpoint-weekly-call.md) (4) · [Workflows](viewpoint-workflows.md) (20)

## Tables

- app_user
- job
- job_health
- job_run
