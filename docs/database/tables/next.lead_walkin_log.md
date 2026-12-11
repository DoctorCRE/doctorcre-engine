# next.lead_walkin_log

## Columns

| Name                | Type                     | Default           | Nullable | Children | Parents                             | Comment |
| ------------------- | ------------------------ | ----------------- | -------- | -------- | ----------------------------------- | ------- |
| candidate_id        | uuid                     |                   | true     |          | [next.candidate](next.candidate.md) |         |
| changed_at          | timestamp with time zone |                   | false    |          |                                     |         |
| changed_by_job      | text                     |                   | true     |          | [next.job](next.job.md)             |         |
| changed_by_user_id  | uuid                     |                   | true     |          | [next.app_user](next.app_user.md)   |         |
| changed_for_user_id | uuid                     |                   | true     |          | [next.app_user](next.app_user.md)   |         |
| id                  | uuid                     | gen_random_uuid() | false    |          |                                     |         |
| next_visit_on       | date                     |                   | true     |          |                                     |         |
| notes               | text                     |                   | true     |          |                                     |         |
| outcome             | text                     |                   | false    |          |                                     |         |
| owner_user_id       | uuid                     |                   | false    |          | [next.app_user](next.app_user.md)   |         |
| party_id            | uuid                     |                   | true     |          | [next.party](next.party.md)         |         |
| staff_contact_name  | text                     |                   | true     |          |                                     |         |
| visited_at          | timestamp with time zone |                   | false    |          |                                     |         |

## Viewpoints

| Name                        | Definition                                                                  |
| --------------------------- | --------------------------------------------------------------------------- |
| [Leads](viewpoint-leads.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                       | Type        | Definition                                                                                                                                                              |
| ------------------------------------------ | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| lead_walkin_log_candidate_id_fkey          | FOREIGN KEY | FOREIGN KEY (candidate_id) REFERENCES candidate(id)                                                                                                                     |
| lead_walkin_log_changed_at_not_null        | n           | NOT NULL changed_at                                                                                                                                                     |
| lead_walkin_log_changed_by_a_user_or_a_job | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL))))                                    |
| lead_walkin_log_changed_by_job_fkey        | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                                                       |
| lead_walkin_log_changed_by_user_id_fkey    | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                                                                |
| lead_walkin_log_changed_for_user_id_fkey   | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                                                               |
| lead_walkin_log_has_prospect               | CHECK       | CHECK ((num_nonnulls(candidate_id, party_id) >= 1))                                                                                                                     |
| lead_walkin_log_id_not_null                | n           | NOT NULL id                                                                                                                                                             |
| lead_walkin_log_outcome_check              | CHECK       | CHECK ((outcome = ANY (ARRAY['spoke_staff'::text, 'met_office_mgr'::text, 'met_doctor'::text, 'left_materials'::text, 'not_interested'::text, 'wrong_address'::text]))) |
| lead_walkin_log_outcome_not_null           | n           | NOT NULL outcome                                                                                                                                                        |
| lead_walkin_log_owner_user_id_fkey         | FOREIGN KEY | FOREIGN KEY (owner_user_id) REFERENCES app_user(id)                                                                                                                     |
| lead_walkin_log_owner_user_id_not_null     | n           | NOT NULL owner_user_id                                                                                                                                                  |
| lead_walkin_log_party_id_fkey              | FOREIGN KEY | FOREIGN KEY (party_id) REFERENCES party(id)                                                                                                                             |
| lead_walkin_log_pkey                       | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                                                        |
| lead_walkin_log_visited_at_not_null        | n           | NOT NULL visited_at                                                                                                                                                     |

## Indexes

| Name                      | Definition                                                                                                 |
| ------------------------- | ---------------------------------------------------------------------------------------------------------- |
| lead_walkin_log_candidate | CREATE INDEX lead_walkin_log_candidate ON next.lead_walkin_log USING btree (candidate_id, visited_at DESC) |
| lead_walkin_log_party     | CREATE INDEX lead_walkin_log_party ON next.lead_walkin_log USING btree (party_id, visited_at DESC)         |
| lead_walkin_log_pkey      | CREATE UNIQUE INDEX lead_walkin_log_pkey ON next.lead_walkin_log USING btree (id)                          |

## Triggers

| Name          | Definition                                                                                                                              |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| record_change | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.lead_walkin_log FOR EACH ROW EXECUTE FUNCTION record_change('id') |
| stamp_change  | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.lead_walkin_log FOR EACH ROW EXECUTE FUNCTION stamp_change()                |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
