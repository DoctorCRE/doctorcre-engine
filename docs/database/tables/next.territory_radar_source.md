# next.territory_radar_source

## Columns

| Name               | Type                     | Default      | Nullable | Children                                                  | Parents                                                 | Comment |
| ------------------ | ------------------------ | ------------ | -------- | --------------------------------------------------------- | ------------------------------------------------------- | ------- |
| access             | text                     |              | false    |                                                           |                                                         |         |
| adapter            | text                     |              | true     |                                                           |                                                         |         |
| corridors          | text[]                   | '{}'::text[] | false    |                                                           |                                                         |         |
| default_confidence | text                     |              | true     |                                                           |                                                         |         |
| enabled            | boolean                  |              | false    |                                                           |                                                         |         |
| id                 | text                     |              | false    | [next.territory_radar_item](next.territory_radar_item.md) |                                                         |         |
| items_last_run     | integer                  |              | true     |                                                           |                                                         |         |
| jurisdiction       | text                     |              | true     |                                                           |                                                         |         |
| last_error_kind    | text                     |              | true     |                                                           |                                                         |         |
| last_ok_at         | timestamp with time zone |              | true     |                                                           |                                                         |         |
| last_run_id        | uuid                     |              | true     |                                                           | [next.territory_radar_run](next.territory_radar_run.md) |         |
| last_status        | text                     |              | true     |                                                           |                                                         |         |
| name               | text                     |              | false    |                                                           |                                                         |         |
| open_alternative   | text                     |              | true     |                                                           |                                                         |         |
| params             | jsonb                    | '{}'::jsonb  | false    |                                                           |                                                         |         |
| signal_tier        | smallint                 |              | true     |                                                           |                                                         |         |
| url                | text                     |              | true     |                                                           |                                                         |         |

## Viewpoints

| Name                                            | Definition                                                             |
| ----------------------------------------------- | ---------------------------------------------------------------------- |
| [Territory Radar](viewpoint-territory-radar.md) | Public development signals, weekly snapshots and partner watch states. |

## Constraints

| Name                                            | Type        | Definition                                                                                                                                                                                                                  |
| ----------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| territory_radar_source_access_check             | CHECK       | CHECK ((access = ANY (ARRAY['open'::text, 'gated'::text])))                                                                                                                                                                 |
| territory_radar_source_access_not_null          | n           | NOT NULL access                                                                                                                                                                                                             |
| territory_radar_source_adapter_check            | CHECK       | CHECK ((adapter = ANY (ARRAY['civicclerk'::text, 'nwfwmd-json'::text, 'arcgis-rest'::text, 'rss'::text, 'html-index'::text, 'shpda-http'::text])))                                                                          |
| territory_radar_source_corridors_check          | CHECK       | CHECK ((corridors <@ ARRAY['pensacola'::text, 'santa-rosa'::text, 'okaloosa'::text, 'south-walton'::text, 'bay'::text, 'eastern-shore'::text, 'south-baldwin'::text, 'mobile'::text, 'tallahassee'::text, 'dothan'::text])) |
| territory_radar_source_corridors_not_null       | n           | NOT NULL corridors                                                                                                                                                                                                          |
| territory_radar_source_default_confidence_check | CHECK       | CHECK ((default_confidence = ANY (ARRAY['official'::text, 'reported'::text, 'rumor'::text])))                                                                                                                               |
| territory_radar_source_enabled_not_null         | n           | NOT NULL enabled                                                                                                                                                                                                            |
| territory_radar_source_gated_alternative        | CHECK       | CHECK (((access <> 'gated'::text) OR (open_alternative IS NOT NULL)))                                                                                                                                                       |
| territory_radar_source_gated_stays_off          | CHECK       | CHECK (((access <> 'gated'::text) OR (NOT enabled)))                                                                                                                                                                        |
| territory_radar_source_id_not_null              | n           | NOT NULL id                                                                                                                                                                                                                 |
| territory_radar_source_items_last_run_check     | CHECK       | CHECK ((items_last_run >= 0))                                                                                                                                                                                               |
| territory_radar_source_last_error_kind_check    | CHECK       | CHECK ((last_error_kind = ANY (ARRAY['blocked'::text, 'timeout'::text, 'shape_changed'::text, 'truncated'::text, 'http_error'::text])))                                                                                     |
| territory_radar_source_last_run_id_fkey         | FOREIGN KEY | FOREIGN KEY (last_run_id) REFERENCES territory_radar_run(id)                                                                                                                                                                |
| territory_radar_source_last_status_check        | CHECK       | CHECK ((last_status = ANY (ARRAY['ok'::text, 'failed'::text, 'skipped'::text])))                                                                                                                                            |
| territory_radar_source_name_not_null            | n           | NOT NULL name                                                                                                                                                                                                               |
| territory_radar_source_open_config              | CHECK       | CHECK (((access <> 'open'::text) OR ((adapter IS NOT NULL) AND (url IS NOT NULL) AND (jurisdiction IS NOT NULL) AND (cardinality(corridors) > 0) AND (signal_tier IS NOT NULL) AND (default_confidence IS NOT NULL))))      |
| territory_radar_source_params_check             | CHECK       | CHECK ((jsonb_typeof(params) = 'object'::text))                                                                                                                                                                             |
| territory_radar_source_params_not_null          | n           | NOT NULL params                                                                                                                                                                                                             |
| territory_radar_source_pkey                     | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                                                                                                            |
| territory_radar_source_signal_tier_check        | CHECK       | CHECK (((signal_tier >= 1) AND (signal_tier <= 5)))                                                                                                                                                                         |
| territory_radar_source_url_check                | CHECK       | CHECK ((url ~ '^https?://'::text))                                                                                                                                                                                          |

## Indexes

| Name                        | Definition                                                                                      |
| --------------------------- | ----------------------------------------------------------------------------------------------- |
| territory_radar_source_pkey | CREATE UNIQUE INDEX territory_radar_source_pkey ON next.territory_radar_source USING btree (id) |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
