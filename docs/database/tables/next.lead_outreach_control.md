# next.lead_outreach_control

## Columns

| Name                | Type                     | Default | Nullable | Children | Parents                           | Comment |
| ------------------- | ------------------------ | ------- | -------- | -------- | --------------------------------- | ------- |
| allow_mx_only       | boolean                  | true    | false    |          |                                   |         |
| changed_at          | timestamp with time zone |         | false    |          |                                   |         |
| changed_by_job      | text                     |         | true     |          | [next.job](next.job.md)           |         |
| changed_by_user_id  | uuid                     |         | true     |          | [next.app_user](next.app_user.md) |         |
| changed_for_user_id | uuid                     |         | true     |          | [next.app_user](next.app_user.md) |         |
| daily_cap           | integer                  | 5       | false    |          |                                   |         |
| owner_user_id       | uuid                     |         | false    |          | [next.app_user](next.app_user.md) |         |
| pause_reason        | text                     |         | true     |          |                                   |         |
| paused              | boolean                  | false   | false    |          |                                   |         |
| updated_at          | timestamp with time zone | now()   | false    |          |                                   |         |

## Viewpoints

| Name                        | Definition                                                                  |
| --------------------------- | --------------------------------------------------------------------------- |
| [Leads](viewpoint-leads.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                             | Type        | Definition                                                                                                                           |
| ------------------------------------------------ | ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| lead_outreach_control_allow_mx_only_not_null     | n           | NOT NULL allow_mx_only                                                                                                               |
| lead_outreach_control_changed_at_not_null        | n           | NOT NULL changed_at                                                                                                                  |
| lead_outreach_control_changed_by_a_user_or_a_job | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL)))) |
| lead_outreach_control_changed_by_job_fkey        | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                    |
| lead_outreach_control_changed_by_user_id_fkey    | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                             |
| lead_outreach_control_changed_for_user_id_fkey   | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                            |
| lead_outreach_control_daily_cap_check            | CHECK       | CHECK (((daily_cap >= 0) AND (daily_cap <= 15)))                                                                                     |
| lead_outreach_control_daily_cap_not_null         | n           | NOT NULL daily_cap                                                                                                                   |
| lead_outreach_control_owner_user_id_fkey         | FOREIGN KEY | FOREIGN KEY (owner_user_id) REFERENCES app_user(id)                                                                                  |
| lead_outreach_control_owner_user_id_not_null     | n           | NOT NULL owner_user_id                                                                                                               |
| lead_outreach_control_paused_not_null            | n           | NOT NULL paused                                                                                                                      |
| lead_outreach_control_pkey                       | PRIMARY KEY | PRIMARY KEY (owner_user_id)                                                                                                          |
| lead_outreach_control_updated_at_not_null        | n           | NOT NULL updated_at                                                                                                                  |

## Indexes

| Name                       | Definition                                                                                               |
| -------------------------- | -------------------------------------------------------------------------------------------------------- |
| lead_outreach_control_pkey | CREATE UNIQUE INDEX lead_outreach_control_pkey ON next.lead_outreach_control USING btree (owner_user_id) |

## Triggers

| Name          | Definition                                                                                                                                               |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| record_change | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.lead_outreach_control FOR EACH ROW EXECUTE FUNCTION record_change('owner_user_id') |
| stamp_change  | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.lead_outreach_control FOR EACH ROW EXECUTE FUNCTION stamp_change()                           |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
