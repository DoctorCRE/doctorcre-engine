# next.job_health

## Columns

| Name                      | Type                     | Default           | Nullable | Children | Parents                           | Comment |
| ------------------------- | ------------------------ | ----------------- | -------- | -------- | --------------------------------- | ------- |
| alert_open                | boolean                  | false             | false    |          |                                   |         |
| commit_sha                | text                     |                   | true     |          |                                   |         |
| consecutive_failures      | integer                  | 0                 | false    |          |                                   |         |
| expected_interval_minutes | integer                  |                   | true     |          |                                   |         |
| id                        | uuid                     | gen_random_uuid() | false    |          |                                   |         |
| job_name                  | text                     |                   | false    |          |                                   |         |
| last_alerted_at           | timestamp with time zone |                   | true     |          |                                   |         |
| last_failure_kind         | text                     |                   | true     |          |                                   |         |
| last_finished_at          | timestamp with time zone |                   | false    |          |                                   |         |
| last_ok_at                | timestamp with time zone |                   | true     |          |                                   |         |
| last_outcome              | text                     |                   | false    |          |                                   |         |
| last_started_at           | timestamp with time zone |                   | false    |          |                                   |         |
| owner_user_id             | uuid                     |                   | true     |          | [next.app_user](next.app_user.md) |         |
| source                    | text                     |                   | false    |          |                                   |         |
| updated_at                | timestamp with time zone | now()             | false    |          |                                   |         |

## Viewpoints

| Name                                      | Definition                                                                  |
| ----------------------------------------- | --------------------------------------------------------------------------- |
| [Users and jobs](viewpoint-users-jobs.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                       | Type        | Definition                                                                         |
| ------------------------------------------ | ----------- | ---------------------------------------------------------------------------------- |
| job_health_alert_open_not_null             | n           | NOT NULL alert_open                                                                |
| job_health_check                           | CHECK       | CHECK ((isfinite(last_finished_at) AND (last_finished_at >= last_started_at)))     |
| job_health_commit_sha_check                | CHECK       | CHECK ((commit_sha ~ '^[0-9a-f]{7,40}$'::text))                                    |
| job_health_consecutive_failures_check      | CHECK       | CHECK ((consecutive_failures >= 0))                                                |
| job_health_consecutive_failures_not_null   | n           | NOT NULL consecutive_failures                                                      |
| job_health_expected_interval_minutes_check | CHECK       | CHECK (((expected_interval_minutes > 0) AND (expected_interval_minutes <= 43200))) |
| job_health_failure_count                   | CHECK       | CHECK (((last_outcome = 'failed'::text) = (consecutive_failures > 0)))             |
| job_health_failure_evidence                | CHECK       | CHECK (((last_outcome = 'failed'::text) = (last_failure_kind IS NOT NULL)))        |
| job_health_id_not_null                     | n           | NOT NULL id                                                                        |
| job_health_job_name_check                  | CHECK       | CHECK ((job_name ~ '^[a-z0-9][a-z0-9_.-]{0,79}$'::text))                           |
| job_health_job_name_not_null               | n           | NOT NULL job_name                                                                  |
| job_health_job_name_owner_user_id_key      | UNIQUE      | UNIQUE NULLS NOT DISTINCT (job_name, owner_user_id)                                |
| job_health_last_alerted_at_check           | CHECK       | CHECK (((last_alerted_at IS NULL) OR isfinite(last_alerted_at)))                   |
| job_health_last_failure_kind_check         | CHECK       | CHECK ((last_failure_kind ~ '^[A-Za-z0-9_.:-]{1,80}$'::text))                      |
| job_health_last_finished_at_not_null       | n           | NOT NULL last_finished_at                                                          |
| job_health_last_ok_at_check                | CHECK       | CHECK (((last_ok_at IS NULL) OR isfinite(last_ok_at)))                             |
| job_health_last_outcome_check              | CHECK       | CHECK ((last_outcome = ANY (ARRAY['ok'::text, 'failed'::text])))                   |
| job_health_last_outcome_not_null           | n           | NOT NULL last_outcome                                                              |
| job_health_last_started_at_check           | CHECK       | CHECK (isfinite(last_started_at))                                                  |
| job_health_last_started_at_not_null        | n           | NOT NULL last_started_at                                                           |
| job_health_owner_user_id_fkey              | FOREIGN KEY | FOREIGN KEY (owner_user_id) REFERENCES app_user(id)                                |
| job_health_pkey                            | PRIMARY KEY | PRIMARY KEY (id)                                                                   |
| job_health_source_check                    | CHECK       | CHECK ((source = ANY (ARRAY['engine_cron'::text, 'mac_job'::text])))               |
| job_health_source_not_null                 | n           | NOT NULL source                                                                    |
| job_health_updated_at_check                | CHECK       | CHECK (isfinite(updated_at))                                                       |
| job_health_updated_at_not_null             | n           | NOT NULL updated_at                                                                |

## Indexes

| Name                                  | Definition                                                                                                                            |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| job_health_job_name_owner_user_id_key | CREATE UNIQUE INDEX job_health_job_name_owner_user_id_key ON next.job_health USING btree (job_name, owner_user_id) NULLS NOT DISTINCT |
| job_health_pkey                       | CREATE UNIQUE INDEX job_health_pkey ON next.job_health USING btree (id)                                                               |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
