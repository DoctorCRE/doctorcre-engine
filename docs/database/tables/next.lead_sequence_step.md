# next.lead_sequence_step

## Columns

| Name                | Type                     | Default           | Nullable | Children | Parents                                     | Comment |
| ------------------- | ------------------------ | ----------------- | -------- | -------- | ------------------------------------------- | ------- |
| body_template       | text                     |                   | false    |          |                                             |         |
| changed_at          | timestamp with time zone |                   | false    |          |                                             |         |
| changed_by_job      | text                     |                   | true     |          | [next.job](next.job.md)                     |         |
| changed_by_user_id  | uuid                     |                   | true     |          | [next.app_user](next.app_user.md)           |         |
| changed_for_user_id | uuid                     |                   | true     |          | [next.app_user](next.app_user.md)           |         |
| delay_days          | integer                  |                   | false    |          |                                             |         |
| id                  | uuid                     | gen_random_uuid() | false    |          |                                             |         |
| offer_label         | text                     |                   | false    |          |                                             |         |
| sequence_id         | uuid                     |                   | false    |          | [next.lead_sequence](next.lead_sequence.md) |         |
| step_order          | integer                  |                   | false    |          |                                             |         |
| subject_template    | text                     |                   | false    |          |                                             |         |

## Viewpoints

| Name                        | Definition                                                                  |
| --------------------------- | --------------------------------------------------------------------------- |
| [Leads](viewpoint-leads.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                          | Type        | Definition                                                                                                                           |
| --------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| lead_sequence_step_body_template_check        | CHECK       | CHECK ((body_template ~ '\S'::text))                                                                                                 |
| lead_sequence_step_body_template_not_null     | n           | NOT NULL body_template                                                                                                               |
| lead_sequence_step_changed_at_not_null        | n           | NOT NULL changed_at                                                                                                                  |
| lead_sequence_step_changed_by_a_user_or_a_job | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL)))) |
| lead_sequence_step_changed_by_job_fkey        | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                    |
| lead_sequence_step_changed_by_user_id_fkey    | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                             |
| lead_sequence_step_changed_for_user_id_fkey   | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                            |
| lead_sequence_step_delay_days_check           | CHECK       | CHECK ((delay_days >= 0))                                                                                                            |
| lead_sequence_step_delay_days_not_null        | n           | NOT NULL delay_days                                                                                                                  |
| lead_sequence_step_id_not_null                | n           | NOT NULL id                                                                                                                          |
| lead_sequence_step_offer_label_check          | CHECK       | CHECK ((offer_label ~ '\S'::text))                                                                                                   |
| lead_sequence_step_offer_label_not_null       | n           | NOT NULL offer_label                                                                                                                 |
| lead_sequence_step_pkey                       | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                     |
| lead_sequence_step_sequence_id_fkey           | FOREIGN KEY | FOREIGN KEY (sequence_id) REFERENCES lead_sequence(id)                                                                               |
| lead_sequence_step_sequence_id_not_null       | n           | NOT NULL sequence_id                                                                                                                 |
| lead_sequence_step_sequence_id_step_order_key | UNIQUE      | UNIQUE (sequence_id, step_order)                                                                                                     |
| lead_sequence_step_step_order_check           | CHECK       | CHECK ((step_order > 0))                                                                                                             |
| lead_sequence_step_step_order_not_null        | n           | NOT NULL step_order                                                                                                                  |
| lead_sequence_step_subject_template_check     | CHECK       | CHECK (((subject_template ~ '\S'::text) AND (subject_template !~ '[\r\n]'::text)))                                                   |
| lead_sequence_step_subject_template_not_null  | n           | NOT NULL subject_template                                                                                                            |

## Indexes

| Name                                          | Definition                                                                                                                         |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| lead_sequence_step_pkey                       | CREATE UNIQUE INDEX lead_sequence_step_pkey ON next.lead_sequence_step USING btree (id)                                            |
| lead_sequence_step_sequence_id_step_order_key | CREATE UNIQUE INDEX lead_sequence_step_sequence_id_step_order_key ON next.lead_sequence_step USING btree (sequence_id, step_order) |

## Triggers

| Name          | Definition                                                                                                                                 |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| record_change | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.lead_sequence_step FOR EACH ROW EXECUTE FUNCTION record_change('id') |
| stamp_change  | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.lead_sequence_step FOR EACH ROW EXECUTE FUNCTION stamp_change()                |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
