# next.lead_sequence_enrollment

## Columns

| Name                | Type                     | Default             | Nullable | Children                                                                                                                | Parents                                     | Comment |
| ------------------- | ------------------------ | ------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ------- |
| approved_at         | timestamp with time zone |                     | true     |                                                                                                                         |                                             |         |
| approved_by_user_id | uuid                     |                     | true     |                                                                                                                         | [next.app_user](next.app_user.md)           |         |
| batch_id            | uuid                     |                     | false    |                                                                                                                         |                                             |         |
| candidate_id        | uuid                     |                     | true     |                                                                                                                         | [next.candidate](next.candidate.md)         |         |
| changed_at          | timestamp with time zone |                     | false    |                                                                                                                         |                                             |         |
| changed_by_job      | text                     |                     | true     |                                                                                                                         | [next.job](next.job.md)                     |         |
| changed_by_user_id  | uuid                     |                     | true     |                                                                                                                         | [next.app_user](next.app_user.md)           |         |
| changed_for_user_id | uuid                     |                     | true     |                                                                                                                         | [next.app_user](next.app_user.md)           |         |
| id                  | uuid                     | gen_random_uuid()   | false    | [next.lead_outreach_draft_edit](next.lead_outreach_draft_edit.md) [next.lead_outreach_send](next.lead_outreach_send.md) |                                             |         |
| owner_user_id       | uuid                     |                     | false    |                                                                                                                         | [next.app_user](next.app_user.md)           |         |
| party_id            | uuid                     |                     | true     |                                                                                                                         | [next.party](next.party.md)                 |         |
| recipient_email     | text                     |                     | false    |                                                                                                                         |                                             |         |
| sequence_id         | uuid                     |                     | false    |                                                                                                                         | [next.lead_sequence](next.lead_sequence.md) |         |
| status              | text                     | 'draft_batch'::text | false    |                                                                                                                         |                                             |         |
| stop_reason         | text                     |                     | true     |                                                                                                                         |                                             |         |
| stopped_at          | timestamp with time zone |                     | true     |                                                                                                                         |                                             |         |

## Viewpoints

| Name                        | Definition                                                                  |
| --------------------------- | --------------------------------------------------------------------------- |
| [Leads](viewpoint-leads.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                                | Type        | Definition                                                                                                                                                                                         |
| --------------------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| lead_sequence_enrollment_approval                   | CHECK       | CHECK ((((approved_by_user_id IS NULL) = (approved_at IS NULL)) AND ((status <> 'active'::text) OR (approved_at IS NOT NULL))))                                                                    |
| lead_sequence_enrollment_approved_by_user_id_fkey   | FOREIGN KEY | FOREIGN KEY (approved_by_user_id) REFERENCES app_user(id)                                                                                                                                          |
| lead_sequence_enrollment_batch_id_not_null          | n           | NOT NULL batch_id                                                                                                                                                                                  |
| lead_sequence_enrollment_candidate_id_fkey          | FOREIGN KEY | FOREIGN KEY (candidate_id) REFERENCES candidate(id)                                                                                                                                                |
| lead_sequence_enrollment_changed_at_not_null        | n           | NOT NULL changed_at                                                                                                                                                                                |
| lead_sequence_enrollment_changed_by_a_user_or_a_job | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL))))                                                               |
| lead_sequence_enrollment_changed_by_job_fkey        | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                                                                                  |
| lead_sequence_enrollment_changed_by_user_id_fkey    | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                                                                                           |
| lead_sequence_enrollment_changed_for_user_id_fkey   | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                                                                                          |
| lead_sequence_enrollment_has_prospect               | CHECK       | CHECK ((num_nonnulls(candidate_id, party_id) >= 1))                                                                                                                                                |
| lead_sequence_enrollment_id_not_null                | n           | NOT NULL id                                                                                                                                                                                        |
| lead_sequence_enrollment_owner_user_id_fkey         | FOREIGN KEY | FOREIGN KEY (owner_user_id) REFERENCES app_user(id)                                                                                                                                                |
| lead_sequence_enrollment_owner_user_id_not_null     | n           | NOT NULL owner_user_id                                                                                                                                                                             |
| lead_sequence_enrollment_party_id_fkey              | FOREIGN KEY | FOREIGN KEY (party_id) REFERENCES party(id)                                                                                                                                                        |
| lead_sequence_enrollment_pkey                       | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                                                                                   |
| lead_sequence_enrollment_recipient_email_check      | CHECK       | CHECK (((recipient_email = lower(btrim(recipient_email))) AND (recipient_email ~ '^[^[:space:]@]+@[^[:space:]@]+$'::text)))                                                                        |
| lead_sequence_enrollment_recipient_email_not_null   | n           | NOT NULL recipient_email                                                                                                                                                                           |
| lead_sequence_enrollment_sequence_id_fkey           | FOREIGN KEY | FOREIGN KEY (sequence_id) REFERENCES lead_sequence(id)                                                                                                                                             |
| lead_sequence_enrollment_sequence_id_not_null       | n           | NOT NULL sequence_id                                                                                                                                                                               |
| lead_sequence_enrollment_status_check               | CHECK       | CHECK ((status = ANY (ARRAY['draft_batch'::text, 'active'::text, 'paused'::text, 'completed'::text, 'stopped_reply'::text, 'stopped_bounce'::text, 'stopped_dnc'::text, 'stopped_manual'::text]))) |
| lead_sequence_enrollment_status_not_null            | n           | NOT NULL status                                                                                                                                                                                    |

## Indexes

| Name                                    | Definition                                                                                                                                                                                                                 |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| lead_sequence_enrollment_batch          | CREATE INDEX lead_sequence_enrollment_batch ON next.lead_sequence_enrollment USING btree (batch_id, owner_user_id)                                                                                                         |
| lead_sequence_enrollment_candidate      | CREATE INDEX lead_sequence_enrollment_candidate ON next.lead_sequence_enrollment USING btree (candidate_id)                                                                                                                |
| lead_sequence_enrollment_held_candidate | CREATE UNIQUE INDEX lead_sequence_enrollment_held_candidate ON next.lead_sequence_enrollment USING btree (candidate_id) WHERE ((candidate_id IS NOT NULL) AND (status = ANY (ARRAY['draft_batch'::text, 'active'::text]))) |
| lead_sequence_enrollment_held_email     | CREATE UNIQUE INDEX lead_sequence_enrollment_held_email ON next.lead_sequence_enrollment USING btree (recipient_email) WHERE (status = ANY (ARRAY['draft_batch'::text, 'active'::text]))                                   |
| lead_sequence_enrollment_party          | CREATE INDEX lead_sequence_enrollment_party ON next.lead_sequence_enrollment USING btree (party_id)                                                                                                                        |
| lead_sequence_enrollment_pkey           | CREATE UNIQUE INDEX lead_sequence_enrollment_pkey ON next.lead_sequence_enrollment USING btree (id)                                                                                                                        |
| lead_sequence_enrollment_sequence       | CREATE INDEX lead_sequence_enrollment_sequence ON next.lead_sequence_enrollment USING btree (sequence_id)                                                                                                                  |

## Triggers

| Name          | Definition                                                                                                                                       |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| record_change | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.lead_sequence_enrollment FOR EACH ROW EXECUTE FUNCTION record_change('id') |
| stamp_change  | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.lead_sequence_enrollment FOR EACH ROW EXECUTE FUNCTION stamp_change()                |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
