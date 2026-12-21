# next.doc_preference

## Columns

| Name               | Type                     | Default                                                                 | Nullable | Extra Definition                | Children | Parents                                                                                                           | Comment |
| ------------------ | ------------------------ | ----------------------------------------------------------------------- | -------- | ------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------- | ------- |
| changed_by_user_id | uuid                     | (NULLIF(current_setting('engine.user_id'::text, true), ''::text))::uuid | false    |                                 |          | [next.app_user](next.app_user.md)                                                                                 |         |
| id                 | uuid                     | gen_random_uuid()                                                       | false    |                                 |          |                                                                                                                   |         |
| is_account_partner | boolean                  |                                                                         | false    | GENERATED ALWAYS AS true STORED |          | [next.app_user](next.app_user.md)                                                                                 |         |
| key                | text                     |                                                                         | false    |                                 |          | [next.doc_preference_key](next.doc_preference_key.md) [next.doc_preference_option](next.doc_preference_option.md) |         |
| owner_user_id      | uuid                     |                                                                         | true     |                                 |          | [next.app_user](next.app_user.md)                                                                                 |         |
| scope              | text                     |                                                                         | false    |                                 |          | [next.doc_preference_key](next.doc_preference_key.md)                                                             |         |
| updated_at         | timestamp with time zone | statement_timestamp()                                                   | false    |                                 |          |                                                                                                                   |         |
| value              | text                     |                                                                         | false    |                                 |          | [next.doc_preference_option](next.doc_preference_option.md)                                                       |         |

## Viewpoints

| Name                    | Definition                                                                  |
| ----------------------- | --------------------------------------------------------------------------- |
| [Doc](viewpoint-doc.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                                      | Type        | Definition                                                                                       |
| --------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------ |
| doc_preference_changed_by_user_id_is_account_partner_fkey | FOREIGN KEY | FOREIGN KEY (changed_by_user_id, is_account_partner) REFERENCES app_user(id, is_account_partner) |
| doc_preference_changed_by_user_id_not_null                | n           | NOT NULL changed_by_user_id                                                                      |
| doc_preference_check                                      | CHECK       | CHECK (((owner_user_id IS NULL) = (scope = 'team'::text)))                                       |
| doc_preference_id_not_null                                | n           | NOT NULL id                                                                                      |
| doc_preference_is_account_partner_not_null                | n           | NOT NULL is_account_partner                                                                      |
| doc_preference_key_not_null                               | n           | NOT NULL key                                                                                     |
| doc_preference_key_owner_user_id_key                      | UNIQUE      | UNIQUE NULLS NOT DISTINCT (key, owner_user_id)                                                   |
| doc_preference_key_scope_fkey                             | FOREIGN KEY | FOREIGN KEY (key, scope) REFERENCES doc_preference_key(key, scope)                               |
| doc_preference_key_value_fkey                             | FOREIGN KEY | FOREIGN KEY (key, value) REFERENCES doc_preference_option(key, value)                            |
| doc_preference_owner_user_id_is_account_partner_fkey      | FOREIGN KEY | FOREIGN KEY (owner_user_id, is_account_partner) REFERENCES app_user(id, is_account_partner)      |
| doc_preference_pkey                                       | PRIMARY KEY | PRIMARY KEY (id)                                                                                 |
| doc_preference_scope_not_null                             | n           | NOT NULL scope                                                                                   |
| doc_preference_updated_at_not_null                        | n           | NOT NULL updated_at                                                                              |
| doc_preference_value_not_null                             | n           | NOT NULL value                                                                                   |

## Indexes

| Name                                 | Definition                                                                                                                          |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| doc_preference_key_owner_user_id_key | CREATE UNIQUE INDEX doc_preference_key_owner_user_id_key ON next.doc_preference USING btree (key, owner_user_id) NULLS NOT DISTINCT |
| doc_preference_pkey                  | CREATE UNIQUE INDEX doc_preference_pkey ON next.doc_preference USING btree (id)                                                     |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
