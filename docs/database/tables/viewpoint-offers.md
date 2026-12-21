# Offers

Each line shows a connection. The foreign keys below name the exact columns.

### Deal mail change

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Deal mail change"]
  n0["Deals (area)"]
  center --- n0
  n1["Email (area)"]
  center --- n1
  n2["Offer"]
  center --- n2
  n3["Tours (area)"]
  center --- n3
  n4["Users and jobs (area)"]
  center --- n4
```

### Offer

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Offer"]
  n0["Deal mail change"]
  center --- n0
  n1["Deals (area)"]
  center --- n1
  n2["Leases (area)"]
  center --- n2
  center --- center
  n4["Offer claim"]
  center --- n4
  n5["Offer document"]
  center --- n5
  n6["Property (area)"]
  center --- n6
  n7["Users and jobs (area)"]
  center --- n7
```

### Offer claim

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Offer claim"]
  n0["Offer"]
  center --- n0
  n1["Relationships (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Offer document

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Offer document"]
  n0["Documents (area)"]
  center --- n0
  n1["Offer"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Proposal

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Proposal"]
  n0["Activity (area)"]
  center --- n0
  n1["Deals (area)"]
  center --- n1
  n2["Doc (area)"]
  center --- n2
  n3["Home and calendar (area)"]
  center --- n3
  n4["Leads (area)"]
  center --- n4
  n5["People (area)"]
  center --- n5
  n6["Property (area)"]
  center --- n6
  n7["Relationships (area)"]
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
  center["Proposal"]
  n0["Users and jobs (area)"]
  center --- n0
  n1["Workflows (area)"]
  center --- n1
```

## Foreign keys

| From table and columns                                                   | To table and columns                                                 |
| ------------------------------------------------------------------------ | -------------------------------------------------------------------- |
| [call_capture_effect](next.call_capture_effect.md) (`proposal_id`)       | [proposal](next.proposal.md) (`id`)                                  |
| [critical_date](next.critical_date.md) (`offer_id`, `deal_id`)           | [offer](next.offer.md) (`id`, `deal_id`)                             |
| [deal_mail_change](next.deal_mail_change.md) (`decided_by`)              | [app_user](next.app_user.md) (`id`)                                  |
| [deal_mail_change](next.deal_mail_change.md) (`deal_id`)                 | [deal](next.deal.md) (`id`)                                          |
| [deal_mail_change](next.deal_mail_change.md) (`activity_id`)             | [email](next.email.md) (`activity_id`)                               |
| [deal_mail_change](next.deal_mail_change.md) (`offer_id`, `deal_id`)     | [offer](next.offer.md) (`id`, `deal_id`)                             |
| [deal_mail_change](next.deal_mail_change.md) (`tour_plan_id`)            | [tour_plan](next.tour_plan.md) (`id`)                                |
| [home_mark](next.home_mark.md) (`proposal_id`)                           | [proposal](next.proposal.md) (`id`)                                  |
| [lease_version](next.lease_version.md) (`offer_id`)                      | [offer](next.offer.md) (`id`)                                        |
| [offer](next.offer.md) (`changed_by_user_id`)                            | [app_user](next.app_user.md) (`id`)                                  |
| [offer](next.offer.md) (`changed_for_user_id`)                           | [app_user](next.app_user.md) (`id`)                                  |
| [offer](next.offer.md) (`deal_id`, `from_party_id`, `from_role`)         | [deal_party](next.deal_party.md) (`deal_id`, `party_id`, `role`)     |
| [offer](next.offer.md) (`deal_id`, `property_id`)                        | [deal_property](next.deal_property.md) (`deal_id`, `property_id`)    |
| [offer](next.offer.md) (`changed_by_job`)                                | [job](next.job.md) (`slug`)                                          |
| [offer](next.offer.md) (`deal_id`, `answers_round`)                      | [offer](next.offer.md) (`deal_id`, `round`)                          |
| [offer_claim](next.offer_claim.md) (`changed_by_user_id`)                | [app_user](next.app_user.md) (`id`)                                  |
| [offer_claim](next.offer_claim.md) (`changed_for_user_id`)               | [app_user](next.app_user.md) (`id`)                                  |
| [offer_claim](next.offer_claim.md) (`claim_type`)                        | [claim_type](next.claim_type.md) (`slug`)                            |
| [offer_claim](next.offer_claim.md) (`changed_by_job`)                    | [job](next.job.md) (`slug`)                                          |
| [offer_claim](next.offer_claim.md) (`offer_id`)                          | [offer](next.offer.md) (`id`)                                        |
| [offer_document](next.offer_document.md) (`changed_by_user_id`)          | [app_user](next.app_user.md) (`id`)                                  |
| [offer_document](next.offer_document.md) (`changed_for_user_id`)         | [app_user](next.app_user.md) (`id`)                                  |
| [offer_document](next.offer_document.md) (`document_id`)                 | [document](next.document.md) (`id`)                                  |
| [offer_document](next.offer_document.md) (`changed_by_job`)              | [job](next.job.md) (`slug`)                                          |
| [offer_document](next.offer_document.md) (`offer_id`)                    | [offer](next.offer.md) (`id`)                                        |
| [partner_ask](next.partner_ask.md) (`proposal_id`)                       | [proposal](next.proposal.md) (`id`)                                  |
| [proposal](next.proposal.md) (`activity_id`, `activity_kind`)            | [activity](next.activity.md) (`id`, `kind`)                          |
| [proposal](next.proposal.md) (`activity_id`, `call_deal_id`)             | [activity_about](next.activity_about.md) (`activity_id`, `deal_id`)  |
| [proposal](next.proposal.md) (`activity_id`, `held_deal_id`)             | [activity_about](next.activity_about.md) (`activity_id`, `deal_id`)  |
| [proposal](next.proposal.md) (`activity_id`, `party_id`)                 | [activity_about](next.activity_about.md) (`activity_id`, `party_id`) |
| [proposal](next.proposal.md) (`ball_user_id`)                            | [app_user](next.app_user.md) (`id`)                                  |
| [proposal](next.proposal.md) (`ball_user_id`, `ball_is_account_partner`) | [app_user](next.app_user.md) (`id`, `is_account_partner`)            |
| [proposal](next.proposal.md) (`changed_by_user_id`)                      | [app_user](next.app_user.md) (`id`)                                  |
| [proposal](next.proposal.md) (`changed_for_user_id`)                     | [app_user](next.app_user.md) (`id`)                                  |
| [proposal](next.proposal.md) (`decided_by_user_id`)                      | [app_user](next.app_user.md) (`id`)                                  |
| [proposal](next.proposal.md) (`candidate_id`)                            | [candidate](next.candidate.md) (`id`)                                |
| [proposal](next.proposal.md) (`deal_id`)                                 | [deal](next.deal.md) (`id`)                                          |
| [proposal](next.proposal.md) (`filed_deal_id`)                           | [deal](next.deal.md) (`id`)                                          |
| [proposal](next.proposal.md) (`doc_work_id`)                             | [doc_work](next.doc_work.md) (`id`)                                  |
| [proposal](next.proposal.md) (`how_found`)                               | [how_found](next.how_found.md) (`slug`)                              |
| [proposal](next.proposal.md) (`changed_by_job`)                          | [job](next.job.md) (`slug`)                                          |
| [proposal](next.proposal.md) (`proposed_by_job`)                         | [job](next.job.md) (`slug`)                                          |
| [proposal](next.proposal.md) (`merged_step_id`)                          | [next_step](next.next_step.md) (`id`)                                |
| [proposal](next.proposal.md) (`next_step_id`, `deal_id`)                 | [next_step](next.next_step.md) (`id`, `deal_id`)                     |
| [proposal](next.proposal.md) (`filed_party_id`)                          | [party](next.party.md) (`id`)                                        |
| [proposal](next.proposal.md) (`filed_vendor_id`)                         | [party](next.party.md) (`id`)                                        |
| [proposal](next.proposal.md) (`owner_party_id`)                          | [party](next.party.md) (`id`)                                        |
| [proposal](next.proposal.md) (`party_id`)                                | [party](next.party.md) (`id`)                                        |
| [proposal](next.proposal.md) (`from_phase`)                              | [phase](next.phase.md) (`slug`)                                      |
| [proposal](next.proposal.md) (`to_phase`)                                | [phase](next.phase.md) (`slug`)                                      |
| [proposal](next.proposal.md) (`property_id`)                             | [property](next.property.md) (`id`)                                  |
| [proposal](next.proposal.md) (`lead_role`, `from_stage`)                 | [stage](next.stage.md) (`role`, `slug`)                              |
| [proposal](next.proposal.md) (`lead_role`, `to_stage`)                   | [stage](next.stage.md) (`role`, `slug`)                              |
| [proposal](next.proposal.md) (`todo_key`)                                | [todo](next.todo.md) (`key`)                                         |

## Connects to

Numbers count foreign keys between the two areas.

[Activity](viewpoint-activity.md) (7) · [Deals](viewpoint-deals.md) (8) · [Doc](viewpoint-doc.md) (1) · [Documents](viewpoint-documents.md) (1) · [Email](viewpoint-email.md) (1) · [Home and calendar](viewpoint-home-calendar.md) (2) · [Leads](viewpoint-leads.md) (1) · [Leases](viewpoint-leases.md) (2) · [People](viewpoint-people.md) (4) · [Property](viewpoint-property.md) (2) · [Relationships](viewpoint-relationships.md) (2) · [Tours](viewpoint-tours.md) (1) · [Users and jobs](viewpoint-users-jobs.md) (17) · [Workflows](viewpoint-workflows.md) (1)

## Tables

- [Deal mail change](next.deal_mail_change.md)
- [Offer](next.offer.md)
- [Offer claim](next.offer_claim.md)
- [Offer document](next.offer_document.md)
- [Proposal](next.proposal.md)
