# next.lead_radar_source

## Columns

| Name           | Type                     | Default | Nullable | Children                                                                                        | Parents                                       | Comment |
| -------------- | ------------------------ | ------- | -------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------- | ------- |
| adapter        | text                     |         | false    |                                                                                                 |                                               |         |
| cadence        | text                     |         | false    |                                                                                                 |                                               |         |
| enabled        | boolean                  | false   | false    |                                                                                                 |                                               |         |
| id             | text                     |         | false    | [next.candidate_signal](next.candidate_signal.md) [next.lead_radar_run](next.lead_radar_run.md) |                                               |         |
| items_last_run | integer                  | 0       | false    |                                                                                                 |                                               |         |
| last_ok_at     | timestamp with time zone |         | true     |                                                                                                 |                                               |         |
| last_run_id    | uuid                     |         | true     |                                                                                                 | [next.lead_radar_run](next.lead_radar_run.md) |         |
| last_status    | text                     |         | true     |                                                                                                 |                                               |         |
| name           | text                     |         | false    |                                                                                                 |                                               |         |

## Viewpoints

| Name                        | Definition                                                                  |
| --------------------------- | --------------------------------------------------------------------------- |
| [Leads](viewpoint-leads.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                      | Type        | Definition                                                                                        |
| ----------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------- |
| lead_radar_source_adapter_not_null        | n           | NOT NULL adapter                                                                                  |
| lead_radar_source_cadence_check           | CHECK       | CHECK ((cadence = ANY (ARRAY['daily'::text, 'weekly'::text, 'quarterly'::text, 'manual'::text]))) |
| lead_radar_source_cadence_not_null        | n           | NOT NULL cadence                                                                                  |
| lead_radar_source_enabled_not_null        | n           | NOT NULL enabled                                                                                  |
| lead_radar_source_id_not_null             | n           | NOT NULL id                                                                                       |
| lead_radar_source_items_last_run_check    | CHECK       | CHECK ((items_last_run >= 0))                                                                     |
| lead_radar_source_items_last_run_not_null | n           | NOT NULL items_last_run                                                                           |
| lead_radar_source_last_run_fkey           | FOREIGN KEY | FOREIGN KEY (last_run_id) REFERENCES lead_radar_run(id)                                           |
| lead_radar_source_last_status_check       | CHECK       | CHECK ((last_status = ANY (ARRAY['ok'::text, 'failed'::text, 'skipped'::text])))                  |
| lead_radar_source_name_not_null           | n           | NOT NULL name                                                                                     |
| lead_radar_source_pkey                    | PRIMARY KEY | PRIMARY KEY (id)                                                                                  |

## Indexes

| Name                   | Definition                                                                            |
| ---------------------- | ------------------------------------------------------------------------------------- |
| lead_radar_source_pkey | CREATE UNIQUE INDEX lead_radar_source_pkey ON next.lead_radar_source USING btree (id) |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
