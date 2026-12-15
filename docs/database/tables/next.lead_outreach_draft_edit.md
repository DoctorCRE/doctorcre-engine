# next.lead_outreach_draft_edit

## Columns

| Name                | Type                     | Default | Nullable | Children | Parents                                                           | Comment |
| ------------------- | ------------------------ | ------- | -------- | -------- | ----------------------------------------------------------------- | ------- |
| body                | text                     |         | false    |          |                                                                   |         |
| changed_at          | timestamp with time zone |         | false    |          |                                                                   |         |
| changed_by_job      | text                     |         | true     |          | [next.job](next.job.md)                                           |         |
| changed_by_user_id  | uuid                     |         | true     |          | [next.app_user](next.app_user.md)                                 |         |
| changed_for_user_id | uuid                     |         | true     |          | [next.app_user](next.app_user.md)                                 |         |
| enrollment_id       | uuid                     |         | false    |          | [next.lead_sequence_enrollment](next.lead_sequence_enrollment.md) |         |
| step_order          | integer                  |         | false    |          |                                                                   |         |
| subject             | text                     |         | false    |          |                                                                   |         |

## Viewpoints

| Name                        | Definition                                                                  |
| --------------------------- | --------------------------------------------------------------------------- |
| [Leads](viewpoint-leads.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                                | Type        | Definition                                                                                                                           |
| --------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| lead_outreach_draft_edit_body_check                 | CHECK       | CHECK ((body ~ '\S'::text))                                                                                                          |
| lead_outreach_draft_edit_body_not_null              | n           | NOT NULL body                                                                                                                        |
| lead_outreach_draft_edit_changed_at_not_null        | n           | NOT NULL changed_at                                                                                                                  |
| lead_outreach_draft_edit_changed_by_a_user_or_a_job | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL)))) |
| lead_outreach_draft_edit_changed_by_job_fkey        | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                    |
| lead_outreach_draft_edit_changed_by_user_id_fkey    | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                             |
| lead_outreach_draft_edit_changed_for_user_id_fkey   | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                            |
| lead_outreach_draft_edit_enrollment_id_fkey         | FOREIGN KEY | FOREIGN KEY (enrollment_id) REFERENCES lead_sequence_enrollment(id) ON DELETE CASCADE                                                |
| lead_outreach_draft_edit_enrollment_id_not_null     | n           | NOT NULL enrollment_id                                                                                                               |
| lead_outreach_draft_edit_pkey                       | PRIMARY KEY | PRIMARY KEY (enrollment_id, step_order)                                                                                              |
| lead_outreach_draft_edit_step_order_check           | CHECK       | CHECK ((step_order > 0))                                                                                                             |
| lead_outreach_draft_edit_step_order_not_null        | n           | NOT NULL step_order                                                                                                                  |
| lead_outreach_draft_edit_subject_check              | CHECK       | CHECK (((subject ~ '\S'::text) AND (subject !~ '[\r\n]'::text)))                                                                     |
| lead_outreach_draft_edit_subject_not_null           | n           | NOT NULL subject                                                                                                                     |

## Indexes

| Name                          | Definition                                                                                                                 |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| lead_outreach_draft_edit_pkey | CREATE UNIQUE INDEX lead_outreach_draft_edit_pkey ON next.lead_outreach_draft_edit USING btree (enrollment_id, step_order) |

## Triggers

| Name          | Definition                                                                                                                                                                |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| record_change | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.lead_outreach_draft_edit FOR EACH ROW EXECUTE FUNCTION record_change('enrollment_id', 'step_order') |
| stamp_change  | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.lead_outreach_draft_edit FOR EACH ROW EXECUTE FUNCTION stamp_change()                                         |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
