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

| From table and columns                                                                                         | To table and columns                                      |
| -------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| [activity](next.activity.md) (`calendar_review_user_id`)                                                       | [app_user](next.app_user.md) (`id`)                       |
| [activity](next.activity.md) (`call_owner_user_id`)                                                            | [app_user](next.app_user.md) (`id`)                       |
| [activity](next.activity.md) (`changed_by_user_id`)                                                            | [app_user](next.app_user.md) (`id`)                       |
| [activity](next.activity.md) (`changed_for_user_id`)                                                           | [app_user](next.app_user.md) (`id`)                       |
| [activity](next.activity.md) (`changed_by_job`)                                                                | [job](next.job.md) (`slug`)                               |
| [activity_about](next.activity_about.md) (`changed_by_user_id`)                                                | [app_user](next.app_user.md) (`id`)                       |
| [activity_about](next.activity_about.md) (`changed_for_user_id`)                                               | [app_user](next.app_user.md) (`id`)                       |
| [activity_about](next.activity_about.md) (`changed_by_job`)                                                    | [job](next.job.md) (`slug`)                               |
| [activity_document_citation](next.activity_document_citation.md) (`changed_by_user_id`)                        | [app_user](next.app_user.md) (`id`)                       |
| [activity_document_citation](next.activity_document_citation.md) (`changed_for_user_id`)                       | [app_user](next.app_user.md) (`id`)                       |
| [activity_document_citation](next.activity_document_citation.md) (`changed_by_job`)                            | [job](next.job.md) (`slug`)                               |
| [ad](next.ad.md) (`created_by_user_id`)                                                                        | [app_user](next.app_user.md) (`id`)                       |
| [ad_approval](next.ad_approval.md) (`approved_by_user_id`, `by_account_partner`)                               | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [ad_control](next.ad_control.md) (`requested_by_user_id`)                                                      | [app_user](next.app_user.md) (`id`)                       |
| [ad_version](next.ad_version.md) (`created_by_user_id`)                                                        | [app_user](next.app_user.md) (`id`)                       |
| [app_user](next.app_user.md) (`id`, `kind`)                                                                    | [party](next.party.md) (`id`, `kind`)                     |
| [attention_interrupt_delivery](next.attention_interrupt_delivery.md) (`user_id`)                               | [app_user](next.app_user.md) (`id`)                       |
| [attention_release_assignment](next.attention_release_assignment.md) (`recipient_id`, `is_account_partner`)    | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [attention_sweep_delivery](next.attention_sweep_delivery.md) (`user_id`, `is_account_partner`)                 | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [brokerage_split_tier](next.brokerage_split_tier.md) (`changed_by_user_id`)                                    | [app_user](next.app_user.md) (`id`)                       |
| [brokerage_split_tier](next.brokerage_split_tier.md) (`changed_for_user_id`)                                   | [app_user](next.app_user.md) (`id`)                       |
| [brokerage_split_tier](next.brokerage_split_tier.md) (`user_id`)                                               | [app_user](next.app_user.md) (`id`)                       |
| [brokerage_split_tier](next.brokerage_split_tier.md) (`changed_by_job`)                                        | [job](next.job.md) (`slug`)                               |
| [building_ownership](next.building_ownership.md) (`changed_by_user_id`)                                        | [app_user](next.app_user.md) (`id`)                       |
| [building_ownership](next.building_ownership.md) (`changed_for_user_id`)                                       | [app_user](next.app_user.md) (`id`)                       |
| [building_ownership](next.building_ownership.md) (`changed_by_job`)                                            | [job](next.job.md) (`slug`)                               |
| [calendar_agenda](next.calendar_agenda.md) (`changed_by_user_id`)                                              | [app_user](next.app_user.md) (`id`)                       |
| [calendar_agenda](next.calendar_agenda.md) (`changed_for_user_id`)                                             | [app_user](next.app_user.md) (`id`)                       |
| [calendar_agenda](next.calendar_agenda.md) (`user_id`)                                                         | [app_user](next.app_user.md) (`id`)                       |
| [calendar_agenda](next.calendar_agenda.md) (`changed_by_job`)                                                  | [job](next.job.md) (`slug`)                               |
| [calendar_occurrence](next.calendar_occurrence.md) (`user_id`)                                                 | [app_user](next.app_user.md) (`id`)                       |
| [calendar_review_dismissal](next.calendar_review_dismissal.md) (`changed_by_user_id`)                          | [app_user](next.app_user.md) (`id`)                       |
| [calendar_review_dismissal](next.calendar_review_dismissal.md) (`changed_for_user_id`)                         | [app_user](next.app_user.md) (`id`)                       |
| [calendar_review_dismissal](next.calendar_review_dismissal.md) (`user_id`)                                     | [app_user](next.app_user.md) (`id`)                       |
| [calendar_review_dismissal](next.calendar_review_dismissal.md) (`changed_by_job`)                              | [job](next.job.md) (`slug`)                               |
| [call_capture_session](next.call_capture_session.md) (`owner_user_id`)                                         | [app_user](next.app_user.md) (`id`)                       |
| [candidate](next.candidate.md) (`changed_by_user_id`)                                                          | [app_user](next.app_user.md) (`id`)                       |
| [candidate](next.candidate.md) (`changed_for_user_id`)                                                         | [app_user](next.app_user.md) (`id`)                       |
| [candidate](next.candidate.md) (`changed_by_job`)                                                              | [job](next.job.md) (`slug`)                               |
| [change](next.change.md) (`changed_by_user_id`)                                                                | [app_user](next.app_user.md) (`id`)                       |
| [change](next.change.md) (`changed_for_user_id`)                                                               | [app_user](next.app_user.md) (`id`)                       |
| [change](next.change.md) (`changed_by_job`)                                                                    | [job](next.job.md) (`slug`)                               |
| [claim_type](next.claim_type.md) (`changed_by_user_id`)                                                        | [app_user](next.app_user.md) (`id`)                       |
| [claim_type](next.claim_type.md) (`changed_for_user_id`)                                                       | [app_user](next.app_user.md) (`id`)                       |
| [claim_type](next.claim_type.md) (`changed_by_job`)                                                            | [job](next.job.md) (`slug`)                               |
| [claude_proposal](next.claude_proposal.md) (`owner_user_id`, `owner_is_partner`)                               | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [client](next.client.md) (`changed_by_user_id`)                                                                | [app_user](next.app_user.md) (`id`)                       |
| [client](next.client.md) (`changed_for_user_id`)                                                               | [app_user](next.app_user.md) (`id`)                       |
| [client](next.client.md) (`owner_user_id`)                                                                     | [app_user](next.app_user.md) (`id`)                       |
| [client](next.client.md) (`changed_by_job`)                                                                    | [job](next.job.md) (`slug`)                               |
| [client_brand](next.client_brand.md) (`changed_by_user_id`)                                                    | [app_user](next.app_user.md) (`id`)                       |
| [client_brand](next.client_brand.md) (`changed_for_user_id`)                                                   | [app_user](next.app_user.md) (`id`)                       |
| [client_brand](next.client_brand.md) (`changed_by_job`)                                                        | [job](next.job.md) (`slug`)                               |
| [client_research](next.client_research.md) (`changed_by_user_id`)                                              | [app_user](next.app_user.md) (`id`)                       |
| [client_research](next.client_research.md) (`changed_for_user_id`)                                             | [app_user](next.app_user.md) (`id`)                       |
| [client_research](next.client_research.md) (`changed_by_job`)                                                  | [job](next.job.md) (`slug`)                               |
| [client_research_fact](next.client_research_fact.md) (`changed_by_user_id`)                                    | [app_user](next.app_user.md) (`id`)                       |
| [client_research_fact](next.client_research_fact.md) (`changed_for_user_id`)                                   | [app_user](next.app_user.md) (`id`)                       |
| [client_research_fact](next.client_research_fact.md) (`changed_by_job`)                                        | [job](next.job.md) (`slug`)                               |
| [client_type](next.client_type.md) (`changed_by_user_id`)                                                      | [app_user](next.app_user.md) (`id`)                       |
| [client_type](next.client_type.md) (`changed_for_user_id`)                                                     | [app_user](next.app_user.md) (`id`)                       |
| [client_type](next.client_type.md) (`changed_by_job`)                                                          | [job](next.job.md) (`slug`)                               |
| [client_vertical](next.client_vertical.md) (`changed_by_user_id`)                                              | [app_user](next.app_user.md) (`id`)                       |
| [client_vertical](next.client_vertical.md) (`changed_for_user_id`)                                             | [app_user](next.app_user.md) (`id`)                       |
| [client_vertical](next.client_vertical.md) (`changed_by_job`)                                                  | [job](next.job.md) (`slug`)                               |
| [commission](next.commission.md) (`changed_by_user_id`)                                                        | [app_user](next.app_user.md) (`id`)                       |
| [commission](next.commission.md) (`changed_for_user_id`)                                                       | [app_user](next.app_user.md) (`id`)                       |
| [commission](next.commission.md) (`changed_by_job`)                                                            | [job](next.job.md) (`slug`)                               |
| [commission_payment](next.commission_payment.md) (`changed_by_user_id`)                                        | [app_user](next.app_user.md) (`id`)                       |
| [commission_payment](next.commission_payment.md) (`changed_for_user_id`)                                       | [app_user](next.app_user.md) (`id`)                       |
| [commission_payment](next.commission_payment.md) (`changed_by_job`)                                            | [job](next.job.md) (`slug`)                               |
| [commission_share](next.commission_share.md) (`changed_by_user_id`)                                            | [app_user](next.app_user.md) (`id`)                       |
| [commission_share](next.commission_share.md) (`changed_for_user_id`)                                           | [app_user](next.app_user.md) (`id`)                       |
| [commission_share](next.commission_share.md) (`changed_by_job`)                                                | [job](next.job.md) (`slug`)                               |
| [commission_tier](next.commission_tier.md) (`changed_by_user_id`)                                              | [app_user](next.app_user.md) (`id`)                       |
| [commission_tier](next.commission_tier.md) (`changed_for_user_id`)                                             | [app_user](next.app_user.md) (`id`)                       |
| [commission_tier](next.commission_tier.md) (`partner_user_id`)                                                 | [app_user](next.app_user.md) (`id`)                       |
| [commission_tier](next.commission_tier.md) (`user_id`)                                                         | [app_user](next.app_user.md) (`id`)                       |
| [commission_tier](next.commission_tier.md) (`changed_by_job`)                                                  | [job](next.job.md) (`slug`)                               |
| [company_document_template](next.company_document_template.md) (`changed_by_user_id`)                          | [app_user](next.app_user.md) (`id`)                       |
| [company_document_template](next.company_document_template.md) (`changed_for_user_id`)                         | [app_user](next.app_user.md) (`id`)                       |
| [company_document_template](next.company_document_template.md) (`changed_by_job`)                              | [job](next.job.md) (`slug`)                               |
| [contract_date_warning](next.contract_date_warning.md) (`owner_id`)                                            | [app_user](next.app_user.md) (`id`)                       |
| [contract_date_warning_preference](next.contract_date_warning_preference.md) (`user_id`)                       | [app_user](next.app_user.md) (`id`)                       |
| [contract_date_warning_preference](next.contract_date_warning_preference.md) (`user_id`, `is_account_partner`) | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [corporate_vendor](next.corporate_vendor.md) (`changed_by_user_id`)                                            | [app_user](next.app_user.md) (`id`)                       |
| [corporate_vendor](next.corporate_vendor.md) (`changed_for_user_id`)                                           | [app_user](next.app_user.md) (`id`)                       |
| [corporate_vendor](next.corporate_vendor.md) (`changed_by_job`)                                                | [job](next.job.md) (`slug`)                               |
| [corporate_vendor_category](next.corporate_vendor_category.md) (`changed_by_user_id`)                          | [app_user](next.app_user.md) (`id`)                       |
| [corporate_vendor_category](next.corporate_vendor_category.md) (`changed_for_user_id`)                         | [app_user](next.app_user.md) (`id`)                       |
| [corporate_vendor_category](next.corporate_vendor_category.md) (`changed_by_job`)                              | [job](next.job.md) (`slug`)                               |
| [critical_date](next.critical_date.md) (`changed_by_user_id`)                                                  | [app_user](next.app_user.md) (`id`)                       |
| [critical_date](next.critical_date.md) (`changed_for_user_id`)                                                 | [app_user](next.app_user.md) (`id`)                       |
| [critical_date](next.critical_date.md) (`confirmed_by_user_id`)                                                | [app_user](next.app_user.md) (`id`)                       |
| [critical_date](next.critical_date.md) (`resolved_by_user_id`)                                                 | [app_user](next.app_user.md) (`id`)                       |
| [critical_date](next.critical_date.md) (`changed_by_job`)                                                      | [job](next.job.md) (`slug`)                               |
| [deal](next.deal.md) (`changed_by_user_id`)                                                                    | [app_user](next.app_user.md) (`id`)                       |
| [deal](next.deal.md) (`changed_for_user_id`)                                                                   | [app_user](next.app_user.md) (`id`)                       |
| [deal](next.deal.md) (`owner_user_id`)                                                                         | [app_user](next.app_user.md) (`id`)                       |
| [deal](next.deal.md) (`parked_by_user_id`)                                                                     | [app_user](next.app_user.md) (`id`)                       |
| [deal](next.deal.md) (`changed_by_job`)                                                                        | [job](next.job.md) (`slug`)                               |
| [deal_attention_alert](next.deal_attention_alert.md) (`owner_user_id`)                                         | [app_user](next.app_user.md) (`id`)                       |
| [deal_client_website](next.deal_client_website.md) (`changed_by_user_id`)                                      | [app_user](next.app_user.md) (`id`)                       |
| [deal_client_website](next.deal_client_website.md) (`changed_for_user_id`)                                     | [app_user](next.app_user.md) (`id`)                       |
| [deal_client_website](next.deal_client_website.md) (`changed_by_job`)                                          | [job](next.job.md) (`slug`)                               |
| [deal_client_website_grant](next.deal_client_website_grant.md) (`user_id`)                                     | [app_user](next.app_user.md) (`id`)                       |
| [deal_document_comment](next.deal_document_comment.md) (`author_user_id`)                                      | [app_user](next.app_user.md) (`id`)                       |
| [deal_document_comment](next.deal_document_comment.md) (`changed_by_user_id`)                                  | [app_user](next.app_user.md) (`id`)                       |
| [deal_document_comment](next.deal_document_comment.md) (`changed_for_user_id`)                                 | [app_user](next.app_user.md) (`id`)                       |
| [deal_document_comment](next.deal_document_comment.md) (`changed_by_job`)                                      | [job](next.job.md) (`slug`)                               |
| [deal_field_restore](next.deal_field_restore.md) (`actor_user_id`)                                             | [app_user](next.app_user.md) (`id`)                       |
| [deal_kind](next.deal_kind.md) (`changed_by_user_id`)                                                          | [app_user](next.app_user.md) (`id`)                       |
| [deal_kind](next.deal_kind.md) (`changed_for_user_id`)                                                         | [app_user](next.app_user.md) (`id`)                       |
| [deal_kind](next.deal_kind.md) (`changed_by_job`)                                                              | [job](next.job.md) (`slug`)                               |
| [deal_mail_change](next.deal_mail_change.md) (`decided_by`)                                                    | [app_user](next.app_user.md) (`id`)                       |
| [deal_party](next.deal_party.md) (`changed_by_user_id`)                                                        | [app_user](next.app_user.md) (`id`)                       |
| [deal_party](next.deal_party.md) (`changed_for_user_id`)                                                       | [app_user](next.app_user.md) (`id`)                       |
| [deal_party](next.deal_party.md) (`changed_by_job`)                                                            | [job](next.job.md) (`slug`)                               |
| [deal_phase_change](next.deal_phase_change.md) (`changed_by_user_id`)                                          | [app_user](next.app_user.md) (`id`)                       |
| [deal_phase_change](next.deal_phase_change.md) (`changed_for_user_id`)                                         | [app_user](next.app_user.md) (`id`)                       |
| [deal_phase_change](next.deal_phase_change.md) (`changed_by_job`)                                              | [job](next.job.md) (`slug`)                               |
| [deal_plan_date](next.deal_plan_date.md) (`changed_by_user_id`)                                                | [app_user](next.app_user.md) (`id`)                       |
| [deal_plan_date](next.deal_plan_date.md) (`changed_for_user_id`)                                               | [app_user](next.app_user.md) (`id`)                       |
| [deal_plan_date](next.deal_plan_date.md) (`changed_by_job`)                                                    | [job](next.job.md) (`slug`)                               |
| [deal_presentation_crop](next.deal_presentation_crop.md) (`created_by`)                                        | [app_user](next.app_user.md) (`id`)                       |
| [deal_presentation_revision](next.deal_presentation_revision.md) (`saved_by`)                                  | [app_user](next.app_user.md) (`id`)                       |
| [deal_property](next.deal_property.md) (`changed_by_user_id`)                                                  | [app_user](next.app_user.md) (`id`)                       |
| [deal_property](next.deal_property.md) (`changed_for_user_id`)                                                 | [app_user](next.app_user.md) (`id`)                       |
| [deal_property](next.deal_property.md) (`changed_by_job`)                                                      | [job](next.job.md) (`slug`)                               |
| [deal_reason](next.deal_reason.md) (`changed_by_user_id`)                                                      | [app_user](next.app_user.md) (`id`)                       |
| [deal_reason](next.deal_reason.md) (`changed_for_user_id`)                                                     | [app_user](next.app_user.md) (`id`)                       |
| [deal_reason](next.deal_reason.md) (`changed_by_job`)                                                          | [job](next.job.md) (`slug`)                               |
| [deal_todo_progress](next.deal_todo_progress.md) (`changed_by_user_id`)                                        | [app_user](next.app_user.md) (`id`)                       |
| [deal_todo_progress](next.deal_todo_progress.md) (`changed_for_user_id`)                                       | [app_user](next.app_user.md) (`id`)                       |
| [deal_todo_progress](next.deal_todo_progress.md) (`changed_by_job`)                                            | [job](next.job.md) (`slug`)                               |
| [deal_town_history](next.deal_town_history.md) (`changed_by_user_id`)                                          | [app_user](next.app_user.md) (`id`)                       |
| [deal_town_history](next.deal_town_history.md) (`changed_for_user_id`)                                         | [app_user](next.app_user.md) (`id`)                       |
| [deal_town_history](next.deal_town_history.md) (`confirmed_by_user_id`, `confirmer_is_partner`)                | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [deal_town_history](next.deal_town_history.md) (`changed_by_job`)                                              | [job](next.job.md) (`slug`)                               |
| [deal_town_history_agent](next.deal_town_history_agent.md) (`changed_by_user_id`)                              | [app_user](next.app_user.md) (`id`)                       |
| [deal_town_history_agent](next.deal_town_history_agent.md) (`changed_for_user_id`)                             | [app_user](next.app_user.md) (`id`)                       |
| [deal_town_history_agent](next.deal_town_history_agent.md) (`changed_by_job`)                                  | [job](next.job.md) (`slug`)                               |
| [deal_watch_cursor](next.deal_watch_cursor.md) (`user_id`)                                                     | [app_user](next.app_user.md) (`id`)                       |
| [deal_watch_delivery](next.deal_watch_delivery.md) (`user_id`)                                                 | [app_user](next.app_user.md) (`id`)                       |
| [deal_watch_subscription](next.deal_watch_subscription.md) (`user_id`)                                         | [app_user](next.app_user.md) (`id`)                       |
| [design_template](next.design_template.md) (`changed_by_user_id`)                                              | [app_user](next.app_user.md) (`id`)                       |
| [design_template](next.design_template.md) (`changed_for_user_id`)                                             | [app_user](next.app_user.md) (`id`)                       |
| [design_template](next.design_template.md) (`changed_by_job`)                                                  | [job](next.job.md) (`slug`)                               |
| [do_not_contact](next.do_not_contact.md) (`changed_by_user_id`)                                                | [app_user](next.app_user.md) (`id`)                       |
| [do_not_contact](next.do_not_contact.md) (`changed_for_user_id`)                                               | [app_user](next.app_user.md) (`id`)                       |
| [do_not_contact](next.do_not_contact.md) (`changed_by_job`)                                                    | [job](next.job.md) (`slug`)                               |
| [doc_action_preference](next.doc_action_preference.md) (`owner_user_id`, `is_account_partner`)                 | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [doc_brief](next.doc_brief.md) (`owner_user_id`)                                                               | [app_user](next.app_user.md) (`id`)                       |
| [doc_chat_share](next.doc_chat_share.md) (`recipient_user_id`, `is_account_partner`)                           | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [doc_conversation](next.doc_conversation.md) (`owner_user_id`, `is_account_partner`)                           | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [doc_deal_decision](next.doc_deal_decision.md) (`owner_user_id`)                                               | [app_user](next.app_user.md) (`id`)                       |
| [doc_draft_rewrite](next.doc_draft_rewrite.md) (`owner_user_id`, `is_account_partner`)                         | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [doc_event](next.doc_event.md) (`owner_user_id`)                                                               | [app_user](next.app_user.md) (`id`)                       |
| [doc_exclusion_rule](next.doc_exclusion_rule.md) (`owner_user_id`)                                             | [app_user](next.app_user.md) (`id`)                       |
| [doc_handled_deal_fact](next.doc_handled_deal_fact.md) (`owner_user_id`, `is_account_partner`)                 | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [doc_handled_deal_fact](next.doc_handled_deal_fact.md) (`undone_by_user_id`)                                   | [app_user](next.app_user.md) (`id`)                       |
| [doc_handled_playbook_step](next.doc_handled_playbook_step.md) (`owner_user_id`, `is_account_partner`)         | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [doc_handled_playbook_step](next.doc_handled_playbook_step.md) (`undone_by_user_id`)                           | [app_user](next.app_user.md) (`id`)                       |
| [doc_judgment_job](next.doc_judgment_job.md) (`owner_user_id`, `is_account_partner`)                           | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [doc_link](next.doc_link.md) (`owner_user_id`, `is_account_partner`)                                           | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [doc_memory_note](next.doc_memory_note.md) (`owner_user_id`)                                                   | [app_user](next.app_user.md) (`id`)                       |
| [doc_model_choice](next.doc_model_choice.md) (`owner_user_id`, `is_account_partner`)                           | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [doc_nudge_draft](next.doc_nudge_draft.md) (`owner_user_id`)                                                   | [app_user](next.app_user.md) (`id`)                       |
| [doc_preference](next.doc_preference.md) (`changed_by_user_id`, `is_account_partner`)                          | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [doc_preference](next.doc_preference.md) (`owner_user_id`, `is_account_partner`)                               | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [doc_preference_learning](next.doc_preference_learning.md) (`user_id`)                                         | [app_user](next.app_user.md) (`id`)                       |
| [doc_preference_signal](next.doc_preference_signal.md) (`user_id`)                                             | [app_user](next.app_user.md) (`id`)                       |
| [doc_standing_job](next.doc_standing_job.md) (`owner_user_id`, `is_account_partner`)                           | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [doc_voice_curator](next.doc_voice_curator.md) (`user_id`, `partner`)                                          | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [doc_watch](next.doc_watch.md) (`owner_user_id`, `is_account_partner`)                                         | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [doc_work](next.doc_work.md) (`decided_by_user_id`)                                                            | [app_user](next.app_user.md) (`id`)                       |
| [doc_work](next.doc_work.md) (`owner_user_id`)                                                                 | [app_user](next.app_user.md) (`id`)                       |
| [document](next.document.md) (`changed_by_user_id`)                                                            | [app_user](next.app_user.md) (`id`)                       |
| [document](next.document.md) (`changed_for_user_id`)                                                           | [app_user](next.app_user.md) (`id`)                       |
| [document](next.document.md) (`changed_by_job`)                                                                | [job](next.job.md) (`slug`)                               |
| [document_extraction](next.document_extraction.md) (`changed_by_user_id`)                                      | [app_user](next.app_user.md) (`id`)                       |
| [document_extraction](next.document_extraction.md) (`changed_for_user_id`)                                     | [app_user](next.app_user.md) (`id`)                       |
| [document_extraction](next.document_extraction.md) (`changed_by_job`)                                          | [job](next.job.md) (`slug`)                               |
| [document_kind](next.document_kind.md) (`changed_by_user_id`)                                                  | [app_user](next.app_user.md) (`id`)                       |
| [document_kind](next.document_kind.md) (`changed_for_user_id`)                                                 | [app_user](next.app_user.md) (`id`)                       |
| [document_kind](next.document_kind.md) (`changed_by_job`)                                                      | [job](next.job.md) (`slug`)                               |
| [email](next.email.md) (`changed_by_user_id`)                                                                  | [app_user](next.app_user.md) (`id`)                       |
| [email](next.email.md) (`changed_for_user_id`)                                                                 | [app_user](next.app_user.md) (`id`)                       |
| [email](next.email.md) (`changed_by_job`)                                                                      | [job](next.job.md) (`slug`)                               |
| [email_document](next.email_document.md) (`changed_by_user_id`)                                                | [app_user](next.app_user.md) (`id`)                       |
| [email_document](next.email_document.md) (`changed_for_user_id`)                                               | [app_user](next.app_user.md) (`id`)                       |
| [email_document](next.email_document.md) (`changed_by_job`)                                                    | [job](next.job.md) (`slug`)                               |
| [email_mailbox](next.email_mailbox.md) (`changed_by_user_id`)                                                  | [app_user](next.app_user.md) (`id`)                       |
| [email_mailbox](next.email_mailbox.md) (`changed_for_user_id`)                                                 | [app_user](next.app_user.md) (`id`)                       |
| [email_mailbox](next.email_mailbox.md) (`user_id`)                                                             | [app_user](next.app_user.md) (`id`)                       |
| [email_mailbox](next.email_mailbox.md) (`changed_by_job`)                                                      | [job](next.job.md) (`slug`)                               |
| [email_recipient](next.email_recipient.md) (`changed_by_user_id`)                                              | [app_user](next.app_user.md) (`id`)                       |
| [email_recipient](next.email_recipient.md) (`changed_for_user_id`)                                             | [app_user](next.app_user.md) (`id`)                       |
| [email_recipient](next.email_recipient.md) (`changed_by_job`)                                                  | [job](next.job.md) (`slug`)                               |
| [first_time_sender_email](next.first_time_sender_email.md) (`mailbox_user_id`, `is_account_partner`)           | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [home_mark](next.home_mark.md) (`changed_by_user_id`)                                                          | [app_user](next.app_user.md) (`id`)                       |
| [home_mark](next.home_mark.md) (`changed_for_user_id`)                                                         | [app_user](next.app_user.md) (`id`)                       |
| [home_mark](next.home_mark.md) (`user_id`)                                                                     | [app_user](next.app_user.md) (`id`)                       |
| [home_mark](next.home_mark.md) (`changed_by_job`)                                                              | [job](next.job.md) (`slug`)                               |
| [home_update](next.home_update.md) (`changed_by_user_id`)                                                      | [app_user](next.app_user.md) (`id`)                       |
| [home_update](next.home_update.md) (`changed_for_user_id`)                                                     | [app_user](next.app_user.md) (`id`)                       |
| [home_update](next.home_update.md) (`user_id`)                                                                 | [app_user](next.app_user.md) (`id`)                       |
| [home_update](next.home_update.md) (`changed_by_job`)                                                          | [job](next.job.md) (`slug`)                               |
| [home_vendor_focus](next.home_vendor_focus.md) (`user_id`)                                                     | [app_user](next.app_user.md) (`id`)                       |
| [how_found](next.how_found.md) (`changed_by_user_id`)                                                          | [app_user](next.app_user.md) (`id`)                       |
| [how_found](next.how_found.md) (`changed_for_user_id`)                                                         | [app_user](next.app_user.md) (`id`)                       |
| [how_found](next.how_found.md) (`changed_by_job`)                                                              | [job](next.job.md) (`slug`)                               |
| [idea](next.idea.md) (`changed_by_user_id`)                                                                    | [app_user](next.app_user.md) (`id`)                       |
| [idea](next.idea.md) (`changed_for_user_id`)                                                                   | [app_user](next.app_user.md) (`id`)                       |
| [idea](next.idea.md) (`changed_by_job`)                                                                        | [job](next.job.md) (`slug`)                               |
| [imported_change](next.imported_change.md) (`changed_by_user_id`)                                              | [app_user](next.app_user.md) (`id`)                       |
| [imported_change](next.imported_change.md) (`changed_for_user_id`)                                             | [app_user](next.app_user.md) (`id`)                       |
| [imported_change](next.imported_change.md) (`changed_by_job`)                                                  | [job](next.job.md) (`slug`)                               |
| [imported_deal_board](next.imported_deal_board.md) (`changed_by_user_id`)                                      | [app_user](next.app_user.md) (`id`)                       |
| [imported_deal_board](next.imported_deal_board.md) (`changed_for_user_id`)                                     | [app_user](next.app_user.md) (`id`)                       |
| [imported_deal_board](next.imported_deal_board.md) (`changed_by_job`)                                          | [job](next.job.md) (`slug`)                               |
| [imported_deal_history](next.imported_deal_history.md) (`changed_by_user_id`)                                  | [app_user](next.app_user.md) (`id`)                       |
| [imported_deal_history](next.imported_deal_history.md) (`changed_by_job`)                                      | [job](next.job.md) (`slug`)                               |
| [imported_deal_invoiced](next.imported_deal_invoiced.md) (`changed_by_user_id`)                                | [app_user](next.app_user.md) (`id`)                       |
| [imported_deal_invoiced](next.imported_deal_invoiced.md) (`changed_for_user_id`)                               | [app_user](next.app_user.md) (`id`)                       |
| [imported_deal_invoiced](next.imported_deal_invoiced.md) (`changed_by_job`)                                    | [job](next.job.md) (`slug`)                               |
| [imported_deal_owner](next.imported_deal_owner.md) (`changed_by_user_id`)                                      | [app_user](next.app_user.md) (`id`)                       |
| [imported_deal_owner](next.imported_deal_owner.md) (`changed_for_user_id`)                                     | [app_user](next.app_user.md) (`id`)                       |
| [imported_deal_owner](next.imported_deal_owner.md) (`user_id`)                                                 | [app_user](next.app_user.md) (`id`)                       |
| [imported_deal_owner](next.imported_deal_owner.md) (`changed_by_job`)                                          | [job](next.job.md) (`slug`)                               |
| [imported_deal_party](next.imported_deal_party.md) (`changed_by_user_id`)                                      | [app_user](next.app_user.md) (`id`)                       |
| [imported_deal_party](next.imported_deal_party.md) (`changed_for_user_id`)                                     | [app_user](next.app_user.md) (`id`)                       |
| [imported_deal_party](next.imported_deal_party.md) (`changed_by_job`)                                          | [job](next.job.md) (`slug`)                               |
| [introduction](next.introduction.md) (`changed_by_user_id`)                                                    | [app_user](next.app_user.md) (`id`)                       |
| [introduction](next.introduction.md) (`changed_for_user_id`)                                                   | [app_user](next.app_user.md) (`id`)                       |
| [introduction](next.introduction.md) (`introduced_by_user_id`)                                                 | [app_user](next.app_user.md) (`id`)                       |
| [introduction](next.introduction.md) (`changed_by_job`)                                                        | [job](next.job.md) (`slug`)                               |
| [invoice_email](next.invoice_email.md) (`changed_by_user_id`)                                                  | [app_user](next.app_user.md) (`id`)                       |
| [invoice_email](next.invoice_email.md) (`changed_for_user_id`)                                                 | [app_user](next.app_user.md) (`id`)                       |
| [invoice_email](next.invoice_email.md) (`changed_by_job`)                                                      | [job](next.job.md) (`slug`)                               |
| [invoice_mailbox](next.invoice_mailbox.md) (`changed_by_user_id`)                                              | [app_user](next.app_user.md) (`id`)                       |
| [invoice_mailbox](next.invoice_mailbox.md) (`changed_for_user_id`)                                             | [app_user](next.app_user.md) (`id`)                       |
| [invoice_mailbox](next.invoice_mailbox.md) (`changed_by_job`)                                                  | [job](next.job.md) (`slug`)                               |
| [job_health](next.job_health.md) (`owner_user_id`)                                                             | [app_user](next.app_user.md) (`id`)                       |
| [job_run](next.job_run.md) (`owner_user_id`)                                                                   | [app_user](next.app_user.md) (`id`)                       |
| [knowledge_concept](next.knowledge_concept.md) (`changed_by_user_id`)                                          | [app_user](next.app_user.md) (`id`)                       |
| [knowledge_concept](next.knowledge_concept.md) (`changed_for_user_id`)                                         | [app_user](next.app_user.md) (`id`)                       |
| [knowledge_concept](next.knowledge_concept.md) (`changed_by_job`)                                              | [job](next.job.md) (`slug`)                               |
| [knowledge_concept_link](next.knowledge_concept_link.md) (`changed_by_user_id`)                                | [app_user](next.app_user.md) (`id`)                       |
| [knowledge_concept_link](next.knowledge_concept_link.md) (`changed_for_user_id`)                               | [app_user](next.app_user.md) (`id`)                       |
| [knowledge_concept_link](next.knowledge_concept_link.md) (`changed_by_job`)                                    | [job](next.job.md) (`slug`)                               |
| [knowledge_concept_synonym](next.knowledge_concept_synonym.md) (`changed_by_user_id`)                          | [app_user](next.app_user.md) (`id`)                       |
| [knowledge_concept_synonym](next.knowledge_concept_synonym.md) (`changed_for_user_id`)                         | [app_user](next.app_user.md) (`id`)                       |
| [knowledge_concept_synonym](next.knowledge_concept_synonym.md) (`changed_by_job`)                              | [job](next.job.md) (`slug`)                               |
| [knowledge_item](next.knowledge_item.md) (`changed_by_user_id`)                                                | [app_user](next.app_user.md) (`id`)                       |
| [knowledge_item](next.knowledge_item.md) (`changed_for_user_id`)                                               | [app_user](next.app_user.md) (`id`)                       |
| [knowledge_item](next.knowledge_item.md) (`private_to_user_id`, `owner_is_partner`)                            | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [knowledge_item](next.knowledge_item.md) (`changed_by_job`)                                                    | [job](next.job.md) (`slug`)                               |
| [knowledge_revision](next.knowledge_revision.md) (`approved_by_user_id`, `approver_is_partner`)                | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [knowledge_revision](next.knowledge_revision.md) (`changed_by_user_id`)                                        | [app_user](next.app_user.md) (`id`)                       |
| [knowledge_revision](next.knowledge_revision.md) (`changed_for_user_id`)                                       | [app_user](next.app_user.md) (`id`)                       |
| [knowledge_revision](next.knowledge_revision.md) (`changed_by_job`)                                            | [job](next.job.md) (`slug`)                               |
| [knowledge_revision_topic](next.knowledge_revision_topic.md) (`changed_by_user_id`)                            | [app_user](next.app_user.md) (`id`)                       |
| [knowledge_revision_topic](next.knowledge_revision_topic.md) (`changed_for_user_id`)                           | [app_user](next.app_user.md) (`id`)                       |
| [knowledge_revision_topic](next.knowledge_revision_topic.md) (`changed_by_job`)                                | [job](next.job.md) (`slug`)                               |
| [knowledge_scope](next.knowledge_scope.md) (`changed_by_user_id`)                                              | [app_user](next.app_user.md) (`id`)                       |
| [knowledge_scope](next.knowledge_scope.md) (`changed_for_user_id`)                                             | [app_user](next.app_user.md) (`id`)                       |
| [knowledge_scope](next.knowledge_scope.md) (`changed_by_job`)                                                  | [job](next.job.md) (`slug`)                               |
| [knowledge_source](next.knowledge_source.md) (`changed_by_user_id`)                                            | [app_user](next.app_user.md) (`id`)                       |
| [knowledge_source](next.knowledge_source.md) (`changed_for_user_id`)                                           | [app_user](next.app_user.md) (`id`)                       |
| [knowledge_source](next.knowledge_source.md) (`changed_by_job`)                                                | [job](next.job.md) (`slug`)                               |
| [knowledge_supersession](next.knowledge_supersession.md) (`changed_by_user_id`)                                | [app_user](next.app_user.md) (`id`)                       |
| [knowledge_supersession](next.knowledge_supersession.md) (`changed_for_user_id`)                               | [app_user](next.app_user.md) (`id`)                       |
| [knowledge_supersession](next.knowledge_supersession.md) (`changed_by_job`)                                    | [job](next.job.md) (`slug`)                               |
| [knowledge_topic](next.knowledge_topic.md) (`changed_by_user_id`)                                              | [app_user](next.app_user.md) (`id`)                       |
| [knowledge_topic](next.knowledge_topic.md) (`changed_for_user_id`)                                             | [app_user](next.app_user.md) (`id`)                       |
| [knowledge_topic](next.knowledge_topic.md) (`changed_by_job`)                                                  | [job](next.job.md) (`slug`)                               |
| [lead_contact_draft](next.lead_contact_draft.md) (`changed_by_user_id`)                                        | [app_user](next.app_user.md) (`id`)                       |
| [lead_contact_draft](next.lead_contact_draft.md) (`changed_for_user_id`)                                       | [app_user](next.app_user.md) (`id`)                       |
| [lead_contact_draft](next.lead_contact_draft.md) (`owner_user_id`)                                             | [app_user](next.app_user.md) (`id`)                       |
| [lead_contact_draft](next.lead_contact_draft.md) (`changed_by_job`)                                            | [job](next.job.md) (`slug`)                               |
| [lead_email_attention](next.lead_email_attention.md) (`acknowledged_by_user_id`, `acknowledger_is_partner`)    | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [lead_email_evidence](next.lead_email_evidence.md) (`mailbox_user_id`)                                         | [app_user](next.app_user.md) (`id`)                       |
| [lead_lane](next.lead_lane.md) (`changed_by_user_id`)                                                          | [app_user](next.app_user.md) (`id`)                       |
| [lead_lane](next.lead_lane.md) (`changed_for_user_id`)                                                         | [app_user](next.app_user.md) (`id`)                       |
| [lead_lane](next.lead_lane.md) (`changed_by_job`)                                                              | [job](next.job.md) (`slug`)                               |
| [lead_opportunity_review](next.lead_opportunity_review.md) (`reviewer_id`, `reviewer_is_partner`)              | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [lead_outreach_control](next.lead_outreach_control.md) (`changed_by_user_id`)                                  | [app_user](next.app_user.md) (`id`)                       |
| [lead_outreach_control](next.lead_outreach_control.md) (`changed_for_user_id`)                                 | [app_user](next.app_user.md) (`id`)                       |
| [lead_outreach_control](next.lead_outreach_control.md) (`owner_user_id`)                                       | [app_user](next.app_user.md) (`id`)                       |
| [lead_outreach_control](next.lead_outreach_control.md) (`changed_by_job`)                                      | [job](next.job.md) (`slug`)                               |
| [lead_outreach_draft_edit](next.lead_outreach_draft_edit.md) (`changed_by_user_id`)                            | [app_user](next.app_user.md) (`id`)                       |
| [lead_outreach_draft_edit](next.lead_outreach_draft_edit.md) (`changed_for_user_id`)                           | [app_user](next.app_user.md) (`id`)                       |
| [lead_outreach_draft_edit](next.lead_outreach_draft_edit.md) (`changed_by_job`)                                | [job](next.job.md) (`slug`)                               |
| [lead_outreach_send](next.lead_outreach_send.md) (`changed_by_user_id`)                                        | [app_user](next.app_user.md) (`id`)                       |
| [lead_outreach_send](next.lead_outreach_send.md) (`changed_for_user_id`)                                       | [app_user](next.app_user.md) (`id`)                       |
| [lead_outreach_send](next.lead_outreach_send.md) (`owner_user_id`)                                             | [app_user](next.app_user.md) (`id`)                       |
| [lead_outreach_send](next.lead_outreach_send.md) (`changed_by_job`)                                            | [job](next.job.md) (`slug`)                               |
| [lead_sequence](next.lead_sequence.md) (`changed_by_user_id`)                                                  | [app_user](next.app_user.md) (`id`)                       |
| [lead_sequence](next.lead_sequence.md) (`changed_for_user_id`)                                                 | [app_user](next.app_user.md) (`id`)                       |
| [lead_sequence](next.lead_sequence.md) (`changed_by_job`)                                                      | [job](next.job.md) (`slug`)                               |
| [lead_sequence_enrollment](next.lead_sequence_enrollment.md) (`approved_by_user_id`)                           | [app_user](next.app_user.md) (`id`)                       |
| [lead_sequence_enrollment](next.lead_sequence_enrollment.md) (`changed_by_user_id`)                            | [app_user](next.app_user.md) (`id`)                       |
| [lead_sequence_enrollment](next.lead_sequence_enrollment.md) (`changed_for_user_id`)                           | [app_user](next.app_user.md) (`id`)                       |
| [lead_sequence_enrollment](next.lead_sequence_enrollment.md) (`owner_user_id`)                                 | [app_user](next.app_user.md) (`id`)                       |
| [lead_sequence_enrollment](next.lead_sequence_enrollment.md) (`changed_by_job`)                                | [job](next.job.md) (`slug`)                               |
| [lead_sequence_step](next.lead_sequence_step.md) (`changed_by_user_id`)                                        | [app_user](next.app_user.md) (`id`)                       |
| [lead_sequence_step](next.lead_sequence_step.md) (`changed_for_user_id`)                                       | [app_user](next.app_user.md) (`id`)                       |
| [lead_sequence_step](next.lead_sequence_step.md) (`changed_by_job`)                                            | [job](next.job.md) (`slug`)                               |
| [lead_stage_move](next.lead_stage_move.md) (`changed_by_user_id`)                                              | [app_user](next.app_user.md) (`id`)                       |
| [lead_stage_move](next.lead_stage_move.md) (`changed_for_user_id`)                                             | [app_user](next.app_user.md) (`id`)                       |
| [lead_stage_move](next.lead_stage_move.md) (`changed_by_job`)                                                  | [job](next.job.md) (`slug`)                               |
| [lead_walkin_log](next.lead_walkin_log.md) (`changed_by_user_id`)                                              | [app_user](next.app_user.md) (`id`)                       |
| [lead_walkin_log](next.lead_walkin_log.md) (`changed_for_user_id`)                                             | [app_user](next.app_user.md) (`id`)                       |
| [lead_walkin_log](next.lead_walkin_log.md) (`owner_user_id`)                                                   | [app_user](next.app_user.md) (`id`)                       |
| [lead_walkin_log](next.lead_walkin_log.md) (`changed_by_job`)                                                  | [job](next.job.md) (`slug`)                               |
| [lease](next.lease.md) (`changed_by_user_id`)                                                                  | [app_user](next.app_user.md) (`id`)                       |
| [lease](next.lease.md) (`changed_for_user_id`)                                                                 | [app_user](next.app_user.md) (`id`)                       |
| [lease](next.lease.md) (`changed_by_job`)                                                                      | [job](next.job.md) (`slug`)                               |
| [lease_option](next.lease_option.md) (`changed_by_user_id`)                                                    | [app_user](next.app_user.md) (`id`)                       |
| [lease_option](next.lease_option.md) (`changed_for_user_id`)                                                   | [app_user](next.app_user.md) (`id`)                       |
| [lease_option](next.lease_option.md) (`changed_by_job`)                                                        | [job](next.job.md) (`slug`)                               |
| [lease_suite](next.lease_suite.md) (`changed_by_user_id`)                                                      | [app_user](next.app_user.md) (`id`)                       |
| [lease_suite](next.lease_suite.md) (`changed_for_user_id`)                                                     | [app_user](next.app_user.md) (`id`)                       |
| [lease_suite](next.lease_suite.md) (`changed_by_job`)                                                          | [job](next.job.md) (`slug`)                               |
| [lease_version](next.lease_version.md) (`changed_by_user_id`)                                                  | [app_user](next.app_user.md) (`id`)                       |
| [lease_version](next.lease_version.md) (`changed_for_user_id`)                                                 | [app_user](next.app_user.md) (`id`)                       |
| [lease_version](next.lease_version.md) (`changed_by_job`)                                                      | [job](next.job.md) (`slug`)                               |
| [market](next.market.md) (`changed_by_user_id`)                                                                | [app_user](next.app_user.md) (`id`)                       |
| [market](next.market.md) (`changed_for_user_id`)                                                               | [app_user](next.app_user.md) (`id`)                       |
| [market](next.market.md) (`changed_by_job`)                                                                    | [job](next.job.md) (`slug`)                               |
| [market_city](next.market_city.md) (`changed_by_user_id`)                                                      | [app_user](next.app_user.md) (`id`)                       |
| [market_city](next.market_city.md) (`changed_for_user_id`)                                                     | [app_user](next.app_user.md) (`id`)                       |
| [market_city](next.market_city.md) (`changed_by_job`)                                                          | [job](next.job.md) (`slug`)                               |
| [market_county](next.market_county.md) (`changed_by_user_id`)                                                  | [app_user](next.app_user.md) (`id`)                       |
| [market_county](next.market_county.md) (`changed_for_user_id`)                                                 | [app_user](next.app_user.md) (`id`)                       |
| [market_county](next.market_county.md) (`changed_by_job`)                                                      | [job](next.job.md) (`slug`)                               |
| [marketing_inquiry_response](next.marketing_inquiry_response.md) (`responder_id`)                              | [app_user](next.app_user.md) (`id`)                       |
| [marketing_inquiry_seen](next.marketing_inquiry_seen.md) (`seen_by_user_id`)                                   | [app_user](next.app_user.md) (`id`)                       |
| [measurement](next.measurement.md) (`changed_by_user_id`)                                                      | [app_user](next.app_user.md) (`id`)                       |
| [measurement](next.measurement.md) (`changed_for_user_id`)                                                     | [app_user](next.app_user.md) (`id`)                       |
| [measurement](next.measurement.md) (`changed_by_job`)                                                          | [job](next.job.md) (`slug`)                               |
| [merged_party](next.merged_party.md) (`changed_by_user_id`)                                                    | [app_user](next.app_user.md) (`id`)                       |
| [merged_party](next.merged_party.md) (`changed_for_user_id`)                                                   | [app_user](next.app_user.md) (`id`)                       |
| [merged_party](next.merged_party.md) (`changed_by_job`)                                                        | [job](next.job.md) (`slug`)                               |
| [morning_digest_delivery](next.morning_digest_delivery.md) (`user_id`)                                         | [app_user](next.app_user.md) (`id`)                       |
| [morning_digest_delivery](next.morning_digest_delivery.md) (`user_id`, `is_account_partner`)                   | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [morning_digest_preference](next.morning_digest_preference.md) (`user_id`)                                     | [app_user](next.app_user.md) (`id`)                       |
| [morning_digest_preference](next.morning_digest_preference.md) (`user_id`, `is_account_partner`)               | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [national_account](next.national_account.md) (`changed_by_user_id`)                                            | [app_user](next.app_user.md) (`id`)                       |
| [national_account](next.national_account.md) (`changed_for_user_id`)                                           | [app_user](next.app_user.md) (`id`)                       |
| [national_account](next.national_account.md) (`changed_by_job`)                                                | [job](next.job.md) (`slug`)                               |
| [national_account_owner](next.national_account_owner.md) (`changed_by_user_id`)                                | [app_user](next.app_user.md) (`id`)                       |
| [national_account_owner](next.national_account_owner.md) (`changed_for_user_id`)                               | [app_user](next.app_user.md) (`id`)                       |
| [national_account_owner](next.national_account_owner.md) (`owner_id`, `owner_is_partner`)                      | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [national_account_owner](next.national_account_owner.md) (`changed_by_job`)                                    | [job](next.job.md) (`slug`)                               |
| [next_step](next.next_step.md) (`changed_by_user_id`)                                                          | [app_user](next.app_user.md) (`id`)                       |
| [next_step](next.next_step.md) (`changed_for_user_id`)                                                         | [app_user](next.app_user.md) (`id`)                       |
| [next_step](next.next_step.md) (`changed_by_job`)                                                              | [job](next.job.md) (`slug`)                               |
| [offer](next.offer.md) (`changed_by_user_id`)                                                                  | [app_user](next.app_user.md) (`id`)                       |
| [offer](next.offer.md) (`changed_for_user_id`)                                                                 | [app_user](next.app_user.md) (`id`)                       |
| [offer](next.offer.md) (`changed_by_job`)                                                                      | [job](next.job.md) (`slug`)                               |
| [offer_claim](next.offer_claim.md) (`changed_by_user_id`)                                                      | [app_user](next.app_user.md) (`id`)                       |
| [offer_claim](next.offer_claim.md) (`changed_for_user_id`)                                                     | [app_user](next.app_user.md) (`id`)                       |
| [offer_claim](next.offer_claim.md) (`changed_by_job`)                                                          | [job](next.job.md) (`slug`)                               |
| [offer_document](next.offer_document.md) (`changed_by_user_id`)                                                | [app_user](next.app_user.md) (`id`)                       |
| [offer_document](next.offer_document.md) (`changed_for_user_id`)                                               | [app_user](next.app_user.md) (`id`)                       |
| [offer_document](next.offer_document.md) (`changed_by_job`)                                                    | [job](next.job.md) (`slug`)                               |
| [ontology_revision](next.ontology_revision.md) (`changed_by_user_id`)                                          | [app_user](next.app_user.md) (`id`)                       |
| [ontology_revision](next.ontology_revision.md) (`changed_for_user_id`)                                         | [app_user](next.app_user.md) (`id`)                       |
| [ontology_revision](next.ontology_revision.md) (`decided_by_user_id`, `account_partner`)                       | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [ontology_revision](next.ontology_revision.md) (`changed_by_job`)                                              | [job](next.job.md) (`slug`)                               |
| [ontology_revision](next.ontology_revision.md) (`decided_by_job`)                                              | [job](next.job.md) (`slug`)                               |
| [outside_id](next.outside_id.md) (`changed_by_user_id`)                                                        | [app_user](next.app_user.md) (`id`)                       |
| [outside_id](next.outside_id.md) (`changed_for_user_id`)                                                       | [app_user](next.app_user.md) (`id`)                       |
| [outside_id](next.outside_id.md) (`changed_by_job`)                                                            | [job](next.job.md) (`slug`)                               |
| [partner_ask](next.partner_ask.md) (`author_id`, `is_account_partner`)                                         | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [partner_ask](next.partner_ask.md) (`recipient_id`, `is_account_partner`)                                      | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [partner_push_event](next.partner_push_event.md) (`user_id`)                                                   | [app_user](next.app_user.md) (`id`)                       |
| [party](next.party.md) (`changed_by_user_id`)                                                                  | [app_user](next.app_user.md) (`id`)                       |
| [party](next.party.md) (`changed_for_user_id`)                                                                 | [app_user](next.app_user.md) (`id`)                       |
| [party](next.party.md) (`changed_by_job`)                                                                      | [job](next.job.md) (`slug`)                               |
| [party_company](next.party_company.md) (`changed_by_user_id`)                                                  | [app_user](next.app_user.md) (`id`)                       |
| [party_company](next.party_company.md) (`changed_for_user_id`)                                                 | [app_user](next.app_user.md) (`id`)                       |
| [party_company](next.party_company.md) (`changed_by_job`)                                                      | [job](next.job.md) (`slug`)                               |
| [party_document](next.party_document.md) (`changed_by_user_id`)                                                | [app_user](next.app_user.md) (`id`)                       |
| [party_document](next.party_document.md) (`changed_for_user_id`)                                               | [app_user](next.app_user.md) (`id`)                       |
| [party_document](next.party_document.md) (`changed_by_job`)                                                    | [job](next.job.md) (`slug`)                               |
| [party_email](next.party_email.md) (`changed_by_user_id`)                                                      | [app_user](next.app_user.md) (`id`)                       |
| [party_email](next.party_email.md) (`changed_for_user_id`)                                                     | [app_user](next.app_user.md) (`id`)                       |
| [party_email](next.party_email.md) (`changed_by_job`)                                                          | [job](next.job.md) (`slug`)                               |
| [party_link](next.party_link.md) (`changed_by_user_id`)                                                        | [app_user](next.app_user.md) (`id`)                       |
| [party_link](next.party_link.md) (`changed_for_user_id`)                                                       | [app_user](next.app_user.md) (`id`)                       |
| [party_link](next.party_link.md) (`changed_by_job`)                                                            | [job](next.job.md) (`slug`)                               |
| [party_phone](next.party_phone.md) (`changed_by_user_id`)                                                      | [app_user](next.app_user.md) (`id`)                       |
| [party_phone](next.party_phone.md) (`changed_for_user_id`)                                                     | [app_user](next.app_user.md) (`id`)                       |
| [party_phone](next.party_phone.md) (`changed_by_job`)                                                          | [job](next.job.md) (`slug`)                               |
| [party_role](next.party_role.md) (`changed_by_user_id`)                                                        | [app_user](next.app_user.md) (`id`)                       |
| [party_role](next.party_role.md) (`changed_for_user_id`)                                                       | [app_user](next.app_user.md) (`id`)                       |
| [party_role](next.party_role.md) (`owner_user_id`)                                                             | [app_user](next.app_user.md) (`id`)                       |
| [party_role](next.party_role.md) (`changed_by_job`)                                                            | [job](next.job.md) (`slug`)                               |
| [party_specialty](next.party_specialty.md) (`changed_by_user_id`)                                              | [app_user](next.app_user.md) (`id`)                       |
| [party_specialty](next.party_specialty.md) (`changed_for_user_id`)                                             | [app_user](next.app_user.md) (`id`)                       |
| [party_specialty](next.party_specialty.md) (`changed_by_job`)                                                  | [job](next.job.md) (`slug`)                               |
| [party_territory](next.party_territory.md) (`changed_by_user_id`)                                              | [app_user](next.app_user.md) (`id`)                       |
| [party_territory](next.party_territory.md) (`changed_for_user_id`)                                             | [app_user](next.app_user.md) (`id`)                       |
| [party_territory](next.party_territory.md) (`changed_by_job`)                                                  | [job](next.job.md) (`slug`)                               |
| [party_territory_review](next.party_territory_review.md) (`changed_by_user_id`)                                | [app_user](next.app_user.md) (`id`)                       |
| [party_territory_review](next.party_territory_review.md) (`changed_for_user_id`)                               | [app_user](next.app_user.md) (`id`)                       |
| [party_territory_review](next.party_territory_review.md) (`reviewed_by_user_id`)                               | [app_user](next.app_user.md) (`id`)                       |
| [party_territory_review](next.party_territory_review.md) (`reviewed_for_user_id`)                              | [app_user](next.app_user.md) (`id`)                       |
| [party_territory_review](next.party_territory_review.md) (`changed_by_job`)                                    | [job](next.job.md) (`slug`)                               |
| [party_territory_review](next.party_territory_review.md) (`reviewed_by_job`)                                   | [job](next.job.md) (`slug`)                               |
| [payment_receipt_email](next.payment_receipt_email.md) (`changed_by_user_id`)                                  | [app_user](next.app_user.md) (`id`)                       |
| [payment_receipt_email](next.payment_receipt_email.md) (`changed_for_user_id`)                                 | [app_user](next.app_user.md) (`id`)                       |
| [payment_receipt_email](next.payment_receipt_email.md) (`changed_by_job`)                                      | [job](next.job.md) (`slug`)                               |
| [payment_receipt_mailbox](next.payment_receipt_mailbox.md) (`changed_by_user_id`)                              | [app_user](next.app_user.md) (`id`)                       |
| [payment_receipt_mailbox](next.payment_receipt_mailbox.md) (`changed_for_user_id`)                             | [app_user](next.app_user.md) (`id`)                       |
| [payment_receipt_mailbox](next.payment_receipt_mailbox.md) (`changed_by_job`)                                  | [job](next.job.md) (`slug`)                               |
| [phase](next.phase.md) (`changed_by_user_id`)                                                                  | [app_user](next.app_user.md) (`id`)                       |
| [phase](next.phase.md) (`changed_for_user_id`)                                                                 | [app_user](next.app_user.md) (`id`)                       |
| [phase](next.phase.md) (`changed_by_job`)                                                                      | [job](next.job.md) (`slug`)                               |
| [playbook_completion](next.playbook_completion.md) (`changed_by_user_id`)                                      | [app_user](next.app_user.md) (`id`)                       |
| [playbook_completion](next.playbook_completion.md) (`changed_for_user_id`)                                     | [app_user](next.app_user.md) (`id`)                       |
| [playbook_completion](next.playbook_completion.md) (`changed_by_job`)                                          | [job](next.job.md) (`slug`)                               |
| [playbook_override](next.playbook_override.md) (`changed_by_user_id`)                                          | [app_user](next.app_user.md) (`id`)                       |
| [playbook_override](next.playbook_override.md) (`changed_for_user_id`)                                         | [app_user](next.app_user.md) (`id`)                       |
| [playbook_override](next.playbook_override.md) (`changed_by_job`)                                              | [job](next.job.md) (`slug`)                               |
| [playbook_snapshot](next.playbook_snapshot.md) (`prepared_by_user_id`)                                         | [app_user](next.app_user.md) (`id`)                       |
| [playbook_snapshot](next.playbook_snapshot.md) (`released_by_user_id`)                                         | [app_user](next.app_user.md) (`id`)                       |
| [playbook_step](next.playbook_step.md) (`changed_by_user_id`)                                                  | [app_user](next.app_user.md) (`id`)                       |
| [playbook_step](next.playbook_step.md) (`changed_for_user_id`)                                                 | [app_user](next.app_user.md) (`id`)                       |
| [playbook_step](next.playbook_step.md) (`changed_by_job`)                                                      | [job](next.job.md) (`slug`)                               |
| [portal_document_request](next.portal_document_request.md) (`requested_by`)                                    | [app_user](next.app_user.md) (`id`)                       |
| [portal_enrollment](next.portal_enrollment.md) (`enrolled_by`)                                                 | [app_user](next.app_user.md) (`id`)                       |
| [portal_mail_delivery](next.portal_mail_delivery.md) (`sender_user_id`)                                        | [app_user](next.app_user.md) (`id`)                       |
| [portal_message](next.portal_message.md) (`author_user_id`)                                                    | [app_user](next.app_user.md) (`id`)                       |
| [portal_preview_grant](next.portal_preview_grant.md) (`partner_user_id`)                                       | [app_user](next.app_user.md) (`id`)                       |
| [portal_release](next.portal_release.md) (`released_by`)                                                       | [app_user](next.app_user.md) (`id`)                       |
| [portal_session](next.portal_session.md) (`partner_user_id`)                                                   | [app_user](next.app_user.md) (`id`)                       |
| [post](next.post.md) (`changed_by_user_id`)                                                                    | [app_user](next.app_user.md) (`id`)                       |
| [post](next.post.md) (`changed_for_user_id`)                                                                   | [app_user](next.app_user.md) (`id`)                       |
| [post](next.post.md) (`changed_by_job`)                                                                        | [job](next.job.md) (`slug`)                               |
| [post_media](next.post_media.md) (`changed_by_user_id`)                                                        | [app_user](next.app_user.md) (`id`)                       |
| [post_media](next.post_media.md) (`changed_for_user_id`)                                                       | [app_user](next.app_user.md) (`id`)                       |
| [post_media](next.post_media.md) (`changed_by_job`)                                                            | [job](next.job.md) (`slug`)                               |
| [post_review](next.post_review.md) (`changed_by_user_id`)                                                      | [app_user](next.app_user.md) (`id`)                       |
| [post_review](next.post_review.md) (`changed_for_user_id`)                                                     | [app_user](next.app_user.md) (`id`)                       |
| [post_review](next.post_review.md) (`changed_by_job`)                                                          | [job](next.job.md) (`slug`)                               |
| [post_text](next.post_text.md) (`changed_by_user_id`)                                                          | [app_user](next.app_user.md) (`id`)                       |
| [post_text](next.post_text.md) (`changed_for_user_id`)                                                         | [app_user](next.app_user.md) (`id`)                       |
| [post_text](next.post_text.md) (`changed_by_job`)                                                              | [job](next.job.md) (`slug`)                               |
| [post_visual_revision](next.post_visual_revision.md) (`changed_by_user_id`)                                    | [app_user](next.app_user.md) (`id`)                       |
| [post_visual_revision](next.post_visual_revision.md) (`changed_for_user_id`)                                   | [app_user](next.app_user.md) (`id`)                       |
| [post_visual_revision](next.post_visual_revision.md) (`requested_by_user_id`)                                  | [app_user](next.app_user.md) (`id`)                       |
| [post_visual_revision](next.post_visual_revision.md) (`changed_by_job`)                                        | [job](next.job.md) (`slug`)                               |
| [practice_stage](next.practice_stage.md) (`changed_by_user_id`)                                                | [app_user](next.app_user.md) (`id`)                       |
| [practice_stage](next.practice_stage.md) (`changed_for_user_id`)                                               | [app_user](next.app_user.md) (`id`)                       |
| [practice_stage](next.practice_stage.md) (`changed_by_job`)                                                    | [job](next.job.md) (`slug`)                               |
| [presentation_approved_brand](next.presentation_approved_brand.md) (`approved_by`)                             | [app_user](next.app_user.md) (`id`)                       |
| [property](next.property.md) (`changed_by_user_id`)                                                            | [app_user](next.app_user.md) (`id`)                       |
| [property](next.property.md) (`changed_for_user_id`)                                                           | [app_user](next.app_user.md) (`id`)                       |
| [property](next.property.md) (`changed_by_job`)                                                                | [job](next.job.md) (`slug`)                               |
| [property_market_city](next.property_market_city.md) (`changed_by_user_id`)                                    | [app_user](next.app_user.md) (`id`)                       |
| [property_market_city](next.property_market_city.md) (`changed_for_user_id`)                                   | [app_user](next.app_user.md) (`id`)                       |
| [property_market_city](next.property_market_city.md) (`changed_by_job`)                                        | [job](next.job.md) (`slug`)                               |
| [proposal](next.proposal.md) (`ball_user_id`)                                                                  | [app_user](next.app_user.md) (`id`)                       |
| [proposal](next.proposal.md) (`ball_user_id`, `ball_is_account_partner`)                                       | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [proposal](next.proposal.md) (`changed_by_user_id`)                                                            | [app_user](next.app_user.md) (`id`)                       |
| [proposal](next.proposal.md) (`changed_for_user_id`)                                                           | [app_user](next.app_user.md) (`id`)                       |
| [proposal](next.proposal.md) (`decided_by_user_id`)                                                            | [app_user](next.app_user.md) (`id`)                       |
| [proposal](next.proposal.md) (`changed_by_job`)                                                                | [job](next.job.md) (`slug`)                               |
| [proposal](next.proposal.md) (`proposed_by_job`)                                                               | [job](next.job.md) (`slug`)                               |
| [record_seen](next.record_seen.md) (`user_id`, `is_account_partner`)                                           | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [record_visit_snapshot](next.record_visit_snapshot.md) (`user_id`, `is_account_partner`)                       | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [reply_draft](next.reply_draft.md) (`changed_by_user_id`)                                                      | [app_user](next.app_user.md) (`id`)                       |
| [reply_draft](next.reply_draft.md) (`changed_for_user_id`)                                                     | [app_user](next.app_user.md) (`id`)                       |
| [reply_draft](next.reply_draft.md) (`owner_user_id`)                                                           | [app_user](next.app_user.md) (`id`)                       |
| [reply_draft](next.reply_draft.md) (`changed_by_job`)                                                          | [job](next.job.md) (`slug`)                               |
| [reply_draft](next.reply_draft.md) (`proposed_by_job`)                                                         | [job](next.job.md) (`slug`)                               |
| [reply_draft_document](next.reply_draft_document.md) (`changed_by_user_id`)                                    | [app_user](next.app_user.md) (`id`)                       |
| [reply_draft_document](next.reply_draft_document.md) (`changed_for_user_id`)                                   | [app_user](next.app_user.md) (`id`)                       |
| [reply_draft_document](next.reply_draft_document.md) (`changed_by_job`)                                        | [job](next.job.md) (`slug`)                               |
| [reply_draft_sent_capture](next.reply_draft_sent_capture.md) (`mailbox_user_id`)                               | [app_user](next.app_user.md) (`id`)                       |
| [role](next.role.md) (`changed_by_user_id`)                                                                    | [app_user](next.app_user.md) (`id`)                       |
| [role](next.role.md) (`changed_for_user_id`)                                                                   | [app_user](next.app_user.md) (`id`)                       |
| [role](next.role.md) (`changed_by_job`)                                                                        | [job](next.job.md) (`slug`)                               |
| [save_receipt](next.save_receipt.md) (`knowledge_user_id`)                                                     | [app_user](next.app_user.md) (`id`)                       |
| [social_account](next.social_account.md) (`changed_by_user_id`)                                                | [app_user](next.app_user.md) (`id`)                       |
| [social_account](next.social_account.md) (`changed_for_user_id`)                                               | [app_user](next.app_user.md) (`id`)                       |
| [social_account](next.social_account.md) (`owner_party_id`, `x_owned_by_partner`)                              | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [social_account](next.social_account.md) (`changed_by_job`)                                                    | [job](next.job.md) (`slug`)                               |
| [social_sign_in](next.social_sign_in.md) (`signed_in_by_user_id`)                                              | [app_user](next.app_user.md) (`id`)                       |
| [space_need](next.space_need.md) (`changed_by_user_id`)                                                        | [app_user](next.app_user.md) (`id`)                       |
| [space_need](next.space_need.md) (`changed_for_user_id`)                                                       | [app_user](next.app_user.md) (`id`)                       |
| [space_need](next.space_need.md) (`changed_by_job`)                                                            | [job](next.job.md) (`slug`)                               |
| [specialty](next.specialty.md) (`changed_by_user_id`)                                                          | [app_user](next.app_user.md) (`id`)                       |
| [specialty](next.specialty.md) (`changed_for_user_id`)                                                         | [app_user](next.app_user.md) (`id`)                       |
| [specialty](next.specialty.md) (`changed_by_job`)                                                              | [job](next.job.md) (`slug`)                               |
| [stage](next.stage.md) (`changed_by_user_id`)                                                                  | [app_user](next.app_user.md) (`id`)                       |
| [stage](next.stage.md) (`changed_for_user_id`)                                                                 | [app_user](next.app_user.md) (`id`)                       |
| [stage](next.stage.md) (`changed_by_job`)                                                                      | [job](next.job.md) (`slug`)                               |
| [suite](next.suite.md) (`changed_by_user_id`)                                                                  | [app_user](next.app_user.md) (`id`)                       |
| [suite](next.suite.md) (`changed_for_user_id`)                                                                 | [app_user](next.app_user.md) (`id`)                       |
| [suite](next.suite.md) (`changed_by_job`)                                                                      | [job](next.job.md) (`slug`)                               |
| [territory](next.territory.md) (`changed_by_user_id`)                                                          | [app_user](next.app_user.md) (`id`)                       |
| [territory](next.territory.md) (`changed_for_user_id`)                                                         | [app_user](next.app_user.md) (`id`)                       |
| [territory](next.territory.md) (`changed_by_job`)                                                              | [job](next.job.md) (`slug`)                               |
| [territory_piece](next.territory_piece.md) (`changed_by_user_id`)                                              | [app_user](next.app_user.md) (`id`)                       |
| [territory_piece](next.territory_piece.md) (`changed_for_user_id`)                                             | [app_user](next.app_user.md) (`id`)                       |
| [territory_piece](next.territory_piece.md) (`changed_by_job`)                                                  | [job](next.job.md) (`slug`)                               |
| [territory_radar_delivery](next.territory_radar_delivery.md) (`user_id`, `is_account_partner`)                 | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [territory_radar_partner_state](next.territory_radar_partner_state.md) (`user_id`, `is_account_partner`)       | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [todo](next.todo.md) (`changed_by_user_id`)                                                                    | [app_user](next.app_user.md) (`id`)                       |
| [todo](next.todo.md) (`changed_for_user_id`)                                                                   | [app_user](next.app_user.md) (`id`)                       |
| [todo](next.todo.md) (`changed_by_job`)                                                                        | [job](next.job.md) (`slug`)                               |
| [tour_plan](next.tour_plan.md) (`changed_by_user_id`)                                                          | [app_user](next.app_user.md) (`id`)                       |
| [tour_plan](next.tour_plan.md) (`changed_for_user_id`)                                                         | [app_user](next.app_user.md) (`id`)                       |
| [tour_plan](next.tour_plan.md) (`changed_by_job`)                                                              | [job](next.job.md) (`slug`)                               |
| [tour_stop](next.tour_stop.md) (`changed_by_user_id`)                                                          | [app_user](next.app_user.md) (`id`)                       |
| [tour_stop](next.tour_stop.md) (`changed_for_user_id`)                                                         | [app_user](next.app_user.md) (`id`)                       |
| [tour_stop](next.tour_stop.md) (`changed_by_job`)                                                              | [job](next.job.md) (`slug`)                               |
| [typical_length](next.typical_length.md) (`changed_by_user_id`)                                                | [app_user](next.app_user.md) (`id`)                       |
| [typical_length](next.typical_length.md) (`changed_for_user_id`)                                               | [app_user](next.app_user.md) (`id`)                       |
| [typical_length](next.typical_length.md) (`changed_by_job`)                                                    | [job](next.job.md) (`slug`)                               |
| [updates_filing_check](next.updates_filing_check.md) (`user_id`)                                               | [app_user](next.app_user.md) (`id`)                       |
| [user_preference](next.user_preference.md) (`changed_by_user_id`)                                              | [app_user](next.app_user.md) (`id`)                       |
| [user_preference](next.user_preference.md) (`changed_for_user_id`)                                             | [app_user](next.app_user.md) (`id`)                       |
| [user_preference](next.user_preference.md) (`user_id`)                                                         | [app_user](next.app_user.md) (`id`)                       |
| [user_preference](next.user_preference.md) (`changed_by_job`)                                                  | [job](next.job.md) (`slug`)                               |
| [vendor_loan_program](next.vendor_loan_program.md) (`changed_by_user_id`)                                      | [app_user](next.app_user.md) (`id`)                       |
| [vendor_loan_program](next.vendor_loan_program.md) (`changed_for_user_id`)                                     | [app_user](next.app_user.md) (`id`)                       |
| [vendor_loan_program](next.vendor_loan_program.md) (`changed_by_job`)                                          | [job](next.job.md) (`slug`)                               |
| [vendor_vertical](next.vendor_vertical.md) (`changed_by_user_id`)                                              | [app_user](next.app_user.md) (`id`)                       |
| [vendor_vertical](next.vendor_vertical.md) (`changed_for_user_id`)                                             | [app_user](next.app_user.md) (`id`)                       |
| [vendor_vertical](next.vendor_vertical.md) (`changed_by_job`)                                                  | [job](next.job.md) (`slug`)                               |
| [weekly_call](next.weekly_call.md) (`opened_by_user_id`, `opened_by_partner`)                                  | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [weekly_call_deal_owner](next.weekly_call_deal_owner.md) (`owner_user_id`, `owner_is_partner`)                 | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [weekly_call_excerpt](next.weekly_call_excerpt.md) (`decided_by_user_id`, `decided_by_partner`)                | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [weekly_call_input](next.weekly_call_input.md) (`consented_by_user_id`, `consenting_partner`)                  | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [weekly_review](next.weekly_review.md) (`changed_by_user_id`)                                                  | [app_user](next.app_user.md) (`id`)                       |
| [weekly_review](next.weekly_review.md) (`changed_by_user_id`, `reviewer_is_partner`)                           | [app_user](next.app_user.md) (`id`, `is_account_partner`) |
| [weekly_review](next.weekly_review.md) (`changed_for_user_id`)                                                 | [app_user](next.app_user.md) (`id`)                       |
| [weekly_review](next.weekly_review.md) (`changed_by_job`)                                                      | [job](next.job.md) (`slug`)                               |
| [workflow](next.workflow.md) (`changed_by_user_id`)                                                            | [app_user](next.app_user.md) (`id`)                       |
| [workflow](next.workflow.md) (`changed_for_user_id`)                                                           | [app_user](next.app_user.md) (`id`)                       |
| [workflow](next.workflow.md) (`changed_by_job`)                                                                | [job](next.job.md) (`slug`)                               |

## Connects to

Numbers count foreign keys between the two areas.

[Activity](viewpoint-activity.md) (16) · [Changes and preferences](viewpoint-changes-preferences.md) (17) · [Client portal](viewpoint-client-portal.md) (7) · [Client websites](viewpoint-website.md) (4) · [Clients](viewpoint-clients.md) (26) · [Commissions](viewpoint-commissions.md) (18) · [Deals](viewpoint-deals.md) (40) · [Doc](viewpoint-doc.md) (27) · [Documents](viewpoint-documents.md) (16) · [Email](viewpoint-email.md) (23) · [Home and calendar](viewpoint-home-calendar.md) (35) · [Imported deals](viewpoint-imported-deals.md) (15) · [Invoices](viewpoint-invoices.md) (12) · [Knowledge](viewpoint-knowledge.md) (38) · [Leads](viewpoint-leads.md) (42) · [Leases](viewpoint-leases.md) (17) · [Marketing categories](viewpoint-marketing-categories.md) (6) · [Marketing posts](viewpoint-marketing-posts.md) (6) · [Marketing review](viewpoint-marketing-review.md) (12) · [Offers](viewpoint-offers.md) (17) · [Ontology](viewpoint-ontology.md) (5) · [Paid ads](viewpoint-paid-ads.md) (4) · [People](viewpoint-people.md) (22) · [Property](viewpoint-property.md) (18) · [Relationships](viewpoint-relationships.md) (26) · [Social accounts](viewpoint-social-accounts.md) (5) · [Territory Radar](viewpoint-territory-radar.md) (2) · [Tours](viewpoint-tours.md) (6) · [Vendors and territories](viewpoint-vendors-territories.md) (39) · [Weekly call](viewpoint-weekly-call.md) (4) · [Workflows](viewpoint-workflows.md) (20)

## Tables

- [App user](next.app_user.md)
- [Job](next.job.md)
- [Job health](next.job_health.md)
- [Job run](next.job_run.md)
