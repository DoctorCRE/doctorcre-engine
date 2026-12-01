# next.contract_date_warning_preference

## Columns

| Name                  | Type                     | Default                                                 | Nullable | Extra Definition                | Children | Parents                           | Comment |
| --------------------- | ------------------------ | ------------------------------------------------------- | -------- | ------------------------------- | -------- | --------------------------------- | ------- |
| created_at            | timestamp with time zone | now()                                                   | false    |                                 |          |                                   |         |
| delivery_time         | time without time zone   | '08:00:00'::time without time zone                      | false    |                                 |          |                                   |         |
| effective_from        | timestamp with time zone |                                                         | true     |                                 |          |                                   |         |
| is_account_partner    | boolean                  |                                                         | false    | GENERATED ALWAYS AS true STORED |          | [next.app_user](next.app_user.md) |         |
| lease_end_offsets     | smallint[]               | ARRAY[(365)::smallint, (180)::smallint, (90)::smallint] | false    |                                 |          |                                   |         |
| loi_expiry_offsets    | smallint[]               | ARRAY[(3)::smallint, (1)::smallint]                     | false    |                                 |          |                                   |         |
| option_notice_offsets | smallint[]               | ARRAY[(180)::smallint, (90)::smallint, (30)::smallint]  | false    |                                 |          |                                   |         |
| other_offsets         | smallint[]               | ARRAY[(7)::smallint]                                    | false    |                                 |          |                                   |         |
| push_enabled          | boolean                  | true                                                    | false    |                                 |          |                                   |         |
| revision              | integer                  | 1                                                       | false    |                                 |          |                                   |         |
| user_id               | uuid                     |                                                         | false    |                                 |          | [next.app_user](next.app_user.md) |         |

## Viewpoints

| Name                                                        | Definition                                                                  |
| ----------------------------------------------------------- | --------------------------------------------------------------------------- |
| [Changes and preferences](viewpoint-changes-preferences.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                                            | Type        | Definition                                                                            |
| --------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------- |
| contract_date_warning_lease_end_offsets                         | CHECK       | CHECK (valid_warning_offsets(lease_end_offsets))                                      |
| contract_date_warning_loi_expiry_offsets                        | CHECK       | CHECK (valid_warning_offsets(loi_expiry_offsets))                                     |
| contract_date_warning_option_notice_offsets                     | CHECK       | CHECK (valid_warning_offsets(option_notice_offsets))                                  |
| contract_date_warning_other_offsets                             | CHECK       | CHECK (valid_warning_offsets(other_offsets))                                          |
| contract_date_warning_preferenc_user_id_is_account_partner_fkey | FOREIGN KEY | FOREIGN KEY (user_id, is_account_partner) REFERENCES app_user(id, is_account_partner) |
| contract_date_warning_preference_created_at_not_null            | n           | NOT NULL created_at                                                                   |
| contract_date_warning_preference_delivery_time_not_null         | n           | NOT NULL delivery_time                                                                |
| contract_date_warning_preference_is_account_partner_not_null    | n           | NOT NULL is_account_partner                                                           |
| contract_date_warning_preference_lease_end_offsets_not_null     | n           | NOT NULL lease_end_offsets                                                            |
| contract_date_warning_preference_loi_expiry_offsets_not_null    | n           | NOT NULL loi_expiry_offsets                                                           |
| contract_date_warning_preference_option_notice_offsets_not_null | n           | NOT NULL option_notice_offsets                                                        |
| contract_date_warning_preference_other_offsets_not_null         | n           | NOT NULL other_offsets                                                                |
| contract_date_warning_preference_pkey                           | PRIMARY KEY | PRIMARY KEY (user_id)                                                                 |
| contract_date_warning_preference_push_enabled_not_null          | n           | NOT NULL push_enabled                                                                 |
| contract_date_warning_preference_revision_check                 | CHECK       | CHECK ((revision >= 1))                                                               |
| contract_date_warning_preference_revision_not_null              | n           | NOT NULL revision                                                                     |
| contract_date_warning_preference_user_id_fkey                   | FOREIGN KEY | FOREIGN KEY (user_id) REFERENCES app_user(id)                                         |
| contract_date_warning_preference_user_id_not_null               | n           | NOT NULL user_id                                                                      |

## Indexes

| Name                                  | Definition                                                                                                               |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| contract_date_warning_preference_pkey | CREATE UNIQUE INDEX contract_date_warning_preference_pkey ON next.contract_date_warning_preference USING btree (user_id) |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
