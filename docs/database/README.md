# Database drawings

Follow a made-up client through a deal and its knowledge in [Follow a record](follow-a-record.md).

See the [connection inventory](connections.md) for the links each record needs and when the database checks them.

Doc skill artifact references live in [Doc turn](tables/next.doc_turn.md). The private bucket stores their bytes. Approved publications and filings use the existing [save receipt](tables/next.save_receipt.md). [Record skill results](../new-database.md#record-skill-results)

Each overview drawing shows an area and its links to areas listed later, so every connected pair appears once. The number on each line counts foreign keys. Each area page shows connections in small drawings and lists their exact tables and columns below.

<!-- Begin master drawing -->
### People

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  a-people["People"]
  a-relationships["Relationships"]
  a-people ---|6| a-relationships
  a-clients["Clients"]
  a-people ---|2| a-clients
  a-vendors-territories["Vendors and territories"]
  a-people ---|2| a-vendors-territories
  a-deals["Deals"]
  a-people ---|3| a-deals
  a-imported-deals["Imported deals"]
  a-people ---|1| a-imported-deals
  a-property["Property"]
  a-people ---|1| a-property
  a-leases["Leases"]
  a-people ---|1| a-leases
  a-offers["Offers"]
  a-people ---|4| a-offers
  a-commissions["Commissions"]
  a-people ---|2| a-commissions
  a-documents["Documents"]
  a-people ---|2| a-documents
  a-email["Email"]
  a-people ---|1| a-email
  a-leads["Leads"]
  a-people ---|8| a-leads
  a-activity["Activity"]
  a-people ---|5| a-activity
  a-home-calendar["Home and calendar"]
  a-people ---|2| a-home-calendar
  a-doc["Doc"]
  a-people ---|3| a-doc
  a-marketing-review["Marketing review"]
  a-people ---|3| a-marketing-review
  a-social-accounts["Social accounts"]
  a-people ---|1| a-social-accounts
  a-website["Client websites"]
  a-people ---|1| a-website
  a-client-portal["Client portal"]
  a-people ---|11| a-client-portal
  a-users-jobs["Users and jobs"]
  a-people ---|22| a-users-jobs
  a-changes-preferences["Changes and preferences"]
  a-people ---|1| a-changes-preferences
  click a-people href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-people.md"
  click a-relationships href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-relationships.md"
  click a-clients href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-clients.md"
  click a-vendors-territories href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-vendors-territories.md"
  click a-deals href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-deals.md"
  click a-imported-deals href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-imported-deals.md"
  click a-property href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-property.md"
  click a-leases href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-leases.md"
  click a-offers href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-offers.md"
  click a-commissions href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-commissions.md"
  click a-documents href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-documents.md"
  click a-email href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-email.md"
  click a-leads href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-leads.md"
  click a-activity href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-activity.md"
  click a-home-calendar href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-home-calendar.md"
  click a-doc href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-doc.md"
  click a-marketing-review href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-marketing-review.md"
  click a-social-accounts href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-social-accounts.md"
  click a-website href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-website.md"
  click a-client-portal href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-client-portal.md"
  click a-users-jobs href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-users-jobs.md"
  click a-changes-preferences href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-changes-preferences.md"
```

### Relationships

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  a-relationships["Relationships"]
  a-clients["Clients"]
  a-relationships ---|5| a-clients
  a-vendors-territories["Vendors and territories"]
  a-relationships ---|4| a-vendors-territories
  a-deals["Deals"]
  a-relationships ---|6| a-deals
  a-knowledge["Knowledge"]
  a-relationships ---|2| a-knowledge
  a-workflows["Workflows"]
  a-relationships ---|1| a-workflows
  a-imported-deals["Imported deals"]
  a-relationships ---|1| a-imported-deals
  a-property["Property"]
  a-relationships ---|1| a-property
  a-offers["Offers"]
  a-relationships ---|2| a-offers
  a-leads["Leads"]
  a-relationships ---|5| a-leads
  a-home-calendar["Home and calendar"]
  a-relationships ---|4| a-home-calendar
  a-doc["Doc"]
  a-relationships ---|4| a-doc
  a-users-jobs["Users and jobs"]
  a-relationships ---|26| a-users-jobs
  click a-relationships href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-relationships.md"
  click a-clients href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-clients.md"
  click a-vendors-territories href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-vendors-territories.md"
  click a-deals href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-deals.md"
  click a-knowledge href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-knowledge.md"
  click a-workflows href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-workflows.md"
  click a-imported-deals href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-imported-deals.md"
  click a-property href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-property.md"
  click a-offers href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-offers.md"
  click a-leads href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-leads.md"
  click a-home-calendar href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-home-calendar.md"
  click a-doc href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-doc.md"
  click a-users-jobs href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-users-jobs.md"
```

### Clients

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  a-clients["Clients"]
  a-vendors-territories["Vendors and territories"]
  a-clients ---|1| a-vendors-territories
  a-knowledge["Knowledge"]
  a-clients ---|1| a-knowledge
  a-marketing-review["Marketing review"]
  a-clients ---|1| a-marketing-review
  a-users-jobs["Users and jobs"]
  a-clients ---|26| a-users-jobs
  click a-clients href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-clients.md"
  click a-vendors-territories href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-vendors-territories.md"
  click a-knowledge href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-knowledge.md"
  click a-marketing-review href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-marketing-review.md"
  click a-users-jobs href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-users-jobs.md"
```

### Vendors and territories

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  a-vendors-territories["Vendors and territories"]
  a-deals["Deals"]
  a-vendors-territories ---|3| a-deals
  a-knowledge["Knowledge"]
  a-vendors-territories ---|3| a-knowledge
  a-property["Property"]
  a-vendors-territories ---|2| a-property
  a-home-calendar["Home and calendar"]
  a-vendors-territories ---|1| a-home-calendar
  a-marketing-review["Marketing review"]
  a-vendors-territories ---|1| a-marketing-review
  a-territory-radar["Territory Radar"]
  a-vendors-territories ---|1| a-territory-radar
  a-users-jobs["Users and jobs"]
  a-vendors-territories ---|39| a-users-jobs
  click a-vendors-territories href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-vendors-territories.md"
  click a-deals href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-deals.md"
  click a-knowledge href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-knowledge.md"
  click a-property href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-property.md"
  click a-home-calendar href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-home-calendar.md"
  click a-marketing-review href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-marketing-review.md"
  click a-territory-radar href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-territory-radar.md"
  click a-users-jobs href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-users-jobs.md"
```

### Deals

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  a-deals["Deals"]
  a-knowledge["Knowledge"]
  a-deals ---|6| a-knowledge
  a-workflows["Workflows"]
  a-deals ---|7| a-workflows
  a-imported-deals["Imported deals"]
  a-deals ---|9| a-imported-deals
  a-property["Property"]
  a-deals ---|3| a-property
  a-leases["Leases"]
  a-deals ---|4| a-leases
  a-offers["Offers"]
  a-deals ---|8| a-offers
  a-commissions["Commissions"]
  a-deals ---|1| a-commissions
  a-documents["Documents"]
  a-deals ---|2| a-documents
  a-leads["Leads"]
  a-deals ---|2| a-leads
  a-activity["Activity"]
  a-deals ---|6| a-activity
  a-home-calendar["Home and calendar"]
  a-deals ---|5| a-home-calendar
  a-doc["Doc"]
  a-deals ---|7| a-doc
  a-weekly-call["Weekly call"]
  a-deals ---|2| a-weekly-call
  a-invoices["Invoices"]
  a-deals ---|5| a-invoices
  a-tours["Tours"]
  a-deals ---|1| a-tours
  a-website["Client websites"]
  a-deals ---|1| a-website
  a-client-portal["Client portal"]
  a-deals ---|10| a-client-portal
  a-users-jobs["Users and jobs"]
  a-deals ---|40| a-users-jobs
  a-changes-preferences["Changes and preferences"]
  a-deals ---|1| a-changes-preferences
  click a-deals href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-deals.md"
  click a-knowledge href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-knowledge.md"
  click a-workflows href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-workflows.md"
  click a-imported-deals href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-imported-deals.md"
  click a-property href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-property.md"
  click a-leases href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-leases.md"
  click a-offers href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-offers.md"
  click a-commissions href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-commissions.md"
  click a-documents href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-documents.md"
  click a-leads href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-leads.md"
  click a-activity href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-activity.md"
  click a-home-calendar href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-home-calendar.md"
  click a-doc href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-doc.md"
  click a-weekly-call href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-weekly-call.md"
  click a-invoices href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-invoices.md"
  click a-tours href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-tours.md"
  click a-website href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-website.md"
  click a-client-portal href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-client-portal.md"
  click a-users-jobs href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-users-jobs.md"
  click a-changes-preferences href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-changes-preferences.md"
```

### Knowledge

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  a-knowledge["Knowledge"]
  a-workflows["Workflows"]
  a-knowledge ---|7| a-workflows
  a-documents["Documents"]
  a-knowledge ---|1| a-documents
  a-activity["Activity"]
  a-knowledge ---|1| a-activity
  a-home-calendar["Home and calendar"]
  a-knowledge ---|1| a-home-calendar
  a-doc["Doc"]
  a-knowledge ---|2| a-doc
  a-marketing-review["Marketing review"]
  a-knowledge ---|2| a-marketing-review
  a-users-jobs["Users and jobs"]
  a-knowledge ---|38| a-users-jobs
  a-changes-preferences["Changes and preferences"]
  a-knowledge ---|1| a-changes-preferences
  click a-knowledge href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-knowledge.md"
  click a-workflows href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-workflows.md"
  click a-documents href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-documents.md"
  click a-activity href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-activity.md"
  click a-home-calendar href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-home-calendar.md"
  click a-doc href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-doc.md"
  click a-marketing-review href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-marketing-review.md"
  click a-users-jobs href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-users-jobs.md"
  click a-changes-preferences href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-changes-preferences.md"
```

### Workflows

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  a-workflows["Workflows"]
  a-offers["Offers"]
  a-workflows ---|1| a-offers
  a-email["Email"]
  a-workflows ---|1| a-email
  a-activity["Activity"]
  a-workflows ---|1| a-activity
  a-doc["Doc"]
  a-workflows ---|2| a-doc
  a-users-jobs["Users and jobs"]
  a-workflows ---|20| a-users-jobs
  click a-workflows href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-workflows.md"
  click a-offers href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-offers.md"
  click a-email href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-email.md"
  click a-activity href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-activity.md"
  click a-doc href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-doc.md"
  click a-users-jobs href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-users-jobs.md"
```

### Imported deals

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  a-imported-deals["Imported deals"]
  a-users-jobs["Users and jobs"]
  a-imported-deals ---|15| a-users-jobs
  click a-imported-deals href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-imported-deals.md"
  click a-users-jobs href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-users-jobs.md"
```

### Property

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  a-property["Property"]
  a-leases["Leases"]
  a-property ---|3| a-leases
  a-offers["Offers"]
  a-property ---|2| a-offers
  a-activity["Activity"]
  a-property ---|2| a-activity
  a-home-calendar["Home and calendar"]
  a-property ---|1| a-home-calendar
  a-marketing-posts["Marketing posts"]
  a-property ---|1| a-marketing-posts
  a-marketing-review["Marketing review"]
  a-property ---|1| a-marketing-review
  a-tours["Tours"]
  a-property ---|1| a-tours
  a-website["Client websites"]
  a-property ---|1| a-website
  a-client-portal["Client portal"]
  a-property ---|1| a-client-portal
  a-users-jobs["Users and jobs"]
  a-property ---|18| a-users-jobs
  click a-property href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-property.md"
  click a-leases href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-leases.md"
  click a-offers href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-offers.md"
  click a-activity href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-activity.md"
  click a-home-calendar href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-home-calendar.md"
  click a-marketing-posts href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-marketing-posts.md"
  click a-marketing-review href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-marketing-review.md"
  click a-tours href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-tours.md"
  click a-website href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-website.md"
  click a-client-portal href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-client-portal.md"
  click a-users-jobs href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-users-jobs.md"
```

### Leases

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  a-leases["Leases"]
  a-offers["Offers"]
  a-leases ---|2| a-offers
  a-documents["Documents"]
  a-leases ---|3| a-documents
  a-home-calendar["Home and calendar"]
  a-leases ---|1| a-home-calendar
  a-users-jobs["Users and jobs"]
  a-leases ---|17| a-users-jobs
  click a-leases href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-leases.md"
  click a-offers href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-offers.md"
  click a-documents href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-documents.md"
  click a-home-calendar href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-home-calendar.md"
  click a-users-jobs href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-users-jobs.md"
```

### Offers

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  a-offers["Offers"]
  a-documents["Documents"]
  a-offers ---|1| a-documents
  a-email["Email"]
  a-offers ---|1| a-email
  a-leads["Leads"]
  a-offers ---|1| a-leads
  a-activity["Activity"]
  a-offers ---|7| a-activity
  a-home-calendar["Home and calendar"]
  a-offers ---|2| a-home-calendar
  a-doc["Doc"]
  a-offers ---|1| a-doc
  a-tours["Tours"]
  a-offers ---|1| a-tours
  a-users-jobs["Users and jobs"]
  a-offers ---|17| a-users-jobs
  click a-offers href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-offers.md"
  click a-documents href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-documents.md"
  click a-email href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-email.md"
  click a-leads href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-leads.md"
  click a-activity href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-activity.md"
  click a-home-calendar href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-home-calendar.md"
  click a-doc href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-doc.md"
  click a-tours href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-tours.md"
  click a-users-jobs href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-users-jobs.md"
```

### Commissions

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  a-commissions["Commissions"]
  a-invoices["Invoices"]
  a-commissions ---|3| a-invoices
  a-users-jobs["Users and jobs"]
  a-commissions ---|18| a-users-jobs
  click a-commissions href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-commissions.md"
  click a-invoices href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-invoices.md"
  click a-users-jobs href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-users-jobs.md"
```

### Documents

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  a-documents["Documents"]
  a-email["Email"]
  a-documents ---|2| a-email
  a-activity["Activity"]
  a-documents ---|3| a-activity
  a-marketing-posts["Marketing posts"]
  a-documents ---|1| a-marketing-posts
  a-marketing-categories["Marketing categories"]
  a-documents ---|1| a-marketing-categories
  a-marketing-review["Marketing review"]
  a-documents ---|2| a-marketing-review
  a-client-portal["Client portal"]
  a-documents ---|1| a-client-portal
  a-users-jobs["Users and jobs"]
  a-documents ---|16| a-users-jobs
  click a-documents href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-documents.md"
  click a-email href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-email.md"
  click a-activity href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-activity.md"
  click a-marketing-posts href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-marketing-posts.md"
  click a-marketing-categories href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-marketing-categories.md"
  click a-marketing-review href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-marketing-review.md"
  click a-client-portal href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-client-portal.md"
  click a-users-jobs href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-users-jobs.md"
```

### Email

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  a-email["Email"]
  a-leads["Leads"]
  a-email ---|1| a-leads
  a-activity["Activity"]
  a-email ---|1| a-activity
  a-home-calendar["Home and calendar"]
  a-email ---|1| a-home-calendar
  a-doc["Doc"]
  a-email ---|7| a-doc
  a-users-jobs["Users and jobs"]
  a-email ---|23| a-users-jobs
  click a-email href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-email.md"
  click a-leads href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-leads.md"
  click a-activity href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-activity.md"
  click a-home-calendar href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-home-calendar.md"
  click a-doc href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-doc.md"
  click a-users-jobs href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-users-jobs.md"
```

### Leads

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  a-leads["Leads"]
  a-activity["Activity"]
  a-leads ---|4| a-activity
  a-users-jobs["Users and jobs"]
  a-leads ---|42| a-users-jobs
  click a-leads href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-leads.md"
  click a-activity href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-activity.md"
  click a-users-jobs href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-users-jobs.md"
```

### Activity

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  a-activity["Activity"]
  a-home-calendar["Home and calendar"]
  a-activity ---|12| a-home-calendar
  a-doc["Doc"]
  a-activity ---|3| a-doc
  a-weekly-call["Weekly call"]
  a-activity ---|1| a-weekly-call
  a-tours["Tours"]
  a-activity ---|2| a-tours
  a-client-portal["Client portal"]
  a-activity ---|2| a-client-portal
  a-users-jobs["Users and jobs"]
  a-activity ---|16| a-users-jobs
  click a-activity href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-activity.md"
  click a-home-calendar href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-home-calendar.md"
  click a-doc href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-doc.md"
  click a-weekly-call href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-weekly-call.md"
  click a-tours href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-tours.md"
  click a-client-portal href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-client-portal.md"
  click a-users-jobs href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-users-jobs.md"
```

### Home and calendar

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  a-home-calendar["Home and calendar"]
  a-doc["Doc"]
  a-home-calendar ---|3| a-doc
  a-users-jobs["Users and jobs"]
  a-home-calendar ---|35| a-users-jobs
  a-changes-preferences["Changes and preferences"]
  a-home-calendar ---|3| a-changes-preferences
  click a-home-calendar href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-home-calendar.md"
  click a-doc href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-doc.md"
  click a-users-jobs href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-users-jobs.md"
  click a-changes-preferences href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-changes-preferences.md"
```

### Doc

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  a-doc["Doc"]
  a-weekly-call["Weekly call"]
  a-doc ---|3| a-weekly-call
  a-users-jobs["Users and jobs"]
  a-doc ---|27| a-users-jobs
  a-changes-preferences["Changes and preferences"]
  a-doc ---|5| a-changes-preferences
  a-ontology["Ontology"]
  a-doc ---|1| a-ontology
  click a-doc href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-doc.md"
  click a-weekly-call href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-weekly-call.md"
  click a-users-jobs href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-users-jobs.md"
  click a-changes-preferences href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-changes-preferences.md"
  click a-ontology href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-ontology.md"
```

### Weekly call

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  a-weekly-call["Weekly call"]
  a-users-jobs["Users and jobs"]
  a-weekly-call ---|4| a-users-jobs
  click a-weekly-call href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-weekly-call.md"
  click a-users-jobs href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-users-jobs.md"
```

### Invoices

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  a-invoices["Invoices"]
  a-users-jobs["Users and jobs"]
  a-invoices ---|12| a-users-jobs
  a-changes-preferences["Changes and preferences"]
  a-invoices ---|1| a-changes-preferences
  click a-invoices href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-invoices.md"
  click a-users-jobs href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-users-jobs.md"
  click a-changes-preferences href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-changes-preferences.md"
```

### Marketing posts

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  a-marketing-posts["Marketing posts"]
  a-paid-ads["Paid ads"]
  a-marketing-posts ---|1| a-paid-ads
  a-marketing-categories["Marketing categories"]
  a-marketing-posts ---|3| a-marketing-categories
  a-marketing-review["Marketing review"]
  a-marketing-posts ---|5| a-marketing-review
  a-social-accounts["Social accounts"]
  a-marketing-posts ---|1| a-social-accounts
  a-users-jobs["Users and jobs"]
  a-marketing-posts ---|6| a-users-jobs
  click a-marketing-posts href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-marketing-posts.md"
  click a-paid-ads href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-paid-ads.md"
  click a-marketing-categories href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-marketing-categories.md"
  click a-marketing-review href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-marketing-review.md"
  click a-social-accounts href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-social-accounts.md"
  click a-users-jobs href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-users-jobs.md"
```

### Paid ads

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  a-paid-ads["Paid ads"]
  a-marketing-review["Marketing review"]
  a-paid-ads ---|2| a-marketing-review
  a-users-jobs["Users and jobs"]
  a-paid-ads ---|4| a-users-jobs
  click a-paid-ads href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-paid-ads.md"
  click a-marketing-review href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-marketing-review.md"
  click a-users-jobs href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-users-jobs.md"
```

### Marketing categories

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  a-marketing-categories["Marketing categories"]
  a-marketing-review["Marketing review"]
  a-marketing-categories ---|2| a-marketing-review
  a-users-jobs["Users and jobs"]
  a-marketing-categories ---|6| a-users-jobs
  click a-marketing-categories href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-marketing-categories.md"
  click a-marketing-review href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-marketing-review.md"
  click a-users-jobs href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-users-jobs.md"
```

### Marketing review

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  a-marketing-review["Marketing review"]
  a-users-jobs["Users and jobs"]
  a-marketing-review ---|12| a-users-jobs
  click a-marketing-review href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-marketing-review.md"
  click a-users-jobs href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-users-jobs.md"
```

### Social accounts

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  a-social-accounts["Social accounts"]
  a-users-jobs["Users and jobs"]
  a-social-accounts ---|5| a-users-jobs
  click a-social-accounts href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-social-accounts.md"
  click a-users-jobs href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-users-jobs.md"
```

### Tours

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  a-tours["Tours"]
  a-client-portal["Client portal"]
  a-tours ---|1| a-client-portal
  a-users-jobs["Users and jobs"]
  a-tours ---|6| a-users-jobs
  click a-tours href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-tours.md"
  click a-client-portal href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-client-portal.md"
  click a-users-jobs href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-users-jobs.md"
```

### Client websites

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  a-website["Client websites"]
  a-client-portal["Client portal"]
  a-website ---|3| a-client-portal
  a-users-jobs["Users and jobs"]
  a-website ---|4| a-users-jobs
  click a-website href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-website.md"
  click a-client-portal href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-client-portal.md"
  click a-users-jobs href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-users-jobs.md"
```

### Client portal

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  a-client-portal["Client portal"]
  a-users-jobs["Users and jobs"]
  a-client-portal ---|7| a-users-jobs
  click a-client-portal href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-client-portal.md"
  click a-users-jobs href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-users-jobs.md"
```

### Territory Radar

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  a-territory-radar["Territory Radar"]
  a-users-jobs["Users and jobs"]
  a-territory-radar ---|2| a-users-jobs
  click a-territory-radar href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-territory-radar.md"
  click a-users-jobs href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-users-jobs.md"
```

### Users and jobs

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  a-users-jobs["Users and jobs"]
  a-changes-preferences["Changes and preferences"]
  a-users-jobs ---|17| a-changes-preferences
  a-ontology["Ontology"]
  a-users-jobs ---|5| a-ontology
  click a-users-jobs href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-users-jobs.md"
  click a-changes-preferences href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-changes-preferences.md"
  click a-ontology href "https://github.com/DoctorCRE/doctorcre-engine/blob/main/docs/database/tables/viewpoint-ontology.md"
```

<!-- End master drawing -->

Select a box to open its drawing on the main branch, or use the [area and table index](tables/README.md) to browse this version. Each area page lists the linking columns in its Foreign keys table. For columns, cross-area references, and constraints, open a table page or see [the schema](../../schema/next.sql).

## Regenerate

Install Node.js and Docker, start the Docker daemon, and run `npm ci`. From the repository root, run:

```sh
./docs/database/generate.sh
```

The command loads the schema into a disposable PostgreSQL 18 container. The pinned tbls image writes the table pages and exports the schema for the Mermaid drawings. The command stops the database container on exit.

Assign each new table to one area in [.tbls.yml](.tbls.yml). Rerun the command after schema changes and commit the generated pages. Split an area if its drawing becomes difficult to read.
