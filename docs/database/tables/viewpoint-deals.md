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
  n7["Deal party"]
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
  n0["Deal phase change"]
  center --- n0
  n1["Deal plan date"]
  center --- n1
  n2["Deal presentation crop"]
  center --- n2
  n3["Deal presentation revision"]
  center --- n3
  n4["Deal reason"]
  center --- n4
  n5["Deal town history"]
  center --- n5
  n6["Doc (area)"]
  center --- n6
  n7["Documents (area)"]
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
  n0["Home and calendar (area)"]
  center --- n0
  n1["Imported deals (area)"]
  center --- n1
  n2["Invoices (area)"]
  center --- n2
  n3["Knowledge (area)"]
  center --- n3
  n4["Leases (area)"]
  center --- n4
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
  center["Deal"]
  n0["Relationships (area)"]
  center --- n0
  n1["Tours (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
  n3["Vendors and territories (area)"]
  center --- n3
  n4["Weekly call (area)"]
  center --- n4
  n5["Workflows (area)"]
  center --- n5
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
  n2["Leases (area)"]
  center --- n2
  n3["Offers (area)"]
  center --- n3
  n4["People (area)"]
  center --- n4
  n5["Relationships (area)"]
  center --- n5
  n6["Users and jobs (area)"]
  center --- n6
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

| From table and columns                                                                            | To table and columns                                                                     |
| ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| [activity_about](next.activity_about.md) (`deal_id`)                                              | [deal](next.deal.md) (`id`)                                                              |
| [call_purpose](next.call_purpose.md) (`deal_id`)                                                  | [deal](next.deal.md) (`id`)                                                              |
| [commission](next.commission.md) (`deal_id`)                                                      | [deal](next.deal.md) (`id`)                                                              |
| [company_document_template](next.company_document_template.md) (`deal_kind`)                      | [deal_kind](next.deal_kind.md) (`slug`)                                                  |
| [company_document_template](next.company_document_template.md) (`phase`)                          | [phase](next.phase.md) (`slug`)                                                          |
| [contract_date_warning](next.contract_date_warning.md) (`deal_id`)                                | [deal](next.deal.md) (`id`)                                                              |
| [critical_date](next.critical_date.md) (`deal_id`)                                                | [deal](next.deal.md) (`id`)                                                              |
| [deal](next.deal.md) (`changed_by_user_id`)                                                       | [app_user](next.app_user.md) (`id`)                                                      |
| [deal](next.deal.md) (`changed_for_user_id`)                                                      | [app_user](next.app_user.md) (`id`)                                                      |
| [deal](next.deal.md) (`owner_user_id`)                                                            | [app_user](next.app_user.md) (`id`)                                                      |
| [deal](next.deal.md) (`parked_by_user_id`)                                                        | [app_user](next.app_user.md) (`id`)                                                      |
| [deal](next.deal.md) (`kind`)                                                                     | [deal_kind](next.deal_kind.md) (`slug`)                                                  |
| [deal](next.deal.md) (`reason`)                                                                   | [deal_reason](next.deal_reason.md) (`slug`)                                              |
| [deal](next.deal.md) (`changed_by_job`)                                                           | [job](next.job.md) (`slug`)                                                              |
| [deal](next.deal.md) (`renews_lease_id`)                                                          | [lease](next.lease.md) (`id`)                                                            |
| [deal](next.deal.md) (`market_id`)                                                                | [market](next.market.md) (`id`)                                                          |
| [deal](next.deal.md) (`market_id`, `market_city`)                                                 | [market_city](next.market_city.md) (`market_id`, `city`)                                 |
| [deal_attention_alert](next.deal_attention_alert.md) (`deal_id`)                                  | [deal](next.deal.md) (`id`)                                                              |
| [deal_client_website](next.deal_client_website.md) (`deal_id`)                                    | [deal](next.deal.md) (`id`)                                                              |
| [deal_field_restore](next.deal_field_restore.md) (`actor_user_id`)                                | [app_user](next.app_user.md) (`id`)                                                      |
| [deal_field_restore](next.deal_field_restore.md) (`deal_change_id`)                               | [change](next.change.md) (`id`)                                                          |
| [deal_field_restore](next.deal_field_restore.md) (`deal_id`)                                      | [deal](next.deal.md) (`id`)                                                              |
| [deal_field_restore](next.deal_field_restore.md) (`undoes_restore_id`, `deal_id`, `undoes_kind`)  | [deal_field_restore](next.deal_field_restore.md) (`id`, `deal_id`, `kind`)               |
| [deal_invoice](next.deal_invoice.md) (`deal_id`)                                                  | [deal](next.deal.md) (`id`)                                                              |
| [deal_kind](next.deal_kind.md) (`changed_by_user_id`)                                             | [app_user](next.app_user.md) (`id`)                                                      |
| [deal_kind](next.deal_kind.md) (`changed_for_user_id`)                                            | [app_user](next.app_user.md) (`id`)                                                      |
| [deal_kind](next.deal_kind.md) (`changed_by_job`)                                                 | [job](next.job.md) (`slug`)                                                              |
| [deal_mail_change](next.deal_mail_change.md) (`deal_id`)                                          | [deal](next.deal.md) (`id`)                                                              |
| [deal_open_name](next.deal_open_name.md) (`deal_id`)                                              | [deal](next.deal.md) (`id`)                                                              |
| [deal_party](next.deal_party.md) (`changed_by_user_id`)                                           | [app_user](next.app_user.md) (`id`)                                                      |
| [deal_party](next.deal_party.md) (`changed_for_user_id`)                                          | [app_user](next.app_user.md) (`id`)                                                      |
| [deal_party](next.deal_party.md) (`deal_id`)                                                      | [deal](next.deal.md) (`id`)                                                              |
| [deal_party](next.deal_party.md) (`changed_by_job`)                                               | [job](next.job.md) (`slug`)                                                              |
| [deal_party](next.deal_party.md) (`party_id`)                                                     | [party](next.party.md) (`id`)                                                            |
| [deal_party](next.deal_party.md) (`party_id`, `client_role`)                                      | [party_role](next.party_role.md) (`party_id`, `role`)                                    |
| [deal_party](next.deal_party.md) (`role`)                                                         | [role](next.role.md) (`slug`)                                                            |
| [deal_phase_change](next.deal_phase_change.md) (`call_activity_id`, `call_kind`)                  | [activity](next.activity.md) (`id`, `kind`)                                              |
| [deal_phase_change](next.deal_phase_change.md) (`call_activity_id`, `deal_id`)                    | [activity_about](next.activity_about.md) (`activity_id`, `deal_id`)                      |
| [deal_phase_change](next.deal_phase_change.md) (`changed_by_user_id`)                             | [app_user](next.app_user.md) (`id`)                                                      |
| [deal_phase_change](next.deal_phase_change.md) (`changed_for_user_id`)                            | [app_user](next.app_user.md) (`id`)                                                      |
| [deal_phase_change](next.deal_phase_change.md) (`deal_id`)                                        | [deal](next.deal.md) (`id`)                                                              |
| [deal_phase_change](next.deal_phase_change.md) (`changed_by_job`)                                 | [job](next.job.md) (`slug`)                                                              |
| [deal_phase_change](next.deal_phase_change.md) (`phase`)                                          | [phase](next.phase.md) (`slug`)                                                          |
| [deal_plan_date](next.deal_plan_date.md) (`changed_by_user_id`)                                   | [app_user](next.app_user.md) (`id`)                                                      |
| [deal_plan_date](next.deal_plan_date.md) (`changed_for_user_id`)                                  | [app_user](next.app_user.md) (`id`)                                                      |
| [deal_plan_date](next.deal_plan_date.md) (`deal_id`)                                              | [deal](next.deal.md) (`id`)                                                              |
| [deal_plan_date](next.deal_plan_date.md) (`changed_by_job`)                                       | [job](next.job.md) (`slug`)                                                              |
| [deal_plan_date](next.deal_plan_date.md) (`todo`)                                                 | [todo](next.todo.md) (`key`)                                                             |
| [deal_presentation_crop](next.deal_presentation_crop.md) (`created_by`)                           | [app_user](next.app_user.md) (`id`)                                                      |
| [deal_presentation_crop](next.deal_presentation_crop.md) (`deal_id`)                              | [deal](next.deal.md) (`id`)                                                              |
| [deal_presentation_crop](next.deal_presentation_crop.md) (`document_id`, `deal_id`)               | [document](next.document.md) (`id`, `deal_id`)                                           |
| [deal_presentation_revision](next.deal_presentation_revision.md) (`saved_by`)                     | [app_user](next.app_user.md) (`id`)                                                      |
| [deal_presentation_revision](next.deal_presentation_revision.md) (`deal_id`)                      | [deal](next.deal.md) (`id`)                                                              |
| [deal_presentation_revision](next.deal_presentation_revision.md) (`approved_brand_id`)            | [presentation_approved_brand](next.presentation_approved_brand.md) (`id`)                |
| [deal_property](next.deal_property.md) (`deal_id`)                                                | [deal](next.deal.md) (`id`)                                                              |
| [deal_reason](next.deal_reason.md) (`changed_by_user_id`)                                         | [app_user](next.app_user.md) (`id`)                                                      |
| [deal_reason](next.deal_reason.md) (`changed_for_user_id`)                                        | [app_user](next.app_user.md) (`id`)                                                      |
| [deal_reason](next.deal_reason.md) (`changed_by_job`)                                             | [job](next.job.md) (`slug`)                                                              |
| [deal_todo_progress](next.deal_todo_progress.md) (`deal_id`)                                      | [deal](next.deal.md) (`id`)                                                              |
| [deal_town_history](next.deal_town_history.md) (`changed_by_user_id`)                             | [app_user](next.app_user.md) (`id`)                                                      |
| [deal_town_history](next.deal_town_history.md) (`changed_for_user_id`)                            | [app_user](next.app_user.md) (`id`)                                                      |
| [deal_town_history](next.deal_town_history.md) (`confirmed_by_user_id`, `confirmer_is_partner`)   | [app_user](next.app_user.md) (`id`, `is_account_partner`)                                |
| [deal_town_history](next.deal_town_history.md) (`deal_id`)                                        | [deal](next.deal.md) (`id`)                                                              |
| [deal_town_history](next.deal_town_history.md) (`deal_id`, `close_phase_at`)                      | [deal_phase_change](next.deal_phase_change.md) (`deal_id`, `happened_at`)                |
| [deal_town_history](next.deal_town_history.md) (`supersedes_id`)                                  | [deal_town_history](next.deal_town_history.md) (`id`)                                    |
| [deal_town_history](next.deal_town_history.md) (`changed_by_job`)                                 | [job](next.job.md) (`slug`)                                                              |
| [deal_town_history](next.deal_town_history.md) (`market_id`, `city`)                              | [market_city](next.market_city.md) (`market_id`, `city`)                                 |
| [deal_town_history](next.deal_town_history.md) (`property_id`)                                    | [property](next.property.md) (`id`)                                                      |
| [deal_town_history_agent](next.deal_town_history_agent.md) (`changed_by_user_id`)                 | [app_user](next.app_user.md) (`id`)                                                      |
| [deal_town_history_agent](next.deal_town_history_agent.md) (`changed_for_user_id`)                | [app_user](next.app_user.md) (`id`)                                                      |
| [deal_town_history_agent](next.deal_town_history_agent.md) (`history_id`)                         | [deal_town_history](next.deal_town_history.md) (`id`)                                    |
| [deal_town_history_agent](next.deal_town_history_agent.md) (`changed_by_job`)                     | [job](next.job.md) (`slug`)                                                              |
| [deal_town_history_agent](next.deal_town_history_agent.md) (`party_id`)                           | [party](next.party.md) (`id`)                                                            |
| [deal_watch_delivery](next.deal_watch_delivery.md) (`deal_id`)                                    | [deal](next.deal.md) (`id`)                                                              |
| [deal_watch_subscription](next.deal_watch_subscription.md) (`deal_id`)                            | [deal](next.deal.md) (`id`)                                                              |
| [doc_deal_decision](next.doc_deal_decision.md) (`deal_id`)                                        | [deal](next.deal.md) (`id`)                                                              |
| [doc_handled_deal_fact](next.doc_handled_deal_fact.md) (`deal_id`)                                | [deal](next.deal.md) (`id`)                                                              |
| [doc_handled_playbook_step](next.doc_handled_playbook_step.md) (`deal_id`)                        | [deal](next.deal.md) (`id`)                                                              |
| [doc_judgment_destination](next.doc_judgment_destination.md) (`deal_id`)                          | [deal](next.deal.md) (`id`)                                                              |
| [doc_judgment_job](next.doc_judgment_job.md) (`follow_up_deal_id`)                                | [deal](next.deal.md) (`id`)                                                              |
| [doc_nudge_draft](next.doc_nudge_draft.md) (`deal_id`)                                            | [deal](next.deal.md) (`id`)                                                              |
| [doc_skill_session](next.doc_skill_session.md) (`deal_id`)                                        | [deal](next.deal.md) (`id`)                                                              |
| [document](next.document.md) (`deal_id`)                                                          | [deal](next.deal.md) (`id`)                                                              |
| [home_update](next.home_update.md) (`deal_id`)                                                    | [deal](next.deal.md) (`id`)                                                              |
| [imported_automatic_phase_move](next.imported_automatic_phase_move.md) (`deal_id`, `happened_at`) | [deal_phase_change](next.deal_phase_change.md) (`deal_id`, `happened_at`)                |
| [imported_automatic_phase_move](next.imported_automatic_phase_move.md) (`prior_phase`)            | [phase](next.phase.md) (`slug`)                                                          |
| [imported_deal_board](next.imported_deal_board.md) (`deal_id`)                                    | [deal](next.deal.md) (`id`)                                                              |
| [imported_deal_board](next.imported_deal_board.md) (`deal_id`, `phase_at`)                        | [deal_phase_change](next.deal_phase_change.md) (`deal_id`, `happened_at`)                |
| [imported_deal_board](next.imported_deal_board.md) (`phase`)                                      | [phase](next.phase.md) (`slug`)                                                          |
| [imported_deal_history](next.imported_deal_history.md) (`deal_id`)                                | [deal](next.deal.md) (`id`)                                                              |
| [imported_deal_invoiced](next.imported_deal_invoiced.md) (`deal_id`)                              | [deal](next.deal.md) (`id`)                                                              |
| [imported_deal_owner](next.imported_deal_owner.md) (`deal_id`)                                    | [deal](next.deal.md) (`id`)                                                              |
| [imported_deal_party](next.imported_deal_party.md) (`deal_id`)                                    | [deal](next.deal.md) (`id`)                                                              |
| [introduction](next.introduction.md) (`deal_id`)                                                  | [deal](next.deal.md) (`id`)                                                              |
| [introduction](next.introduction.md) (`deal_id`, `introduced_party_id`, `maker_client_role`)      | [deal_party](next.deal_party.md) (`deal_id`, `party_id`, `role`)                         |
| [invoice_email](next.invoice_email.md) (`deal_id`)                                                | [deal](next.deal.md) (`id`)                                                              |
| [invoice_email](next.invoice_email.md) (`deal_id`, `applied_phase_at`)                            | [deal_phase_change](next.deal_phase_change.md) (`deal_id`, `happened_at`)                |
| [invoice_email](next.invoice_email.md) (`deal_id`, `prior_phase_at`)                              | [deal_phase_change](next.deal_phase_change.md) (`deal_id`, `happened_at`)                |
| [knowledge_scope](next.knowledge_scope.md) (`deal_id`)                                            | [deal](next.deal.md) (`id`)                                                              |
| [knowledge_scope](next.knowledge_scope.md) (`deal_kind`)                                          | [deal_kind](next.deal_kind.md) (`slug`)                                                  |
| [knowledge_scope](next.knowledge_scope.md) (`phase`)                                              | [phase](next.phase.md) (`slug`)                                                          |
| [knowledge_source](next.knowledge_source.md) (`deal_id`)                                          | [deal](next.deal.md) (`id`)                                                              |
| [lead_stage_move](next.lead_stage_move.md) (`role`, `from_stage`)                                 | [stage](next.stage.md) (`role`, `slug`)                                                  |
| [lead_stage_move](next.lead_stage_move.md) (`role`, `to_stage`)                                   | [stage](next.stage.md) (`role`, `slug`)                                                  |
| [lease](next.lease.md) (`deal_id`)                                                                | [deal](next.deal.md) (`id`)                                                              |
| [lease](next.lease.md) (`deal_id`, `party_id`, `client_role`)                                     | [deal_party](next.deal_party.md) (`deal_id`, `party_id`, `role`)                         |
| [next_step](next.next_step.md) (`deal_id`)                                                        | [deal](next.deal.md) (`id`)                                                              |
| [offer](next.offer.md) (`deal_id`, `from_party_id`, `from_role`)                                  | [deal_party](next.deal_party.md) (`deal_id`, `party_id`, `role`)                         |
| [outside_id](next.outside_id.md) (`deal_id`)                                                      | [deal](next.deal.md) (`id`)                                                              |
| [party_role](next.party_role.md) (`role`, `stage`)                                                | [stage](next.stage.md) (`role`, `slug`)                                                  |
| [payment_receipt_email](next.payment_receipt_email.md) (`deal_id`)                                | [deal](next.deal.md) (`id`)                                                              |
| [phase](next.phase.md) (`changed_by_user_id`)                                                     | [app_user](next.app_user.md) (`id`)                                                      |
| [phase](next.phase.md) (`changed_for_user_id`)                                                    | [app_user](next.app_user.md) (`id`)                                                      |
| [phase](next.phase.md) (`changed_by_job`)                                                         | [job](next.job.md) (`slug`)                                                              |
| [playbook_override](next.playbook_override.md) (`deal_id`)                                        | [deal](next.deal.md) (`id`)                                                              |
| [playbook_snapshot](next.playbook_snapshot.md) (`deal_id`)                                        | [deal](next.deal.md) (`id`)                                                              |
| [playbook_step](next.playbook_step.md) (`phase`)                                                  | [phase](next.phase.md) (`slug`)                                                          |
| [portal_document_request](next.portal_document_request.md) (`deal_id`)                            | [deal](next.deal.md) (`id`)                                                              |
| [portal_enrollment](next.portal_enrollment.md) (`deal_id`, `party_id`, `deal_party_role`)         | [deal_party](next.deal_party.md) (`deal_id`, `party_id`, `role`)                         |
| [portal_mail_delivery](next.portal_mail_delivery.md) (`deal_id`)                                  | [deal](next.deal.md) (`id`)                                                              |
| [portal_message](next.portal_message.md) (`deal_id`)                                              | [deal](next.deal.md) (`id`)                                                              |
| [portal_message_seen](next.portal_message_seen.md) (`deal_id`)                                    | [deal](next.deal.md) (`id`)                                                              |
| [portal_presentation_release](next.portal_presentation_release.md) (`deal_id`, `draft_revision`)  | [deal_presentation_revision](next.deal_presentation_revision.md) (`deal_id`, `revision`) |
| [portal_preview_grant](next.portal_preview_grant.md) (`deal_id`)                                  | [deal](next.deal.md) (`id`)                                                              |
| [portal_release](next.portal_release.md) (`deal_id`)                                              | [deal](next.deal.md) (`id`)                                                              |
| [portal_session](next.portal_session.md) (`deal_id`)                                              | [deal](next.deal.md) (`id`)                                                              |
| [portal_website_redirect](next.portal_website_redirect.md) (`deal_id`)                            | [deal](next.deal.md) (`id`)                                                              |
| [presentation_approved_brand](next.presentation_approved_brand.md) (`approved_by`)                | [app_user](next.app_user.md) (`id`)                                                      |
| [proposal](next.proposal.md) (`deal_id`)                                                          | [deal](next.deal.md) (`id`)                                                              |
| [proposal](next.proposal.md) (`filed_deal_id`)                                                    | [deal](next.deal.md) (`id`)                                                              |
| [proposal](next.proposal.md) (`from_phase`)                                                       | [phase](next.phase.md) (`slug`)                                                          |
| [proposal](next.proposal.md) (`to_phase`)                                                         | [phase](next.phase.md) (`slug`)                                                          |
| [proposal](next.proposal.md) (`lead_role`, `from_stage`)                                          | [stage](next.stage.md) (`role`, `slug`)                                                  |
| [proposal](next.proposal.md) (`lead_role`, `to_stage`)                                            | [stage](next.stage.md) (`role`, `slug`)                                                  |
| [space_need](next.space_need.md) (`deal_id`)                                                      | [deal](next.deal.md) (`id`)                                                              |
| [stage](next.stage.md) (`changed_by_user_id`)                                                     | [app_user](next.app_user.md) (`id`)                                                      |
| [stage](next.stage.md) (`changed_for_user_id`)                                                    | [app_user](next.app_user.md) (`id`)                                                      |
| [stage](next.stage.md) (`changed_by_job`)                                                         | [job](next.job.md) (`slug`)                                                              |
| [stage](next.stage.md) (`role`)                                                                   | [role](next.role.md) (`slug`)                                                            |
| [tour_plan](next.tour_plan.md) (`deal_id`)                                                        | [deal](next.deal.md) (`id`)                                                              |
| [typical_length](next.typical_length.md) (`changed_by_user_id`)                                   | [app_user](next.app_user.md) (`id`)                                                      |
| [typical_length](next.typical_length.md) (`changed_for_user_id`)                                  | [app_user](next.app_user.md) (`id`)                                                      |
| [typical_length](next.typical_length.md) (`deal_kind`)                                            | [deal_kind](next.deal_kind.md) (`slug`)                                                  |
| [typical_length](next.typical_length.md) (`changed_by_job`)                                       | [job](next.job.md) (`slug`)                                                              |
| [typical_length](next.typical_length.md) (`todo`)                                                 | [todo](next.todo.md) (`key`)                                                             |
| [weekly_call_deal](next.weekly_call_deal.md) (`deal_id`)                                          | [deal](next.deal.md) (`id`)                                                              |
| [weekly_call_excerpt](next.weekly_call_excerpt.md) (`proposed_deal_id`)                           | [deal](next.deal.md) (`id`)                                                              |
| [weekly_review](next.weekly_review.md) (`deal_id`)                                                | [deal](next.deal.md) (`id`)                                                              |
| [workflow](next.workflow.md) (`deal_kind`)                                                        | [deal_kind](next.deal_kind.md) (`slug`)                                                  |

## Connects to

Numbers count foreign keys between the two areas.

[Activity](viewpoint-activity.md) (6) · [Changes and preferences](viewpoint-changes-preferences.md) (1) · [Client portal](viewpoint-client-portal.md) (10) · [Client websites](viewpoint-website.md) (1) · [Commissions](viewpoint-commissions.md) (1) · [Doc](viewpoint-doc.md) (7) · [Documents](viewpoint-documents.md) (2) · [Home and calendar](viewpoint-home-calendar.md) (5) · [Imported deals](viewpoint-imported-deals.md) (9) · [Invoices](viewpoint-invoices.md) (5) · [Knowledge](viewpoint-knowledge.md) (6) · [Leads](viewpoint-leads.md) (2) · [Leases](viewpoint-leases.md) (4) · [Offers](viewpoint-offers.md) (8) · [People](viewpoint-people.md) (3) · [Property](viewpoint-property.md) (3) · [Relationships](viewpoint-relationships.md) (6) · [Tours](viewpoint-tours.md) (1) · [Users and jobs](viewpoint-users-jobs.md) (40) · [Vendors and territories](viewpoint-vendors-territories.md) (3) · [Weekly call](viewpoint-weekly-call.md) (2) · [Workflows](viewpoint-workflows.md) (7)

## Tables

- [Deal](next.deal.md)
- [Deal field restore](next.deal_field_restore.md)
- [Deal kind](next.deal_kind.md)
- [Deal open name](next.deal_open_name.md)
- [Deal party](next.deal_party.md)
- [Deal phase change](next.deal_phase_change.md)
- [Deal plan date](next.deal_plan_date.md)
- [Deal presentation crop](next.deal_presentation_crop.md)
- [Deal presentation revision](next.deal_presentation_revision.md)
- [Deal state](next.deal_state.md)
- [Deal town history](next.deal_town_history.md)
- [Deal town history agent](next.deal_town_history_agent.md)
- [Deal reason](next.deal_reason.md)
- [Phase](next.phase.md)
- [Presentation approved brand](next.presentation_approved_brand.md)
- [Stage](next.stage.md)
- [Typical length](next.typical_length.md)
