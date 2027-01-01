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

| From table and columns                          | To table and columns           |
| ----------------------------------------------- | ------------------------------ |
| activity (`from_party_id`)                      | party (`id`)                   |
| activity_about (`party_id`)                     | party (`id`)                   |
| app_user (`id`, `kind`)                         | party (`id`, `kind`)           |
| brokerage_split_tier (`brokerage_party_id`)     | party (`id`)                   |
| building_ownership (`party_id`)                 | party (`id`)                   |
| candidate (`promoted_party_id`)                 | party (`id`)                   |
| change (`merge_of`)                             | merged_party (`id`)            |
| client_brand (`brand_id`, `brand_kind`)         | party (`id`, `kind`)           |
| commission_share (`party_id`)                   | party (`id`)                   |
| connector_ask (`connector_party_id`)            | party (`id`)                   |
| connector_ask (`target_party_id`)               | party (`id`)                   |
| corporate_vendor (`promoted_party_id`)          | party (`id`)                   |
| deal_client_website (`client_party_id`)         | party (`id`)                   |
| deal_origin (`client_party_id`)                 | party (`id`)                   |
| deal_origin (`source_party_id`)                 | party (`id`)                   |
| deal_party (`party_id`)                         | party (`id`)                   |
| deal_service_answer (`client_party_id`)         | party (`id`)                   |
| deal_service_offer (`client_party_id`)          | party (`id`)                   |
| deal_service_offer_name (`firm_party_id`)       | party (`id`)                   |
| deal_service_offer_name (`provider_party_id`)   | party (`id`)                   |
| deal_town_history_agent (`party_id`)            | party (`id`)                   |
| do_not_contact (`changed_by_user_id`)           | app_user (`id`)                |
| do_not_contact (`changed_for_user_id`)          | app_user (`id`)                |
| do_not_contact (`changed_by_job`)               | job (`slug`)                   |
| do_not_contact (`party_id`)                     | party (`id`)                   |
| doc_child_job (`lead_id`)                       | party (`id`)                   |
| doc_debrief_draft (`recipient_party_id`)        | party (`id`)                   |
| doc_handled_deal_contact (`created_company_id`) | party (`id`)                   |
| doc_handled_deal_contact (`party_id`)           | party (`id`)                   |
| doc_judgment_destination (`vendor_id`)          | party (`id`)                   |
| home_mark (`waiting_on_party_id`)               | party (`id`)                   |
| imported_deal_party (`party_id`)                | party (`id`)                   |
| introduction (`introduced_party_id`)            | party (`id`)                   |
| introduction_dismissal (`introduced_party_id`)  | party (`id`)                   |
| introduction_dismissal (`vendor_id`)            | party (`id`)                   |
| lead_contact_draft (`party_id`)                 | party (`id`)                   |
| lead_document (`lead_id`)                       | party (`id`)                   |
| lead_email_attention (`party_id`)               | party (`id`)                   |
| lead_email_source (`party_id`)                  | party (`id`)                   |
| lead_opportunity_review (`party_id`)            | party (`id`)                   |
| lead_sequence_enrollment (`party_id`)           | party (`id`)                   |
| lead_stage_move (`party_id`)                    | party (`id`)                   |
| lead_walkin_log (`party_id`)                    | party (`id`)                   |
| lease (`party_id`)                              | party (`id`)                   |
| marketing_attribution (`party_id`)              | party (`id`)                   |
| marketing_inquiry (`party_id`)                  | party (`id`)                   |
| merged_party (`changed_by_user_id`)             | app_user (`id`)                |
| merged_party (`changed_for_user_id`)            | app_user (`id`)                |
| merged_party (`changed_by_job`)                 | job (`slug`)                   |
| merged_party (`survivor_id`)                    | party (`id`)                   |
| metric_sync (`owner_party_id`)                  | party (`id`)                   |
| name_permission (`connector_party_id`)          | party (`id`)                   |
| name_permission (`target_party_id`)             | party (`id`)                   |
| national_account (`party_id`, `kind`)           | party (`id`, `kind`)           |
| next_step (`call_contact_party_id`)             | party (`id`)                   |
| next_step (`owner_party_id`)                    | party (`id`)                   |
| next_step (`party_id`)                          | party (`id`)                   |
| outside_id (`changed_by_user_id`)               | app_user (`id`)                |
| outside_id (`changed_for_user_id`)              | app_user (`id`)                |
| outside_id (`deal_id`)                          | deal (`id`)                    |
| outside_id (`email_activity_id`)                | email (`activity_id`)          |
| outside_id (`changed_by_job`)                   | job (`slug`)                   |
| outside_id (`party_id`)                         | party (`id`)                   |
| partner_ask (`party_id`)                        | party (`id`)                   |
| party (`changed_by_user_id`)                    | app_user (`id`)                |
| party (`changed_for_user_id`)                   | app_user (`id`)                |
| party (`county_fips`)                           | census_county (`county_fips`)  |
| party (`how_found`)                             | how_found (`slug`)             |
| party (`changed_by_job`)                        | job (`slug`)                   |
| party (`referred_by_party_id`)                  | party (`id`)                   |
| party_company (`changed_by_user_id`)            | app_user (`id`)                |
| party_company (`changed_for_user_id`)           | app_user (`id`)                |
| party_company (`changed_by_job`)                | job (`slug`)                   |
| party_company (`company_id`, `company_kind`)    | party (`id`, `kind`)           |
| party_company (`person_id`, `person_kind`)      | party (`id`, `kind`)           |
| party_document (`party_id`)                     | party (`id`)                   |
| party_email (`changed_by_user_id`)              | app_user (`id`)                |
| party_email (`changed_for_user_id`)             | app_user (`id`)                |
| party_email (`changed_by_job`)                  | job (`slug`)                   |
| party_email (`party_id`)                        | party (`id`)                   |
| party_link (`other_party_id`)                   | party (`id`)                   |
| party_link (`party_id`)                         | party (`id`)                   |
| party_phone (`changed_by_user_id`)              | app_user (`id`)                |
| party_phone (`changed_for_user_id`)             | app_user (`id`)                |
| party_phone (`changed_by_job`)                  | job (`slug`)                   |
| party_phone (`party_id`)                        | party (`id`)                   |
| party_role (`party_id`)                         | party (`id`)                   |
| party_specialty (`person_id`, `person_kind`)    | party (`id`, `kind`)           |
| party_territory (`party_id`)                    | party (`id`)                   |
| portal_contact (`party_id`)                     | party (`id`)                   |
| portal_contact (`email_id`, `party_id`)         | party_email (`id`, `party_id`) |
| portal_document_request (`party_id`)            | party (`id`)                   |
| portal_mail_delivery (`party_id`)               | party (`id`)                   |
| portal_message (`author_party_id`)              | party (`id`)                   |
| portal_message_notice (`party_id`)              | party (`id`)                   |
| portal_message_seen (`party_id`)                | party (`id`)                   |
| portal_property_reaction (`party_id`)           | party (`id`)                   |
| portal_session (`email_id`)                     | party_email (`id`)             |
| portal_sign_in_link (`email_id`)                | party_email (`id`)             |
| portal_tour_response (`party_id`)               | party (`id`)                   |
| proposal (`filed_party_id`)                     | party (`id`)                   |
| proposal (`filed_vendor_id`)                    | party (`id`)                   |
| proposal (`owner_party_id`)                     | party (`id`)                   |
| proposal (`party_id`)                           | party (`id`)                   |
| referral_outcome (`about_party_id`)             | party (`id`)                   |
| referral_outcome (`party_id`)                   | party (`id`)                   |
| social_account (`owner_party_id`)               | party (`id`)                   |

## Connects to

Numbers count foreign keys between the two areas.

[Activity](viewpoint-activity.md) (5) · [Changes and preferences](viewpoint-changes-preferences.md) (1) · [Client portal](viewpoint-client-portal.md) (11) · [Client websites](viewpoint-website.md) (1) · [Clients](viewpoint-clients.md) (2) · [Commissions](viewpoint-commissions.md) (2) · [Deals](viewpoint-deals.md) (9) · [Doc](viewpoint-doc.md) (5) · [Documents](viewpoint-documents.md) (2) · [Email](viewpoint-email.md) (1) · [Home and calendar](viewpoint-home-calendar.md) (2) · [Imported deals](viewpoint-imported-deals.md) (1) · [Leads](viewpoint-leads.md) (8) · [Leases](viewpoint-leases.md) (1) · [Marketing review](viewpoint-marketing-review.md) (3) · [Offers](viewpoint-offers.md) (4) · [Property](viewpoint-property.md) (1) · [Relationships](viewpoint-relationships.md) (14) · [Social accounts](viewpoint-social-accounts.md) (1) · [Users and jobs](viewpoint-users-jobs.md) (22) · [Vendors and territories](viewpoint-vendors-territories.md) (2)

## Tables

- census_county
- do_not_contact
- merged_party
- outside_id
- party
- party_company
- party_email
- party_phone
