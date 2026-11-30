# next.doc_conversation

## Columns

| Name                        | Type                     | Default           | Nullable | Extra Definition                | Children                                                                                                                                                                                                                                                                                                                                                | Parents                                                                                                               | Comment |
| --------------------------- | ------------------------ | ----------------- | -------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------- |
| created_at                  | timestamp with time zone | now()             | false    |                                 |                                                                                                                                                                                                                                                                                                                                                         |                                                                                                                       |         |
| forked_from_conversation_id | uuid                     |                   | true     |                                 |                                                                                                                                                                                                                                                                                                                                                         | [next.doc_conversation](next.doc_conversation.md)                                                                     |         |
| forked_from_turn_id         | uuid                     |                   | true     |                                 |                                                                                                                                                                                                                                                                                                                                                         | [next.doc_turn](next.doc_turn.md)                                                                                     |         |
| id                          | uuid                     | gen_random_uuid() | false    |                                 | [next.doc_chat_share](next.doc_chat_share.md) [next.doc_conversation](next.doc_conversation.md) [next.doc_email_draft](next.doc_email_draft.md) [next.doc_skill_session](next.doc_skill_session.md) [next.doc_standing_job](next.doc_standing_job.md) [next.doc_standing_occurrence](next.doc_standing_occurrence.md) [next.doc_turn](next.doc_turn.md) |                                                                                                                       |         |
| is_account_partner          | boolean                  |                   | false    | GENERATED ALWAYS AS true STORED |                                                                                                                                                                                                                                                                                                                                                         | [next.app_user](next.app_user.md)                                                                                     |         |
| owner_user_id               | uuid                     |                   | false    |                                 | [next.doc_chat_share](next.doc_chat_share.md) [next.doc_conversation](next.doc_conversation.md) [next.doc_email_draft](next.doc_email_draft.md) [next.doc_skill_session](next.doc_skill_session.md) [next.doc_standing_job](next.doc_standing_job.md) [next.doc_standing_occurrence](next.doc_standing_occurrence.md) [next.doc_turn](next.doc_turn.md) | [next.app_user](next.app_user.md) [next.doc_conversation](next.doc_conversation.md) [next.doc_turn](next.doc_turn.md) |         |

## Viewpoints

| Name                    | Definition                                                                  |
| ----------------------- | --------------------------------------------------------------------------- |
| [Doc](viewpoint-doc.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                                   | Type        | Definition                                                                                                                              |
| ------------------------------------------------------ | ----------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| doc_conversation_created_at_not_null                   | n           | NOT NULL created_at                                                                                                                     |
| doc_conversation_fork_pair                             | CHECK       | CHECK ((((forked_from_turn_id IS NULL) = (forked_from_conversation_id IS NULL)) AND (id IS DISTINCT FROM forked_from_conversation_id))) |
| doc_conversation_forked_from_chat                      | FOREIGN KEY | FOREIGN KEY (forked_from_conversation_id, owner_user_id) REFERENCES doc_conversation(id, owner_user_id)                                 |
| doc_conversation_forked_from_turn                      | FOREIGN KEY | FOREIGN KEY (forked_from_turn_id, owner_user_id) REFERENCES doc_turn(id, owner_user_id) DEFERRABLE                                      |
| doc_conversation_id_not_null                           | n           | NOT NULL id                                                                                                                             |
| doc_conversation_id_owner_user_id_key                  | UNIQUE      | UNIQUE (id, owner_user_id)                                                                                                              |
| doc_conversation_is_account_partner_not_null           | n           | NOT NULL is_account_partner                                                                                                             |
| doc_conversation_owner_user_id_is_account_partner_fkey | FOREIGN KEY | FOREIGN KEY (owner_user_id, is_account_partner) REFERENCES app_user(id, is_account_partner)                                             |
| doc_conversation_owner_user_id_not_null                | n           | NOT NULL owner_user_id                                                                                                                  |
| doc_conversation_pkey                                  | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                        |

## Indexes

| Name                                  | Definition                                                                                                                                   |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| doc_conversation_forked_from          | CREATE INDEX doc_conversation_forked_from ON next.doc_conversation USING btree (forked_from_turn_id) WHERE (forked_from_turn_id IS NOT NULL) |
| doc_conversation_id_owner_user_id_key | CREATE UNIQUE INDEX doc_conversation_id_owner_user_id_key ON next.doc_conversation USING btree (id, owner_user_id)                           |
| doc_conversation_pkey                 | CREATE UNIQUE INDEX doc_conversation_pkey ON next.doc_conversation USING btree (id)                                                          |
| doc_conversation_recent               | CREATE INDEX doc_conversation_recent ON next.doc_conversation USING btree (owner_user_id, created_at DESC, id DESC)                          |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
