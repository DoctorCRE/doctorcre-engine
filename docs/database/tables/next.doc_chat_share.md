# next.doc_chat_share

## Columns

| Name                | Type                     | Default           | Nullable | Extra Definition                | Children | Parents                                           | Comment |
| ------------------- | ------------------------ | ----------------- | -------- | ------------------------------- | -------- | ------------------------------------------------- | ------- |
| approved_history    | jsonb                    | '[]'::jsonb       | false    |                                 |          |                                                   |         |
| conversation_id     | uuid                     |                   | false    |                                 |          | [next.doc_conversation](next.doc_conversation.md) |         |
| created_at          | timestamp with time zone | clock_timestamp() | false    |                                 |          |                                                   |         |
| id                  | uuid                     | gen_random_uuid() | false    |                                 |          |                                                   |         |
| is_account_partner  | boolean                  |                   | false    | GENERATED ALWAYS AS true STORED |          | [next.app_user](next.app_user.md)                 |         |
| owner_user_id       | uuid                     |                   | false    |                                 |          | [next.doc_conversation](next.doc_conversation.md) |         |
| recipient_user_id   | uuid                     |                   | false    |                                 |          | [next.app_user](next.app_user.md)                 |         |
| revoked_at          | timestamp with time zone |                   | true     |                                 |          |                                                   |         |
| withheld_turn_count | integer                  | 0                 | false    |                                 |          |                                                   |         |

## Viewpoints

| Name                    | Definition                                                                  |
| ----------------------- | --------------------------------------------------------------------------- |
| [Doc](viewpoint-doc.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                        | Type        | Definition                                                                                                    |
| ------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------- |
| doc_chat_share_approved_history_check       | CHECK       | CHECK ((jsonb_typeof(approved_history) = 'array'::text))                                                      |
| doc_chat_share_approved_history_not_null    | n           | NOT NULL approved_history                                                                                     |
| doc_chat_share_check                        | CHECK       | CHECK ((owner_user_id <> recipient_user_id))                                                                  |
| doc_chat_share_conversation_id_not_null     | n           | NOT NULL conversation_id                                                                                      |
| doc_chat_share_created_at_not_null          | n           | NOT NULL created_at                                                                                           |
| doc_chat_share_id_not_null                  | n           | NOT NULL id                                                                                                   |
| doc_chat_share_is_account_partner_not_null  | n           | NOT NULL is_account_partner                                                                                   |
| doc_chat_share_owner_chat                   | FOREIGN KEY | FOREIGN KEY (conversation_id, owner_user_id) REFERENCES doc_conversation(id, owner_user_id) ON DELETE CASCADE |
| doc_chat_share_owner_user_id_not_null       | n           | NOT NULL owner_user_id                                                                                        |
| doc_chat_share_pkey                         | PRIMARY KEY | PRIMARY KEY (id)                                                                                              |
| doc_chat_share_recipient                    | FOREIGN KEY | FOREIGN KEY (recipient_user_id, is_account_partner) REFERENCES app_user(id, is_account_partner)               |
| doc_chat_share_recipient_user_id_not_null   | n           | NOT NULL recipient_user_id                                                                                    |
| doc_chat_share_withheld_turn_count_check    | CHECK       | CHECK ((withheld_turn_count >= 0))                                                                            |
| doc_chat_share_withheld_turn_count_not_null | n           | NOT NULL withheld_turn_count                                                                                  |

## Indexes

| Name                        | Definition                                                                                    |
| --------------------------- | --------------------------------------------------------------------------------------------- |
| doc_chat_share_conversation | CREATE INDEX doc_chat_share_conversation ON next.doc_chat_share USING btree (conversation_id) |
| doc_chat_share_pkey         | CREATE UNIQUE INDEX doc_chat_share_pkey ON next.doc_chat_share USING btree (id)               |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
