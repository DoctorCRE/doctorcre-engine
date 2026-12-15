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

| From table and columns                                                                                      | To table and columns                                                       |
| ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| [candidate](next.candidate.md) (`changed_by_user_id`)                                                       | [app_user](next.app_user.md) (`id`)                                        |
| [candidate](next.candidate.md) (`changed_for_user_id`)                                                      | [app_user](next.app_user.md) (`id`)                                        |
| [candidate](next.candidate.md) (`changed_by_job`)                                                           | [job](next.job.md) (`slug`)                                                |
| [candidate](next.candidate.md) (`promoted_party_id`)                                                        | [party](next.party.md) (`id`)                                              |
| [candidate](next.candidate.md) (`promoted_party_id`, `lead_role`)                                           | [party_role](next.party_role.md) (`party_id`, `role`)                      |
| [candidate_signal](next.candidate_signal.md) (`candidate_id`)                                               | [candidate](next.candidate.md) (`id`)                                      |
| [candidate_signal](next.candidate_signal.md) (`source_id`)                                                  | [lead_radar_source](next.lead_radar_source.md) (`id`)                      |
| [lead_contact_draft](next.lead_contact_draft.md) (`changed_by_user_id`)                                     | [app_user](next.app_user.md) (`id`)                                        |
| [lead_contact_draft](next.lead_contact_draft.md) (`changed_for_user_id`)                                    | [app_user](next.app_user.md) (`id`)                                        |
| [lead_contact_draft](next.lead_contact_draft.md) (`owner_user_id`)                                          | [app_user](next.app_user.md) (`id`)                                        |
| [lead_contact_draft](next.lead_contact_draft.md) (`changed_by_job`)                                         | [job](next.job.md) (`slug`)                                                |
| [lead_contact_draft](next.lead_contact_draft.md) (`party_id`)                                               | [party](next.party.md) (`id`)                                              |
| [lead_contact_draft](next.lead_contact_draft.md) (`party_id`, `role`)                                       | [party_role](next.party_role.md) (`party_id`, `role`)                      |
| [lead_email_attention](next.lead_email_attention.md) (`acknowledged_by_user_id`, `acknowledger_is_partner`) | [app_user](next.app_user.md) (`id`, `is_account_partner`)                  |
| [lead_email_attention](next.lead_email_attention.md) (`activity_id`, `party_id`)                            | [lead_email_source](next.lead_email_source.md) (`activity_id`, `party_id`) |
| [lead_email_attention](next.lead_email_attention.md) (`party_id`)                                           | [party](next.party.md) (`id`)                                              |
| [lead_email_evidence](next.lead_email_evidence.md) (`mailbox_user_id`)                                      | [app_user](next.app_user.md) (`id`)                                        |
| [lead_email_source](next.lead_email_source.md) (`activity_id`, `party_id`)                                  | [activity_about](next.activity_about.md) (`activity_id`, `party_id`)       |
| [lead_email_source](next.lead_email_source.md) (`activity_id`, `mailbox_user_id`)                           | [email_mailbox](next.email_mailbox.md) (`activity_id`, `user_id`)          |
| [lead_email_source](next.lead_email_source.md) (`party_id`)                                                 | [party](next.party.md) (`id`)                                              |
| [lead_email_source](next.lead_email_source.md) (`party_id`, `lead_role`)                                    | [party_role](next.party_role.md) (`party_id`, `role`)                      |
| [lead_lane](next.lead_lane.md) (`changed_by_user_id`)                                                       | [app_user](next.app_user.md) (`id`)                                        |
| [lead_lane](next.lead_lane.md) (`changed_for_user_id`)                                                      | [app_user](next.app_user.md) (`id`)                                        |
| [lead_lane](next.lead_lane.md) (`changed_by_job`)                                                           | [job](next.job.md) (`slug`)                                                |
| [lead_opportunity_review](next.lead_opportunity_review.md) (`qualification_activity_id`)                    | [activity](next.activity.md) (`id`)                                        |
| [lead_opportunity_review](next.lead_opportunity_review.md) (`reviewer_id`, `reviewer_is_partner`)           | [app_user](next.app_user.md) (`id`, `is_account_partner`)                  |
| [lead_opportunity_review](next.lead_opportunity_review.md) (`delivered_send_id`)                            | [lead_outreach_send](next.lead_outreach_send.md) (`id`)                    |
| [lead_opportunity_review](next.lead_opportunity_review.md) (`party_id`)                                     | [party](next.party.md) (`id`)                                              |
| [lead_outreach_control](next.lead_outreach_control.md) (`changed_by_user_id`)                               | [app_user](next.app_user.md) (`id`)                                        |
| [lead_outreach_control](next.lead_outreach_control.md) (`changed_for_user_id`)                              | [app_user](next.app_user.md) (`id`)                                        |
| [lead_outreach_control](next.lead_outreach_control.md) (`owner_user_id`)                                    | [app_user](next.app_user.md) (`id`)                                        |
| [lead_outreach_control](next.lead_outreach_control.md) (`changed_by_job`)                                   | [job](next.job.md) (`slug`)                                                |
| [lead_outreach_draft_edit](next.lead_outreach_draft_edit.md) (`changed_by_user_id`)                         | [app_user](next.app_user.md) (`id`)                                        |
| [lead_outreach_draft_edit](next.lead_outreach_draft_edit.md) (`changed_for_user_id`)                        | [app_user](next.app_user.md) (`id`)                                        |
| [lead_outreach_draft_edit](next.lead_outreach_draft_edit.md) (`changed_by_job`)                             | [job](next.job.md) (`slug`)                                                |
| [lead_outreach_draft_edit](next.lead_outreach_draft_edit.md) (`enrollment_id`)                              | [lead_sequence_enrollment](next.lead_sequence_enrollment.md) (`id`)        |
| [lead_outreach_send](next.lead_outreach_send.md) (`changed_by_user_id`)                                     | [app_user](next.app_user.md) (`id`)                                        |
| [lead_outreach_send](next.lead_outreach_send.md) (`changed_for_user_id`)                                    | [app_user](next.app_user.md) (`id`)                                        |
| [lead_outreach_send](next.lead_outreach_send.md) (`owner_user_id`)                                          | [app_user](next.app_user.md) (`id`)                                        |
| [lead_outreach_send](next.lead_outreach_send.md) (`changed_by_job`)                                         | [job](next.job.md) (`slug`)                                                |
| [lead_outreach_send](next.lead_outreach_send.md) (`enrollment_id`)                                          | [lead_sequence_enrollment](next.lead_sequence_enrollment.md) (`id`)        |
| [lead_radar_run](next.lead_radar_run.md) (`source_id`)                                                      | [lead_radar_source](next.lead_radar_source.md) (`id`)                      |
| [lead_radar_source](next.lead_radar_source.md) (`last_run_id`)                                              | [lead_radar_run](next.lead_radar_run.md) (`id`)                            |
| [lead_sequence](next.lead_sequence.md) (`changed_by_user_id`)                                               | [app_user](next.app_user.md) (`id`)                                        |
| [lead_sequence](next.lead_sequence.md) (`changed_for_user_id`)                                              | [app_user](next.app_user.md) (`id`)                                        |
| [lead_sequence](next.lead_sequence.md) (`changed_by_job`)                                                   | [job](next.job.md) (`slug`)                                                |
| [lead_sequence_enrollment](next.lead_sequence_enrollment.md) (`approved_by_user_id`)                        | [app_user](next.app_user.md) (`id`)                                        |
| [lead_sequence_enrollment](next.lead_sequence_enrollment.md) (`changed_by_user_id`)                         | [app_user](next.app_user.md) (`id`)                                        |
| [lead_sequence_enrollment](next.lead_sequence_enrollment.md) (`changed_for_user_id`)                        | [app_user](next.app_user.md) (`id`)                                        |
| [lead_sequence_enrollment](next.lead_sequence_enrollment.md) (`owner_user_id`)                              | [app_user](next.app_user.md) (`id`)                                        |
| [lead_sequence_enrollment](next.lead_sequence_enrollment.md) (`candidate_id`)                               | [candidate](next.candidate.md) (`id`)                                      |
| [lead_sequence_enrollment](next.lead_sequence_enrollment.md) (`changed_by_job`)                             | [job](next.job.md) (`slug`)                                                |
| [lead_sequence_enrollment](next.lead_sequence_enrollment.md) (`sequence_id`)                                | [lead_sequence](next.lead_sequence.md) (`id`)                              |
| [lead_sequence_enrollment](next.lead_sequence_enrollment.md) (`party_id`)                                   | [party](next.party.md) (`id`)                                              |
| [lead_sequence_step](next.lead_sequence_step.md) (`changed_by_user_id`)                                     | [app_user](next.app_user.md) (`id`)                                        |
| [lead_sequence_step](next.lead_sequence_step.md) (`changed_for_user_id`)                                    | [app_user](next.app_user.md) (`id`)                                        |
| [lead_sequence_step](next.lead_sequence_step.md) (`changed_by_job`)                                         | [job](next.job.md) (`slug`)                                                |
| [lead_sequence_step](next.lead_sequence_step.md) (`sequence_id`)                                            | [lead_sequence](next.lead_sequence.md) (`id`)                              |
| [lead_stage_move](next.lead_stage_move.md) (`activity_id`)                                                  | [activity](next.activity.md) (`id`)                                        |
| [lead_stage_move](next.lead_stage_move.md) (`activity_id`, `party_id`)                                      | [activity_about](next.activity_about.md) (`activity_id`, `party_id`)       |
| [lead_stage_move](next.lead_stage_move.md) (`changed_by_user_id`)                                           | [app_user](next.app_user.md) (`id`)                                        |
| [lead_stage_move](next.lead_stage_move.md) (`changed_for_user_id`)                                          | [app_user](next.app_user.md) (`id`)                                        |
| [lead_stage_move](next.lead_stage_move.md) (`changed_by_job`)                                               | [job](next.job.md) (`slug`)                                                |
| [lead_stage_move](next.lead_stage_move.md) (`party_id`)                                                     | [party](next.party.md) (`id`)                                              |
| [lead_stage_move](next.lead_stage_move.md) (`party_id`, `role`)                                             | [party_role](next.party_role.md) (`party_id`, `role`)                      |
| [lead_stage_move](next.lead_stage_move.md) (`role`, `from_stage`)                                           | [stage](next.stage.md) (`role`, `slug`)                                    |
| [lead_stage_move](next.lead_stage_move.md) (`role`, `to_stage`)                                             | [stage](next.stage.md) (`role`, `slug`)                                    |
| [lead_walkin_log](next.lead_walkin_log.md) (`changed_by_user_id`)                                           | [app_user](next.app_user.md) (`id`)                                        |
| [lead_walkin_log](next.lead_walkin_log.md) (`changed_for_user_id`)                                          | [app_user](next.app_user.md) (`id`)                                        |
| [lead_walkin_log](next.lead_walkin_log.md) (`owner_user_id`)                                                | [app_user](next.app_user.md) (`id`)                                        |
| [lead_walkin_log](next.lead_walkin_log.md) (`candidate_id`)                                                 | [candidate](next.candidate.md) (`id`)                                      |
| [lead_walkin_log](next.lead_walkin_log.md) (`changed_by_job`)                                               | [job](next.job.md) (`slug`)                                                |
| [lead_walkin_log](next.lead_walkin_log.md) (`party_id`)                                                     | [party](next.party.md) (`id`)                                              |
| [party_role](next.party_role.md) (`lane`)                                                                   | [lead_lane](next.lead_lane.md) (`slug`)                                    |
| [proposal](next.proposal.md) (`candidate_id`)                                                               | [candidate](next.candidate.md) (`id`)                                      |

## Connects to

Numbers count foreign keys between the two areas.

[Activity](viewpoint-activity.md) (4) · [Deals](viewpoint-deals.md) (2) · [Email](viewpoint-email.md) (1) · [Offers](viewpoint-offers.md) (1) · [People](viewpoint-people.md) (8) · [Relationships](viewpoint-relationships.md) (5) · [Users and jobs](viewpoint-users-jobs.md) (42)

## Tables

- [Candidate](next.candidate.md)
- [Candidate email check](next.candidate_email_check.md)
- [Candidate signal](next.candidate_signal.md)
- [Lead contact draft](next.lead_contact_draft.md)
- [Lead email attention](next.lead_email_attention.md)
- [Lead email evidence](next.lead_email_evidence.md)
- [Lead email source](next.lead_email_source.md)
- [Lead lane](next.lead_lane.md)
- [Lead outreach control](next.lead_outreach_control.md)
- [Lead outreach draft edit](next.lead_outreach_draft_edit.md)
- [Lead opportunity review](next.lead_opportunity_review.md)
- [Lead outreach send](next.lead_outreach_send.md)
- [Lead radar run](next.lead_radar_run.md)
- [Lead radar source](next.lead_radar_source.md)
- [Lead sequence](next.lead_sequence.md)
- [Lead sequence enrollment](next.lead_sequence_enrollment.md)
- [Lead sequence step](next.lead_sequence_step.md)
- [Lead source sender](next.lead_source_sender.md)
- [Lead stage move](next.lead_stage_move.md)
- [Lead walkin log](next.lead_walkin_log.md)

Lead source sender is standalone intake configuration.
