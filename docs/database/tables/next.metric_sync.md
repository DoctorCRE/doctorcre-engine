# next.metric_sync

## Columns

| Name           | Type                     | Default           | Nullable | Children | Parents                     | Comment |
| -------------- | ------------------------ | ----------------- | -------- | -------- | --------------------------- | ------- |
| error          | text                     |                   | true     |          |                             |         |
| finished_at    | timestamp with time zone |                   | false    |          |                             |         |
| id             | uuid                     | gen_random_uuid() | false    |          |                             |         |
| outcome        | text                     |                   | false    |          |                             |         |
| owner_party_id | uuid                     |                   | true     |          | [next.party](next.party.md) |         |
| posts_read     | integer                  |                   | false    |          |                             |         |
| run_on         | date                     |                   | false    |          |                             |         |
| source         | text                     |                   | false    |          |                             |         |
| started_at     | timestamp with time zone |                   | false    |          |                             |         |

## Viewpoints

| Name                                              | Definition                                                                  |
| ------------------------------------------------- | --------------------------------------------------------------------------- |
| [Marketing review](viewpoint-marketing-review.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                         | Type        | Definition                                                                                          |
| -------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------- |
| metric_sync_check                            | CHECK       | CHECK ((finished_at >= started_at))                                                                 |
| metric_sync_error_check                      | CHECK       | CHECK ((error ~ '\S'::text))                                                                        |
| metric_sync_failed_has_error                 | CHECK       | CHECK (((outcome <> 'failed'::text) OR (error IS NOT NULL)))                                        |
| metric_sync_finished_at_not_null             | n           | NOT NULL finished_at                                                                                |
| metric_sync_id_not_null                      | n           | NOT NULL id                                                                                         |
| metric_sync_outcome_check                    | CHECK       | CHECK ((outcome = ANY (ARRAY['ok'::text, 'partial'::text, 'failed'::text, 'needs_sign_in'::text]))) |
| metric_sync_outcome_not_null                 | n           | NOT NULL outcome                                                                                    |
| metric_sync_owner_party_id_fkey              | FOREIGN KEY | FOREIGN KEY (owner_party_id) REFERENCES party(id)                                                   |
| metric_sync_pkey                             | PRIMARY KEY | PRIMARY KEY (id)                                                                                    |
| metric_sync_posts_read_check                 | CHECK       | CHECK ((posts_read >= 0))                                                                           |
| metric_sync_posts_read_not_null              | n           | NOT NULL posts_read                                                                                 |
| metric_sync_run_on_not_null                  | n           | NOT NULL run_on                                                                                     |
| metric_sync_source_check                     | CHECK       | CHECK ((source = ANY (ARRAY['meta_insights'::text, 'linkedin_chrome'::text])))                      |
| metric_sync_source_not_null                  | n           | NOT NULL source                                                                                     |
| metric_sync_source_run_on_owner_party_id_key | UNIQUE      | UNIQUE NULLS NOT DISTINCT (source, run_on, owner_party_id)                                          |
| metric_sync_started_at_not_null              | n           | NOT NULL started_at                                                                                 |

## Indexes

| Name                                         | Definition                                                                                                                                           |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| metric_sync_pkey                             | CREATE UNIQUE INDEX metric_sync_pkey ON next.metric_sync USING btree (id)                                                                            |
| metric_sync_source_run_on_owner_party_id_key | CREATE UNIQUE INDEX metric_sync_source_run_on_owner_party_id_key ON next.metric_sync USING btree (source, run_on, owner_party_id) NULLS NOT DISTINCT |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
