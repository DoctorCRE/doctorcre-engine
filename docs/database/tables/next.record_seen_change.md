# next.record_seen_change

## Columns

| Name            | Type                     | Default | Nullable | Children | Parents                                 | Comment |
| --------------- | ------------------------ | ------- | -------- | -------- | --------------------------------------- | ------- |
| acknowledged_at | timestamp with time zone | now()   | false    |          |                                         |         |
| change_key      | text                     |         | false    |          |                                         |         |
| change_source   | text                     |         | false    |          |                                         |         |
| record_id       | uuid                     |         | false    |          | [next.record_seen](next.record_seen.md) |         |
| record_kind     | text                     |         | false    |          | [next.record_seen](next.record_seen.md) |         |
| user_id         | uuid                     |         | false    |          | [next.record_seen](next.record_seen.md) |         |

## Viewpoints

| Name                                                        | Definition                                                                  |
| ----------------------------------------------------------- | --------------------------------------------------------------------------- |
| [Changes and preferences](viewpoint-changes-preferences.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                        | Type        | Definition                                                                                                                                                                                                                   |
| ------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| record_seen_change_acknowledged_at_not_null | n           | NOT NULL acknowledged_at                                                                                                                                                                                                     |
| record_seen_change_change_key_check         | CHECK       | CHECK ((change_key ~ '\S'::text))                                                                                                                                                                                            |
| record_seen_change_change_key_not_null      | n           | NOT NULL change_key                                                                                                                                                                                                          |
| record_seen_change_change_source_check      | CHECK       | CHECK ((change_source = ANY (ARRAY['change'::text, 'imported'::text])))                                                                                                                                                      |
| record_seen_change_change_source_not_null   | n           | NOT NULL change_source                                                                                                                                                                                                       |
| record_seen_change_key_shape                | CHECK       | CHECK ((((change_source = 'change'::text) AND (change_key ~ '^[1-9][0-9]{0,18}$'::text)) OR ((change_source = 'imported'::text) AND (change_key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'::text)))) |
| record_seen_change_pkey                     | PRIMARY KEY | PRIMARY KEY (user_id, record_kind, record_id, change_source, change_key)                                                                                                                                                     |
| record_seen_change_record_id_not_null       | n           | NOT NULL record_id                                                                                                                                                                                                           |
| record_seen_change_record_kind_check        | CHECK       | CHECK ((record_kind = ANY (ARRAY['deal'::text, 'lead'::text, 'client'::text, 'vendor'::text])))                                                                                                                              |
| record_seen_change_record_kind_not_null     | n           | NOT NULL record_kind                                                                                                                                                                                                         |
| record_seen_change_user_id_not_null         | n           | NOT NULL user_id                                                                                                                                                                                                             |
| record_seen_change_visit_fk                 | FOREIGN KEY | FOREIGN KEY (user_id, record_kind, record_id) REFERENCES record_seen(user_id, record_kind, record_id)                                                                                                                        |

## Indexes

| Name                    | Definition                                                                                                                                      |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| record_seen_change_pkey | CREATE UNIQUE INDEX record_seen_change_pkey ON next.record_seen_change USING btree (user_id, record_kind, record_id, change_source, change_key) |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
