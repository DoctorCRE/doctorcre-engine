# Leads

Each line shows a connection. The foreign keys below name the exact columns.

### Candidate

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Candidate"]
  n0["Candidate signal"]
  center --- n0
  n1["Lead sequence enrollment"]
  center --- n1
  n2["Lead walkin log"]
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

### Candidate email check

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Candidate email check"]
```

### Candidate signal

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Candidate signal"]
  n0["Candidate"]
  center --- n0
  n1["Lead radar source"]
  center --- n1
```

### Lead contact draft

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Lead contact draft"]
  n0["People (area)"]
  center --- n0
  n1["Relationships (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Lead email attention

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Lead email attention"]
  n0["Lead email source"]
  center --- n0
  n1["People (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Lead email evidence

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Lead email evidence"]
  n0["Users and jobs (area)"]
  center --- n0
```

### Lead email source

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Lead email source"]
  n0["Activity (area)"]
  center --- n0
  n1["Email (area)"]
  center --- n1
  n2["Lead email attention"]
  center --- n2
  n3["People (area)"]
  center --- n3
  n4["Relationships (area)"]
  center --- n4
```

### Lead lane

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Lead lane"]
  n0["Relationships (area)"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Lead outreach control

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Lead outreach control"]
  n0["Users and jobs (area)"]
  center --- n0
```

### Lead outreach draft edit

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Lead outreach draft edit"]
  n0["Lead sequence enrollment"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Lead opportunity review

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Lead opportunity review"]
  n0["Activity (area)"]
  center --- n0
  n1["Lead outreach send"]
  center --- n1
  n2["People (area)"]
  center --- n2
  n3["Users and jobs (area)"]
  center --- n3
```

### Lead outreach send

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Lead outreach send"]
  n0["Lead opportunity review"]
  center --- n0
  n1["Lead sequence enrollment"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Lead radar run

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Lead radar run"]
  n0["Lead radar source"]
  center --- n0
```

### Lead radar source

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Lead radar source"]
  n0["Candidate signal"]
  center --- n0
  n1["Lead radar run"]
  center --- n1
```

### Lead sequence

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Lead sequence"]
  n0["Lead sequence enrollment"]
  center --- n0
  n1["Lead sequence step"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

### Lead sequence enrollment

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Lead sequence enrollment"]
  n0["Candidate"]
  center --- n0
  n1["Lead outreach draft edit"]
  center --- n1
  n2["Lead outreach send"]
  center --- n2
  n3["Lead sequence"]
  center --- n3
  n4["People (area)"]
  center --- n4
  n5["Users and jobs (area)"]
  center --- n5
```

### Lead sequence step

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Lead sequence step"]
  n0["Lead sequence"]
  center --- n0
  n1["Users and jobs (area)"]
  center --- n1
```

### Lead source sender

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Lead source sender"]
```

### Lead stage move

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Lead stage move"]
  n0["Activity (area)"]
  center --- n0
  n1["Deals (area)"]
  center --- n1
  n2["People (area)"]
  center --- n2
  n3["Relationships (area)"]
  center --- n3
  n4["Users and jobs (area)"]
  center --- n4
```

### Lead walkin log

```mermaid
---
config:
  layout: elk
  flowchart:
    htmlLabels: false
---
flowchart LR
  center["Lead walkin log"]
  n0["Candidate"]
  center --- n0
  n1["People (area)"]
  center --- n1
  n2["Users and jobs (area)"]
  center --- n2
```

## Foreign keys

| From table and columns                                                      | To table and columns                          |
| --------------------------------------------------------------------------- | --------------------------------------------- |
| candidate (`changed_by_user_id`)                                            | app_user (`id`)                               |
| candidate (`changed_for_user_id`)                                           | app_user (`id`)                               |
| candidate (`changed_by_job`)                                                | job (`slug`)                                  |
| candidate (`promoted_party_id`)                                             | party (`id`)                                  |
| candidate (`promoted_party_id`, `lead_role`)                                | party_role (`party_id`, `role`)               |
| candidate_signal (`candidate_id`)                                           | candidate (`id`)                              |
| candidate_signal (`source_id`)                                              | lead_radar_source (`id`)                      |
| lead_contact_draft (`changed_by_user_id`)                                   | app_user (`id`)                               |
| lead_contact_draft (`changed_for_user_id`)                                  | app_user (`id`)                               |
| lead_contact_draft (`owner_user_id`)                                        | app_user (`id`)                               |
| lead_contact_draft (`changed_by_job`)                                       | job (`slug`)                                  |
| lead_contact_draft (`party_id`)                                             | party (`id`)                                  |
| lead_contact_draft (`party_id`, `role`)                                     | party_role (`party_id`, `role`)               |
| lead_email_attention (`acknowledged_by_user_id`, `acknowledger_is_partner`) | app_user (`id`, `is_account_partner`)         |
| lead_email_attention (`activity_id`, `party_id`)                            | lead_email_source (`activity_id`, `party_id`) |
| lead_email_attention (`party_id`)                                           | party (`id`)                                  |
| lead_email_evidence (`mailbox_user_id`)                                     | app_user (`id`)                               |
| lead_email_source (`activity_id`, `party_id`)                               | activity_about (`activity_id`, `party_id`)    |
| lead_email_source (`activity_id`, `mailbox_user_id`)                        | email_mailbox (`activity_id`, `user_id`)      |
| lead_email_source (`party_id`)                                              | party (`id`)                                  |
| lead_email_source (`party_id`, `lead_role`)                                 | party_role (`party_id`, `role`)               |
| lead_lane (`changed_by_user_id`)                                            | app_user (`id`)                               |
| lead_lane (`changed_for_user_id`)                                           | app_user (`id`)                               |
| lead_lane (`changed_by_job`)                                                | job (`slug`)                                  |
| lead_opportunity_review (`qualification_activity_id`)                       | activity (`id`)                               |
| lead_opportunity_review (`reviewer_id`, `reviewer_is_partner`)              | app_user (`id`, `is_account_partner`)         |
| lead_opportunity_review (`delivered_send_id`)                               | lead_outreach_send (`id`)                     |
| lead_opportunity_review (`party_id`)                                        | party (`id`)                                  |
| lead_outreach_control (`changed_by_user_id`)                                | app_user (`id`)                               |
| lead_outreach_control (`changed_for_user_id`)                               | app_user (`id`)                               |
| lead_outreach_control (`owner_user_id`)                                     | app_user (`id`)                               |
| lead_outreach_control (`changed_by_job`)                                    | job (`slug`)                                  |
| lead_outreach_draft_edit (`changed_by_user_id`)                             | app_user (`id`)                               |
| lead_outreach_draft_edit (`changed_for_user_id`)                            | app_user (`id`)                               |
| lead_outreach_draft_edit (`changed_by_job`)                                 | job (`slug`)                                  |
| lead_outreach_draft_edit (`enrollment_id`)                                  | lead_sequence_enrollment (`id`)               |
| lead_outreach_send (`changed_by_user_id`)                                   | app_user (`id`)                               |
| lead_outreach_send (`changed_for_user_id`)                                  | app_user (`id`)                               |
| lead_outreach_send (`owner_user_id`)                                        | app_user (`id`)                               |
| lead_outreach_send (`changed_by_job`)                                       | job (`slug`)                                  |
| lead_outreach_send (`enrollment_id`)                                        | lead_sequence_enrollment (`id`)               |
| lead_radar_run (`source_id`)                                                | lead_radar_source (`id`)                      |
| lead_radar_source (`last_run_id`)                                           | lead_radar_run (`id`)                         |
| lead_sequence (`changed_by_user_id`)                                        | app_user (`id`)                               |
| lead_sequence (`changed_for_user_id`)                                       | app_user (`id`)                               |
| lead_sequence (`changed_by_job`)                                            | job (`slug`)                                  |
| lead_sequence_enrollment (`approved_by_user_id`)                            | app_user (`id`)                               |
| lead_sequence_enrollment (`changed_by_user_id`)                             | app_user (`id`)                               |
| lead_sequence_enrollment (`changed_for_user_id`)                            | app_user (`id`)                               |
| lead_sequence_enrollment (`owner_user_id`)                                  | app_user (`id`)                               |
| lead_sequence_enrollment (`candidate_id`)                                   | candidate (`id`)                              |
| lead_sequence_enrollment (`changed_by_job`)                                 | job (`slug`)                                  |
| lead_sequence_enrollment (`sequence_id`)                                    | lead_sequence (`id`)                          |
| lead_sequence_enrollment (`party_id`)                                       | party (`id`)                                  |
| lead_sequence_step (`changed_by_user_id`)                                   | app_user (`id`)                               |
| lead_sequence_step (`changed_for_user_id`)                                  | app_user (`id`)                               |
| lead_sequence_step (`changed_by_job`)                                       | job (`slug`)                                  |
| lead_sequence_step (`sequence_id`)                                          | lead_sequence (`id`)                          |
| lead_stage_move (`activity_id`)                                             | activity (`id`)                               |
| lead_stage_move (`activity_id`, `party_id`)                                 | activity_about (`activity_id`, `party_id`)    |
| lead_stage_move (`changed_by_user_id`)                                      | app_user (`id`)                               |
| lead_stage_move (`changed_for_user_id`)                                     | app_user (`id`)                               |
| lead_stage_move (`changed_by_job`)                                          | job (`slug`)                                  |
| lead_stage_move (`party_id`)                                                | party (`id`)                                  |
| lead_stage_move (`party_id`, `role`)                                        | party_role (`party_id`, `role`)               |
| lead_stage_move (`role`, `from_stage`)                                      | stage (`role`, `slug`)                        |
| lead_stage_move (`role`, `to_stage`)                                        | stage (`role`, `slug`)                        |
| lead_walkin_log (`changed_by_user_id`)                                      | app_user (`id`)                               |
| lead_walkin_log (`changed_for_user_id`)                                     | app_user (`id`)                               |
| lead_walkin_log (`owner_user_id`)                                           | app_user (`id`)                               |
| lead_walkin_log (`candidate_id`)                                            | candidate (`id`)                              |
| lead_walkin_log (`changed_by_job`)                                          | job (`slug`)                                  |
| lead_walkin_log (`party_id`)                                                | party (`id`)                                  |
| party_role (`lane`)                                                         | lead_lane (`slug`)                            |
| proposal (`candidate_id`)                                                   | candidate (`id`)                              |

## Connects to

Numbers count foreign keys between the two areas.

[Activity](viewpoint-activity.md) (4) · [Deals](viewpoint-deals.md) (2) · [Email](viewpoint-email.md) (1) · [Offers](viewpoint-offers.md) (1) · [People](viewpoint-people.md) (8) · [Relationships](viewpoint-relationships.md) (5) · [Users and jobs](viewpoint-users-jobs.md) (42)

## Tables

- candidate
- candidate_email_check
- candidate_signal
- lead_contact_draft
- lead_email_attention
- lead_email_evidence
- lead_email_source
- lead_lane
- lead_outreach_control
- lead_outreach_draft_edit
- lead_opportunity_review
- lead_outreach_send
- lead_radar_run
- lead_radar_source
- lead_sequence
- lead_sequence_enrollment
- lead_sequence_step
- lead_source_sender
- lead_stage_move
- lead_walkin_log

Lead source sender is standalone intake configuration.
