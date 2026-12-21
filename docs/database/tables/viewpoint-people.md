# People

Each line shows a connection. The foreign keys below name the exact columns.

### Census county

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Census county"]
  n0["Party"]
  center --- n0
```

### Do not contact

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Do not contact"]
  n0["Party"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Merged party

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Merged party"]
  n0["Changes and preferences (area)"]
  center --- n0
  n1["Party"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Outside ID

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Outside ID"]
  n0["Deals (area)"]
  center --- n0
  n1["Email (area)"]
  center --- n1
  n2["Party"]
  center --- n2
  n3["Users and jobs (area)"]
  center --- n3
```

### Party

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Party"]
  n0["Activity (area)"]
  center --- n0
  n1["Census county"]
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
  n7["Do not contact"]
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
  center["Party"]
  n0["Doc (area)"]
  center --- n0
  n1["Documents (area)"]
  center --- n1
  n2["Home and calendar (area)"]
  center --- n2
  n3["Imported deals (area)"]
  center --- n3
  n4["Leads (area)"]
  center --- n4
  n5["Leases (area)"]
  center --- n5
  n6["Marketing review (area)"]
  center --- n6
  n7["Merged party"]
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
  center["Party"]
  n0["Offers (area)"]
  center --- n0
  n1["Outside ID"]
  center --- n1
  center --- center
  n3["Party company"]
  center --- n3
  n4["Party email"]
  center --- n4
  n5["Party phone"]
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
  center["Party"]
  n0["Social accounts (area)"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
  n2["Vendors and territories (area)"]
  center --- n2
```

### Party company

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Party company"]
  n0["Party"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Party email

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Party email"]
  n0["Client portal (area)"]
  center --- n0
  n1["Party"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Party phone

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Party phone"]
  n0["Party"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

## Foreign keys

| From table and columns                                                      | To table and columns                                   |
| --------------------------------------------------------------------------- | ------------------------------------------------------ |
| [activity](next.activity.md) (`from_party_id`)                              | [party](next.party.md) (`id`)                          |
| [activity_about](next.activity_about.md) (`party_id`)                       | [party](next.party.md) (`id`)                          |
| [app_user](next.app_user.md) (`id`, `kind`)                                 | [party](next.party.md) (`id`, `kind`)                  |
| [brokerage_split_tier](next.brokerage_split_tier.md) (`brokerage_party_id`) | [party](next.party.md) (`id`)                          |
| [building_ownership](next.building_ownership.md) (`party_id`)               | [party](next.party.md) (`id`)                          |
| [candidate](next.candidate.md) (`promoted_party_id`)                        | [party](next.party.md) (`id`)                          |
| [change](next.change.md) (`merge_of`)                                       | [merged_party](next.merged_party.md) (`id`)            |
| [client_brand](next.client_brand.md) (`brand_id`, `brand_kind`)             | [party](next.party.md) (`id`, `kind`)                  |
| [commission_share](next.commission_share.md) (`party_id`)                   | [party](next.party.md) (`id`)                          |
| [corporate_vendor](next.corporate_vendor.md) (`promoted_party_id`)          | [party](next.party.md) (`id`)                          |
| [deal_client_website](next.deal_client_website.md) (`client_party_id`)      | [party](next.party.md) (`id`)                          |
| [deal_party](next.deal_party.md) (`party_id`)                               | [party](next.party.md) (`id`)                          |
| [deal_town_history_agent](next.deal_town_history_agent.md) (`party_id`)     | [party](next.party.md) (`id`)                          |
| [do_not_contact](next.do_not_contact.md) (`changed_by_user_id`)             | [app_user](next.app_user.md) (`id`)                    |
| [do_not_contact](next.do_not_contact.md) (`changed_for_user_id`)            | [app_user](next.app_user.md) (`id`)                    |
| [do_not_contact](next.do_not_contact.md) (`changed_by_job`)                 | [job](next.job.md) (`slug`)                            |
| [do_not_contact](next.do_not_contact.md) (`party_id`)                       | [party](next.party.md) (`id`)                          |
| [doc_child_job](next.doc_child_job.md) (`lead_id`)                          | [party](next.party.md) (`id`)                          |
| [doc_debrief_draft](next.doc_debrief_draft.md) (`recipient_party_id`)       | [party](next.party.md) (`id`)                          |
| [doc_judgment_destination](next.doc_judgment_destination.md) (`vendor_id`)  | [party](next.party.md) (`id`)                          |
| [home_mark](next.home_mark.md) (`waiting_on_party_id`)                      | [party](next.party.md) (`id`)                          |
| [imported_deal_party](next.imported_deal_party.md) (`party_id`)             | [party](next.party.md) (`id`)                          |
| [introduction](next.introduction.md) (`introduced_party_id`)                | [party](next.party.md) (`id`)                          |
| [lead_contact_draft](next.lead_contact_draft.md) (`party_id`)               | [party](next.party.md) (`id`)                          |
| [lead_document](next.lead_document.md) (`lead_id`)                          | [party](next.party.md) (`id`)                          |
| [lead_email_attention](next.lead_email_attention.md) (`party_id`)           | [party](next.party.md) (`id`)                          |
| [lead_email_source](next.lead_email_source.md) (`party_id`)                 | [party](next.party.md) (`id`)                          |
| [lead_opportunity_review](next.lead_opportunity_review.md) (`party_id`)     | [party](next.party.md) (`id`)                          |
| [lead_sequence_enrollment](next.lead_sequence_enrollment.md) (`party_id`)   | [party](next.party.md) (`id`)                          |
| [lead_stage_move](next.lead_stage_move.md) (`party_id`)                     | [party](next.party.md) (`id`)                          |
| [lead_walkin_log](next.lead_walkin_log.md) (`party_id`)                     | [party](next.party.md) (`id`)                          |
| [lease](next.lease.md) (`party_id`)                                         | [party](next.party.md) (`id`)                          |
| [marketing_attribution](next.marketing_attribution.md) (`party_id`)         | [party](next.party.md) (`id`)                          |
| [marketing_inquiry](next.marketing_inquiry.md) (`party_id`)                 | [party](next.party.md) (`id`)                          |
| [merged_party](next.merged_party.md) (`changed_by_user_id`)                 | [app_user](next.app_user.md) (`id`)                    |
| [merged_party](next.merged_party.md) (`changed_for_user_id`)                | [app_user](next.app_user.md) (`id`)                    |
| [merged_party](next.merged_party.md) (`changed_by_job`)                     | [job](next.job.md) (`slug`)                            |
| [merged_party](next.merged_party.md) (`survivor_id`)                        | [party](next.party.md) (`id`)                          |
| [metric_sync](next.metric_sync.md) (`owner_party_id`)                       | [party](next.party.md) (`id`)                          |
| [national_account](next.national_account.md) (`party_id`, `kind`)           | [party](next.party.md) (`id`, `kind`)                  |
| [next_step](next.next_step.md) (`call_contact_party_id`)                    | [party](next.party.md) (`id`)                          |
| [next_step](next.next_step.md) (`owner_party_id`)                           | [party](next.party.md) (`id`)                          |
| [next_step](next.next_step.md) (`party_id`)                                 | [party](next.party.md) (`id`)                          |
| [outside_id](next.outside_id.md) (`changed_by_user_id`)                     | [app_user](next.app_user.md) (`id`)                    |
| [outside_id](next.outside_id.md) (`changed_for_user_id`)                    | [app_user](next.app_user.md) (`id`)                    |
| [outside_id](next.outside_id.md) (`deal_id`)                                | [deal](next.deal.md) (`id`)                            |
| [outside_id](next.outside_id.md) (`email_activity_id`)                      | [email](next.email.md) (`activity_id`)                 |
| [outside_id](next.outside_id.md) (`changed_by_job`)                         | [job](next.job.md) (`slug`)                            |
| [outside_id](next.outside_id.md) (`party_id`)                               | [party](next.party.md) (`id`)                          |
| [partner_ask](next.partner_ask.md) (`party_id`)                             | [party](next.party.md) (`id`)                          |
| [party](next.party.md) (`changed_by_user_id`)                               | [app_user](next.app_user.md) (`id`)                    |
| [party](next.party.md) (`changed_for_user_id`)                              | [app_user](next.app_user.md) (`id`)                    |
| [party](next.party.md) (`county_fips`)                                      | [census_county](next.census_county.md) (`county_fips`) |
| [party](next.party.md) (`how_found`)                                        | [how_found](next.how_found.md) (`slug`)                |
| [party](next.party.md) (`changed_by_job`)                                   | [job](next.job.md) (`slug`)                            |
| [party](next.party.md) (`referred_by_party_id`)                             | [party](next.party.md) (`id`)                          |
| [party_company](next.party_company.md) (`changed_by_user_id`)               | [app_user](next.app_user.md) (`id`)                    |
| [party_company](next.party_company.md) (`changed_for_user_id`)              | [app_user](next.app_user.md) (`id`)                    |
| [party_company](next.party_company.md) (`changed_by_job`)                   | [job](next.job.md) (`slug`)                            |
| [party_company](next.party_company.md) (`company_id`, `company_kind`)       | [party](next.party.md) (`id`, `kind`)                  |
| [party_company](next.party_company.md) (`person_id`, `person_kind`)         | [party](next.party.md) (`id`, `kind`)                  |
| [party_document](next.party_document.md) (`party_id`)                       | [party](next.party.md) (`id`)                          |
| [party_email](next.party_email.md) (`changed_by_user_id`)                   | [app_user](next.app_user.md) (`id`)                    |
| [party_email](next.party_email.md) (`changed_for_user_id`)                  | [app_user](next.app_user.md) (`id`)                    |
| [party_email](next.party_email.md) (`changed_by_job`)                       | [job](next.job.md) (`slug`)                            |
| [party_email](next.party_email.md) (`party_id`)                             | [party](next.party.md) (`id`)                          |
| [party_link](next.party_link.md) (`other_party_id`)                         | [party](next.party.md) (`id`)                          |
| [party_link](next.party_link.md) (`party_id`)                               | [party](next.party.md) (`id`)                          |
| [party_phone](next.party_phone.md) (`changed_by_user_id`)                   | [app_user](next.app_user.md) (`id`)                    |
| [party_phone](next.party_phone.md) (`changed_for_user_id`)                  | [app_user](next.app_user.md) (`id`)                    |
| [party_phone](next.party_phone.md) (`changed_by_job`)                       | [job](next.job.md) (`slug`)                            |
| [party_phone](next.party_phone.md) (`party_id`)                             | [party](next.party.md) (`id`)                          |
| [party_role](next.party_role.md) (`party_id`)                               | [party](next.party.md) (`id`)                          |
| [party_specialty](next.party_specialty.md) (`person_id`, `person_kind`)     | [party](next.party.md) (`id`, `kind`)                  |
| [party_territory](next.party_territory.md) (`party_id`)                     | [party](next.party.md) (`id`)                          |
| [portal_contact](next.portal_contact.md) (`party_id`)                       | [party](next.party.md) (`id`)                          |
| [portal_contact](next.portal_contact.md) (`email_id`, `party_id`)           | [party_email](next.party_email.md) (`id`, `party_id`)  |
| [portal_document_request](next.portal_document_request.md) (`party_id`)     | [party](next.party.md) (`id`)                          |
| [portal_mail_delivery](next.portal_mail_delivery.md) (`party_id`)           | [party](next.party.md) (`id`)                          |
| [portal_message](next.portal_message.md) (`author_party_id`)                | [party](next.party.md) (`id`)                          |
| [portal_message_notice](next.portal_message_notice.md) (`party_id`)         | [party](next.party.md) (`id`)                          |
| [portal_message_seen](next.portal_message_seen.md) (`party_id`)             | [party](next.party.md) (`id`)                          |
| [portal_property_reaction](next.portal_property_reaction.md) (`party_id`)   | [party](next.party.md) (`id`)                          |
| [portal_session](next.portal_session.md) (`email_id`)                       | [party_email](next.party_email.md) (`id`)              |
| [portal_sign_in_link](next.portal_sign_in_link.md) (`email_id`)             | [party_email](next.party_email.md) (`id`)              |
| [portal_tour_response](next.portal_tour_response.md) (`party_id`)           | [party](next.party.md) (`id`)                          |
| [proposal](next.proposal.md) (`filed_party_id`)                             | [party](next.party.md) (`id`)                          |
| [proposal](next.proposal.md) (`filed_vendor_id`)                            | [party](next.party.md) (`id`)                          |
| [proposal](next.proposal.md) (`owner_party_id`)                             | [party](next.party.md) (`id`)                          |
| [proposal](next.proposal.md) (`party_id`)                                   | [party](next.party.md) (`id`)                          |
| [social_account](next.social_account.md) (`owner_party_id`)                 | [party](next.party.md) (`id`)                          |

## Connects to

Numbers count foreign keys between the two areas.

[Activity](viewpoint-activity.md) (5) · [Changes and preferences](viewpoint-changes-preferences.md) (1) · [Client portal](viewpoint-client-portal.md) (11) · [Client websites](viewpoint-website.md) (1) · [Clients](viewpoint-clients.md) (2) · [Commissions](viewpoint-commissions.md) (2) · [Deals](viewpoint-deals.md) (3) · [Doc](viewpoint-doc.md) (3) · [Documents](viewpoint-documents.md) (2) · [Email](viewpoint-email.md) (1) · [Home and calendar](viewpoint-home-calendar.md) (2) · [Imported deals](viewpoint-imported-deals.md) (1) · [Leads](viewpoint-leads.md) (8) · [Leases](viewpoint-leases.md) (1) · [Marketing review](viewpoint-marketing-review.md) (3) · [Offers](viewpoint-offers.md) (4) · [Property](viewpoint-property.md) (1) · [Relationships](viewpoint-relationships.md) (6) · [Social accounts](viewpoint-social-accounts.md) (1) · [Users and jobs](viewpoint-users-jobs.md) (22) · [Vendors and territories](viewpoint-vendors-territories.md) (2)

## Tables

- [Census county](next.census_county.md)
- [Do not contact](next.do_not_contact.md)
- [Merged party](next.merged_party.md)
- [Outside ID](next.outside_id.md)
- [Party](next.party.md)
- [Party company](next.party_company.md)
- [Party email](next.party_email.md)
- [Party phone](next.party_phone.md)
