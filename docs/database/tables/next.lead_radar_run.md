# next.lead_radar_run

## Columns

| Name           | Type                     | Default           | Nullable | Children                                            | Parents                                             | Comment |
| -------------- | ------------------------ | ----------------- | -------- | --------------------------------------------------- | --------------------------------------------------- | ------- |
| finished_at    | timestamp with time zone |                   | false    |                                                     |                                                     |         |
| id             | uuid                     | gen_random_uuid() | false    | [next.lead_radar_source](next.lead_radar_source.md) |                                                     |         |
| items_new      | integer                  | 0                 | false    |                                                     |                                                     |         |
| items_updated  | integer                  | 0                 | false    |                                                     |                                                     |         |
| request_sha256 | text                     |                   | false    |                                                     |                                                     |         |
| run_key        | uuid                     |                   | false    |                                                     |                                                     |         |
| signals_added  | integer                  | 0                 | false    |                                                     |                                                     |         |
| source_id      | text                     |                   | false    |                                                     | [next.lead_radar_source](next.lead_radar_source.md) |         |
| started_at     | timestamp with time zone |                   | false    |                                                     |                                                     |         |

## Viewpoints

| Name                        | Definition                                                                  |
| --------------------------- | --------------------------------------------------------------------------- |
| [Leads](viewpoint-leads.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                   | Type        | Definition                                               |
| -------------------------------------- | ----------- | -------------------------------------------------------- |
| lead_radar_run_check                   | CHECK       | CHECK ((finished_at >= started_at))                      |
| lead_radar_run_finished_at_not_null    | n           | NOT NULL finished_at                                     |
| lead_radar_run_id_not_null             | n           | NOT NULL id                                              |
| lead_radar_run_items_new_check         | CHECK       | CHECK ((items_new >= 0))                                 |
| lead_radar_run_items_new_not_null      | n           | NOT NULL items_new                                       |
| lead_radar_run_items_updated_check     | CHECK       | CHECK ((items_updated >= 0))                             |
| lead_radar_run_items_updated_not_null  | n           | NOT NULL items_updated                                   |
| lead_radar_run_pkey                    | PRIMARY KEY | PRIMARY KEY (id)                                         |
| lead_radar_run_request_sha256_check    | CHECK       | CHECK ((request_sha256 ~ '^[0-9a-f]{64}$'::text))        |
| lead_radar_run_request_sha256_not_null | n           | NOT NULL request_sha256                                  |
| lead_radar_run_run_key_key             | UNIQUE      | UNIQUE (run_key)                                         |
| lead_radar_run_run_key_not_null        | n           | NOT NULL run_key                                         |
| lead_radar_run_signals_added_check     | CHECK       | CHECK ((signals_added >= 0))                             |
| lead_radar_run_signals_added_not_null  | n           | NOT NULL signals_added                                   |
| lead_radar_run_source_id_fkey          | FOREIGN KEY | FOREIGN KEY (source_id) REFERENCES lead_radar_source(id) |
| lead_radar_run_source_id_not_null      | n           | NOT NULL source_id                                       |
| lead_radar_run_started_at_not_null     | n           | NOT NULL started_at                                      |

## Indexes

| Name                           | Definition                                                                                                       |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| lead_radar_run_finished        | CREATE INDEX lead_radar_run_finished ON next.lead_radar_run USING btree (finished_at DESC, id)                   |
| lead_radar_run_pkey            | CREATE UNIQUE INDEX lead_radar_run_pkey ON next.lead_radar_run USING btree (id)                                  |
| lead_radar_run_run_key_key     | CREATE UNIQUE INDEX lead_radar_run_run_key_key ON next.lead_radar_run USING btree (run_key)                      |
| lead_radar_run_source_finished | CREATE INDEX lead_radar_run_source_finished ON next.lead_radar_run USING btree (source_id, finished_at DESC, id) |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
