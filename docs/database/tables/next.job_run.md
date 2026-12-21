# next.job_run

## Columns

| Name          | Type                     | Default           | Nullable | Children | Parents                           | Comment |
| ------------- | ------------------------ | ----------------- | -------- | -------- | --------------------------------- | ------- |
| commit_sha    | text                     |                   | true     |          |                                   |         |
| failure_kind  | text                     |                   | true     |          |                                   |         |
| finished_at   | timestamp with time zone |                   | false    |          |                                   |         |
| id            | uuid                     | gen_random_uuid() | false    |          |                                   |         |
| job_name      | text                     |                   | false    |          |                                   |         |
| outcome       | text                     |                   | false    |          |                                   |         |
| owner_user_id | uuid                     |                   | true     |          | [next.app_user](next.app_user.md) |         |
| source        | text                     |                   | false    |          |                                   |         |
| started_at    | timestamp with time zone |                   | false    |          |                                   |         |

## Viewpoints

| Name                                      | Definition                                                                  |
| ----------------------------------------- | --------------------------------------------------------------------------- |
| [Users and jobs](viewpoint-users-jobs.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                          | Type        | Definition                                                           |
| --------------------------------------------- | ----------- | -------------------------------------------------------------------- |
| job_run_check                                 | CHECK       | CHECK ((isfinite(finished_at) AND (finished_at >= started_at)))      |
| job_run_commit_sha_check                      | CHECK       | CHECK ((commit_sha ~ '^[0-9a-f]{7,40}$'::text))                      |
| job_run_failure_evidence                      | CHECK       | CHECK (((outcome = 'failed'::text) = (failure_kind IS NOT NULL)))    |
| job_run_failure_kind_check                    | CHECK       | CHECK ((failure_kind ~ '^[A-Za-z0-9_.:-]{1,80}$'::text))             |
| job_run_finished_at_not_null                  | n           | NOT NULL finished_at                                                 |
| job_run_id_not_null                           | n           | NOT NULL id                                                          |
| job_run_job_name_check                        | CHECK       | CHECK ((job_name ~ '^[a-z0-9][a-z0-9_.-]{0,79}$'::text))             |
| job_run_job_name_not_null                     | n           | NOT NULL job_name                                                    |
| job_run_job_name_owner_user_id_started_at_key | UNIQUE      | UNIQUE NULLS NOT DISTINCT (job_name, owner_user_id, started_at)      |
| job_run_outcome_check                         | CHECK       | CHECK ((outcome = ANY (ARRAY['ok'::text, 'failed'::text])))          |
| job_run_outcome_not_null                      | n           | NOT NULL outcome                                                     |
| job_run_owner_user_id_fkey                    | FOREIGN KEY | FOREIGN KEY (owner_user_id) REFERENCES app_user(id)                  |
| job_run_pkey                                  | PRIMARY KEY | PRIMARY KEY (id)                                                     |
| job_run_source_check                          | CHECK       | CHECK ((source = ANY (ARRAY['engine_cron'::text, 'mac_job'::text]))) |
| job_run_source_not_null                       | n           | NOT NULL source                                                      |
| job_run_started_at_check                      | CHECK       | CHECK (isfinite(started_at))                                         |
| job_run_started_at_not_null                   | n           | NOT NULL started_at                                                  |

## Indexes

| Name                                          | Definition                                                                                                                                             |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| job_run_job_name_owner_user_id_started_at_key | CREATE UNIQUE INDEX job_run_job_name_owner_user_id_started_at_key ON next.job_run USING btree (job_name, owner_user_id, started_at) NULLS NOT DISTINCT |
| job_run_pkey                                  | CREATE UNIQUE INDEX job_run_pkey ON next.job_run USING btree (id)                                                                                      |
| job_run_recent                                | CREATE INDEX job_run_recent ON next.job_run USING btree (job_name, started_at DESC)                                                                    |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
