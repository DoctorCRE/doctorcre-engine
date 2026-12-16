# next.weekly_call

## Columns

| Name              | Type                     | Default           | Nullable | Extra Definition                | Children                                                                                              | Parents                           | Comment |
| ----------------- | ------------------------ | ----------------- | -------- | ------------------------------- | ----------------------------------------------------------------------------------------------------- | --------------------------------- | ------- |
| ended_at          | timestamp with time zone |                   | true     |                                 |                                                                                                       |                                   |         |
| id                | uuid                     | gen_random_uuid() | false    |                                 | [next.weekly_call_deal](next.weekly_call_deal.md) [next.weekly_call_input](next.weekly_call_input.md) |                                   |         |
| opened_by_partner | boolean                  |                   | false    | GENERATED ALWAYS AS true STORED |                                                                                                       | [next.app_user](next.app_user.md) |         |
| opened_by_user_id | uuid                     |                   | false    |                                 |                                                                                                       | [next.app_user](next.app_user.md) |         |
| prepared_revision | integer                  |                   | true     |                                 |                                                                                                       |                                   |         |
| revision          | integer                  | 1                 | false    |                                 |                                                                                                       |                                   |         |
| started_at        | timestamp with time zone | now()             | false    |                                 |                                                                                                       |                                   |         |
| week_of           | date                     |                   | false    |                                 |                                                                                                       |                                   |         |
| window_start      | timestamp with time zone |                   | true     |                                 |                                                                                                       |                                   |         |

## Viewpoints

| Name                                    | Definition                                                                  |
| --------------------------------------- | --------------------------------------------------------------------------- |
| [Weekly call](viewpoint-weekly-call.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                                 | Type        | Definition                                                                                                                                                                                                                                                                |
| ---------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| weekly_call_ended_at_check                           | CHECK       | CHECK (isfinite(ended_at))                                                                                                                                                                                                                                                |
| weekly_call_id_not_null                              | n           | NOT NULL id                                                                                                                                                                                                                                                               |
| weekly_call_opened_by_partner_not_null               | n           | NOT NULL opened_by_partner                                                                                                                                                                                                                                                |
| weekly_call_opened_by_user_id_not_null               | n           | NOT NULL opened_by_user_id                                                                                                                                                                                                                                                |
| weekly_call_opened_by_user_id_opened_by_partner_fkey | FOREIGN KEY | FOREIGN KEY (opened_by_user_id, opened_by_partner) REFERENCES app_user(id, is_account_partner)                                                                                                                                                                            |
| weekly_call_pkey                                     | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                                                                                                                                                          |
| weekly_call_prepared                                 | CHECK       | CHECK (((prepared_revision IS NULL) OR ((ended_at IS NOT NULL) AND ((prepared_revision >= 1) AND (prepared_revision <= revision)))))                                                                                                                                      |
| weekly_call_revision_check                           | CHECK       | CHECK ((revision > 0))                                                                                                                                                                                                                                                    |
| weekly_call_revision_not_null                        | n           | NOT NULL revision                                                                                                                                                                                                                                                         |
| weekly_call_started_at_check                         | CHECK       | CHECK (isfinite(started_at))                                                                                                                                                                                                                                              |
| weekly_call_started_at_not_null                      | n           | NOT NULL started_at                                                                                                                                                                                                                                                       |
| weekly_call_week_of_check                            | CHECK       | CHECK ((isfinite(week_of) AND (EXTRACT(isodow FROM week_of) = (1)::numeric)))                                                                                                                                                                                             |
| weekly_call_week_of_key                              | UNIQUE      | UNIQUE (week_of)                                                                                                                                                                                                                                                          |
| weekly_call_week_of_not_null                         | n           | NOT NULL week_of                                                                                                                                                                                                                                                          |
| weekly_call_window                                   | CHECK       | CHECK ((((ended_at IS NULL) = (window_start IS NULL)) AND ((ended_at IS NULL) OR ((window_start < ended_at) AND ((((ended_at AT TIME ZONE 'America/Chicago'::text))::date >= week_of) AND (((ended_at AT TIME ZONE 'America/Chicago'::text))::date <= (week_of + 6))))))) |
| weekly_call_window_start_check                       | CHECK       | CHECK (isfinite(window_start))                                                                                                                                                                                                                                            |

## Indexes

| Name                    | Definition                                                                            |
| ----------------------- | ------------------------------------------------------------------------------------- |
| weekly_call_pkey        | CREATE UNIQUE INDEX weekly_call_pkey ON next.weekly_call USING btree (id)             |
| weekly_call_week_of_key | CREATE UNIQUE INDEX weekly_call_week_of_key ON next.weekly_call USING btree (week_of) |

## Triggers

| Name             | Definition                                                                                                                   |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| keep_weekly_call | CREATE TRIGGER keep_weekly_call BEFORE INSERT OR UPDATE ON next.weekly_call FOR EACH ROW EXECUTE FUNCTION keep_weekly_call() |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
