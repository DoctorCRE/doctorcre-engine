# next.territory_radar_run

## Columns

| Name              | Type                     | Default           | Nullable | Children                                                                                                                                                                                  | Parents | Comment |
| ----------------- | ------------------------ | ----------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | ------- |
| collector_version | text                     |                   | false    |                                                                                                                                                                                           |         |         |
| finished_at       | timestamp with time zone |                   | false    |                                                                                                                                                                                           |         |         |
| id                | uuid                     | gen_random_uuid() | false    | [next.territory_radar_item](next.territory_radar_item.md) [next.territory_radar_snapshot](next.territory_radar_snapshot.md) [next.territory_radar_source](next.territory_radar_source.md) |         |         |
| items_received    | integer                  |                   | false    |                                                                                                                                                                                           |         |         |
| received_at       | timestamp with time zone | now()             | false    |                                                                                                                                                                                           |         |         |
| request_hash      | text                     |                   | false    |                                                                                                                                                                                           |         |         |
| run_key           | uuid                     |                   | false    |                                                                                                                                                                                           |         |         |
| started_at        | timestamp with time zone |                   | false    |                                                                                                                                                                                           |         |         |

## Viewpoints

| Name                                            | Definition                                                             |
| ----------------------------------------------- | ---------------------------------------------------------------------- |
| [Territory Radar](viewpoint-territory-radar.md) | Public development signals, weekly snapshots and partner watch states. |

## Constraints

| Name                                           | Type        | Definition                                                   |
| ---------------------------------------------- | ----------- | ------------------------------------------------------------ |
| territory_radar_run_collector_version_not_null | n           | NOT NULL collector_version                                   |
| territory_radar_run_finished_at_not_null       | n           | NOT NULL finished_at                                         |
| territory_radar_run_id_not_null                | n           | NOT NULL id                                                  |
| territory_radar_run_items_received_check       | CHECK       | CHECK (((items_received >= 0) AND (items_received <= 2000))) |
| territory_radar_run_items_received_not_null    | n           | NOT NULL items_received                                      |
| territory_radar_run_pkey                       | PRIMARY KEY | PRIMARY KEY (id)                                             |
| territory_radar_run_received_at_not_null       | n           | NOT NULL received_at                                         |
| territory_radar_run_request_hash_check         | CHECK       | CHECK ((request_hash ~ '^[0-9a-f]{64}$'::text))              |
| territory_radar_run_request_hash_not_null      | n           | NOT NULL request_hash                                        |
| territory_radar_run_run_key_key                | UNIQUE      | UNIQUE (run_key)                                             |
| territory_radar_run_run_key_not_null           | n           | NOT NULL run_key                                             |
| territory_radar_run_started_at_not_null        | n           | NOT NULL started_at                                          |

## Indexes

| Name                            | Definition                                                                                                    |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| territory_radar_run_finished    | CREATE INDEX territory_radar_run_finished ON next.territory_radar_run USING btree (finished_at DESC, id DESC) |
| territory_radar_run_pkey        | CREATE UNIQUE INDEX territory_radar_run_pkey ON next.territory_radar_run USING btree (id)                     |
| territory_radar_run_run_key_key | CREATE UNIQUE INDEX territory_radar_run_run_key_key ON next.territory_radar_run USING btree (run_key)         |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
