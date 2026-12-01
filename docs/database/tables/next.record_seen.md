# next.record_seen

## Columns

| Name                    | Type                     | Default | Nullable | Extra Definition                | Children                                              | Parents                           | Comment |
| ----------------------- | ------------------------ | ------- | -------- | ------------------------------- | ----------------------------------------------------- | --------------------------------- | ------- |
| baseline_established_at | timestamp with time zone | now()   | false    |                                 |                                                       |                                   |         |
| is_account_partner      | boolean                  |         | false    | GENERATED ALWAYS AS true STORED |                                                       | [next.app_user](next.app_user.md) |         |
| last_seen_at            | timestamp with time zone | now()   | false    |                                 |                                                       |                                   |         |
| last_seen_change_id     | bigint                   | 0       | false    |                                 |                                                       |                                   |         |
| record_id               | uuid                     |         | false    |                                 | [next.record_seen_change](next.record_seen_change.md) |                                   |         |
| record_kind             | text                     |         | false    |                                 | [next.record_seen_change](next.record_seen_change.md) |                                   |         |
| user_id                 | uuid                     |         | false    |                                 | [next.record_seen_change](next.record_seen_change.md) | [next.app_user](next.app_user.md) |         |

## Viewpoints

| Name                                                        | Definition                                                                  |
| ----------------------------------------------------------- | --------------------------------------------------------------------------- |
| [Changes and preferences](viewpoint-changes-preferences.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                         | Type        | Definition                                                                                      |
| -------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------- |
| record_seen_baseline_established_at_not_null | n           | NOT NULL baseline_established_at                                                                |
| record_seen_is_account_partner_not_null      | n           | NOT NULL is_account_partner                                                                     |
| record_seen_last_seen_at_not_null            | n           | NOT NULL last_seen_at                                                                           |
| record_seen_last_seen_change_id_check        | CHECK       | CHECK ((last_seen_change_id >= 0))                                                              |
| record_seen_last_seen_change_id_not_null     | n           | NOT NULL last_seen_change_id                                                                    |
| record_seen_partner_fk                       | FOREIGN KEY | FOREIGN KEY (user_id, is_account_partner) REFERENCES app_user(id, is_account_partner)           |
| record_seen_pkey                             | PRIMARY KEY | PRIMARY KEY (user_id, record_kind, record_id)                                                   |
| record_seen_record_id_not_null               | n           | NOT NULL record_id                                                                              |
| record_seen_record_kind_check                | CHECK       | CHECK ((record_kind = ANY (ARRAY['deal'::text, 'lead'::text, 'client'::text, 'vendor'::text]))) |
| record_seen_record_kind_not_null             | n           | NOT NULL record_kind                                                                            |
| record_seen_times_ordered                    | CHECK       | CHECK ((last_seen_at >= baseline_established_at))                                               |
| record_seen_user_id_not_null                 | n           | NOT NULL user_id                                                                                |

## Indexes

| Name             | Definition                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------------------ |
| record_seen_pkey | CREATE UNIQUE INDEX record_seen_pkey ON next.record_seen USING btree (user_id, record_kind, record_id) |

## Triggers

| Name                  | Definition                                                                                                                   |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| record_seen_monotonic | CREATE TRIGGER record_seen_monotonic BEFORE UPDATE ON next.record_seen FOR EACH ROW EXECUTE FUNCTION record_seen_monotonic() |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
