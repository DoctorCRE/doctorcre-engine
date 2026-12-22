# next.candidate_signal

## Columns

| Name         | Type  | Default           | Nullable | Children | Parents                                             | Comment |
| ------------ | ----- | ----------------- | -------- | -------- | --------------------------------------------------- | ------- |
| candidate_id | uuid  |                   | false    |          | [next.candidate](next.candidate.md)                 |         |
| id           | uuid  | gen_random_uuid() | false    |          |                                                     |         |
| payload      | jsonb | '{}'::jsonb       | false    |          |                                                     |         |
| signal_date  | date  |                   | true     |          |                                                     |         |
| signal_kind  | text  |                   | false    |          |                                                     |         |
| source_id    | text  |                   | false    |          | [next.lead_radar_source](next.lead_radar_source.md) |         |
| source_url   | text  |                   | true     |          |                                                     |         |
| summary      | text  |                   | false    |          |                                                     |         |

## Viewpoints

| Name                        | Definition                                                                  |
| --------------------------- | --------------------------------------------------------------------------- |
| [Leads](viewpoint-leads.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                   | Type        | Definition                                               |
| -------------------------------------- | ----------- | -------------------------------------------------------- |
| candidate_signal_candidate_id_fkey     | FOREIGN KEY | FOREIGN KEY (candidate_id) REFERENCES candidate(id)      |
| candidate_signal_candidate_id_not_null | n           | NOT NULL candidate_id                                    |
| candidate_signal_id_not_null           | n           | NOT NULL id                                              |
| candidate_signal_payload_check         | CHECK       | CHECK ((jsonb_typeof(payload) = 'object'::text))         |
| candidate_signal_payload_not_null      | n           | NOT NULL payload                                         |
| candidate_signal_pkey                  | PRIMARY KEY | PRIMARY KEY (id)                                         |
| candidate_signal_signal_kind_check     | CHECK       | CHECK ((signal_kind ~ '\S'::text))                       |
| candidate_signal_signal_kind_not_null  | n           | NOT NULL signal_kind                                     |
| candidate_signal_source_id_fkey        | FOREIGN KEY | FOREIGN KEY (source_id) REFERENCES lead_radar_source(id) |
| candidate_signal_source_id_not_null    | n           | NOT NULL source_id                                       |
| candidate_signal_summary_check         | CHECK       | CHECK ((summary ~ '\S'::text))                           |
| candidate_signal_summary_not_null      | n           | NOT NULL summary                                         |

## Indexes

| Name                                   | Definition                                                                                                                                                                                                                                                          |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| candidate_signal_by_candidate          | CREATE INDEX candidate_signal_by_candidate ON next.candidate_signal USING btree (candidate_id, signal_date DESC NULLS LAST, id DESC)                                                                                                                                |
| candidate_signal_non_radar_unique      | CREATE UNIQUE INDEX candidate_signal_non_radar_unique ON next.candidate_signal USING btree (candidate_id, source_id, signal_kind, signal_date) NULLS NOT DISTINCT WHERE (signal_kind <> 'practice_location_added'::text)                                            |
| candidate_signal_pkey                  | CREATE UNIQUE INDEX candidate_signal_pkey ON next.candidate_signal USING btree (id)                                                                                                                                                                                 |
| candidate_signal_practice_radar_unique | CREATE UNIQUE INDEX candidate_signal_practice_radar_unique ON next.candidate_signal USING btree (candidate_id, ((payload ->> 'radar_item_id'::text))) WHERE ((signal_kind = 'practice_location_added'::text) AND ((payload ->> 'radar_item_id'::text) IS NOT NULL)) |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
