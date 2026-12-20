# next.lead_outreach_send

## Columns

| Name                | Type                     | Default           | Nullable | Children                                                        | Parents                                                           | Comment |
| ------------------- | ------------------------ | ----------------- | -------- | --------------------------------------------------------------- | ----------------------------------------------------------------- | ------- |
| body                | text                     |                   | false    |                                                                 |                                                                   |         |
| body_sha256         | text                     |                   | false    |                                                                 |                                                                   |         |
| changed_at          | timestamp with time zone |                   | false    |                                                                 |                                                                   |         |
| changed_by_job      | text                     |                   | true     |                                                                 | [next.job](next.job.md)                                           |         |
| changed_by_user_id  | uuid                     |                   | true     |                                                                 | [next.app_user](next.app_user.md)                                 |         |
| changed_for_user_id | uuid                     |                   | true     |                                                                 | [next.app_user](next.app_user.md)                                 |         |
| enrollment_id       | uuid                     |                   | false    |                                                                 | [next.lead_sequence_enrollment](next.lead_sequence_enrollment.md) |         |
| failure_reason      | text                     |                   | true     |                                                                 |                                                                   |         |
| id                  | uuid                     | gen_random_uuid() | false    | [next.lead_opportunity_review](next.lead_opportunity_review.md) |                                                                   |         |
| owner_user_id       | uuid                     |                   | false    |                                                                 | [next.app_user](next.app_user.md)                                 |         |
| recipient_email     | text                     |                   | false    |                                                                 |                                                                   |         |
| scheduled_for       | timestamp with time zone |                   | false    |                                                                 |                                                                   |         |
| sent_at             | timestamp with time zone |                   | true     |                                                                 |                                                                   |         |
| sent_item_id        | text                     |                   | true     |                                                                 |                                                                   |         |
| sent_message_id     | text                     |                   | true     |                                                                 |                                                                   |         |
| status              | text                     | 'queued'::text    | false    |                                                                 |                                                                   |         |
| step_order          | integer                  |                   | false    |                                                                 |                                                                   |         |
| subject             | text                     |                   | false    |                                                                 |                                                                   |         |

## Viewpoints

| Name                        | Definition                                                                  |
| --------------------------- | --------------------------------------------------------------------------- |
| [Leads](viewpoint-leads.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                            | Type        | Definition                                                                                                                                                                |
| ----------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| lead_outreach_send_body_check                   | CHECK       | CHECK ((body ~ '\S'::text))                                                                                                                                               |
| lead_outreach_send_body_not_null                | n           | NOT NULL body                                                                                                                                                             |
| lead_outreach_send_body_sha256_check            | CHECK       | CHECK ((body_sha256 ~ '^[0-9a-f]{64}$'::text))                                                                                                                            |
| lead_outreach_send_body_sha256_not_null         | n           | NOT NULL body_sha256                                                                                                                                                      |
| lead_outreach_send_changed_at_not_null          | n           | NOT NULL changed_at                                                                                                                                                       |
| lead_outreach_send_changed_by_a_user_or_a_job   | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL))))                                      |
| lead_outreach_send_changed_by_job_fkey          | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                                                         |
| lead_outreach_send_changed_by_user_id_fkey      | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                                                                  |
| lead_outreach_send_changed_for_user_id_fkey     | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                                                                 |
| lead_outreach_send_enrollment_id_fkey           | FOREIGN KEY | FOREIGN KEY (enrollment_id) REFERENCES lead_sequence_enrollment(id)                                                                                                       |
| lead_outreach_send_enrollment_id_not_null       | n           | NOT NULL enrollment_id                                                                                                                                                    |
| lead_outreach_send_enrollment_id_step_order_key | UNIQUE      | UNIQUE (enrollment_id, step_order)                                                                                                                                        |
| lead_outreach_send_id_not_null                  | n           | NOT NULL id                                                                                                                                                               |
| lead_outreach_send_message_id                   | CHECK       | CHECK (((sent_message_id IS NULL) OR ((sent_at IS NOT NULL) AND (sent_message_id ~ '\S'::text) AND (sent_message_id !~ '^[[:space:]<>]\|[[:space:]<>]$\|[\r\n]'::text)))) |
| lead_outreach_send_owner_user_id_fkey           | FOREIGN KEY | FOREIGN KEY (owner_user_id) REFERENCES app_user(id)                                                                                                                       |
| lead_outreach_send_owner_user_id_not_null       | n           | NOT NULL owner_user_id                                                                                                                                                    |
| lead_outreach_send_pkey                         | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                                                          |
| lead_outreach_send_receipt                      | CHECK       | CHECK ((((sent_at IS NULL) = (sent_item_id IS NULL)) AND ((status <> 'sent'::text) OR (sent_at IS NOT NULL))))                                                            |
| lead_outreach_send_recipient_email_check        | CHECK       | CHECK (((recipient_email = lower(btrim(recipient_email))) AND (recipient_email ~ '^[^[:space:]@]+@[^[:space:]@]+$'::text)))                                               |
| lead_outreach_send_recipient_email_not_null     | n           | NOT NULL recipient_email                                                                                                                                                  |
| lead_outreach_send_scheduled_for_not_null       | n           | NOT NULL scheduled_for                                                                                                                                                    |
| lead_outreach_send_status_check                 | CHECK       | CHECK ((status = ANY (ARRAY['queued'::text, 'dispatched'::text, 'sent'::text, 'failed'::text, 'cancelled'::text, 'bounced'::text])))                                      |
| lead_outreach_send_status_not_null              | n           | NOT NULL status                                                                                                                                                           |
| lead_outreach_send_step_order_check             | CHECK       | CHECK ((step_order > 0))                                                                                                                                                  |
| lead_outreach_send_step_order_not_null          | n           | NOT NULL step_order                                                                                                                                                       |
| lead_outreach_send_subject_check                | CHECK       | CHECK (((subject ~ '\S'::text) AND (subject !~ '[\r\n]'::text)))                                                                                                          |
| lead_outreach_send_subject_not_null             | n           | NOT NULL subject                                                                                                                                                          |

## Indexes

| Name                                            | Definition                                                                                                                                 |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| lead_outreach_send_bounce                       | CREATE INDEX lead_outreach_send_bounce ON next.lead_outreach_send USING btree (owner_user_id, changed_at) WHERE (status = 'bounced'::text) |
| lead_outreach_send_enrollment_id_step_order_key | CREATE UNIQUE INDEX lead_outreach_send_enrollment_id_step_order_key ON next.lead_outreach_send USING btree (enrollment_id, step_order)     |
| lead_outreach_send_owner_schedule               | CREATE INDEX lead_outreach_send_owner_schedule ON next.lead_outreach_send USING btree (owner_user_id, scheduled_for, id)                   |
| lead_outreach_send_pkey                         | CREATE UNIQUE INDEX lead_outreach_send_pkey ON next.lead_outreach_send USING btree (id)                                                    |

## Triggers

| Name          | Definition                                                                                                                                 |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| record_change | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.lead_outreach_send FOR EACH ROW EXECUTE FUNCTION record_change('id') |
| stamp_change  | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.lead_outreach_send FOR EACH ROW EXECUTE FUNCTION stamp_change()                |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
