# next.doc_provider_thread

## Columns

| Name                 | Type                     | Default | Nullable | Children | Parents                                                                             | Comment |
| -------------------- | ------------------------ | ------- | -------- | -------- | ----------------------------------------------------------------------------------- | ------- |
| conversation_id      | uuid                     |         | false    |          | [next.doc_conversation](next.doc_conversation.md) [next.doc_turn](next.doc_turn.md) |         |
| expires_at           | timestamp with time zone |         | false    |          |                                                                                     |         |
| last_synced_turn_id  | uuid                     |         | false    |          | [next.doc_turn](next.doc_turn.md)                                                   |         |
| link_credential_hash | text                     |         | false    |          |                                                                                     |         |
| native_session_id    | text                     |         | false    |          |                                                                                     |         |
| observed_sources     | jsonb                    |         | false    |          |                                                                                     |         |
| owner_user_id        | uuid                     |         | false    |          | [next.doc_conversation](next.doc_conversation.md) [next.doc_turn](next.doc_turn.md) |         |
| prompt_boundary      | text                     |         | false    |          |                                                                                     |         |
| provider             | doc_native_provider      |         | false    |          |                                                                                     |         |
| stale_reason         | text                     |         | true     |          |                                                                                     |         |

## Viewpoints

| Name                    | Definition                                                                  |
| ----------------------- | --------------------------------------------------------------------------- |
| [Doc](viewpoint-doc.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                              | Type        | Definition                                                                                                                                  |
| ------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| doc_provider_thread_conversation                  | FOREIGN KEY | FOREIGN KEY (conversation_id, owner_user_id) REFERENCES doc_conversation(id, owner_user_id) ON DELETE CASCADE                               |
| doc_provider_thread_conversation_id_not_null      | n           | NOT NULL conversation_id                                                                                                                    |
| doc_provider_thread_cursor                        | FOREIGN KEY | FOREIGN KEY (last_synced_turn_id, owner_user_id, conversation_id) REFERENCES doc_turn(id, owner_user_id, conversation_id) ON DELETE CASCADE |
| doc_provider_thread_expires_at_not_null           | n           | NOT NULL expires_at                                                                                                                         |
| doc_provider_thread_last_synced_turn_id_not_null  | n           | NOT NULL last_synced_turn_id                                                                                                                |
| doc_provider_thread_link_credential_hash_check    | CHECK       | CHECK (((link_credential_hash COLLATE "C") ~ '^[0-9a-f]{64}$'::text))                                                                       |
| doc_provider_thread_link_credential_hash_not_null | n           | NOT NULL link_credential_hash                                                                                                               |
| doc_provider_thread_native_session_id_check       | CHECK       | CHECK ((native_session_id ~ '\S'::text))                                                                                                    |
| doc_provider_thread_native_session_id_not_null    | n           | NOT NULL native_session_id                                                                                                                  |
| doc_provider_thread_observed_sources_check        | CHECK       | CHECK (valid_doc_observed_sources(observed_sources))                                                                                        |
| doc_provider_thread_observed_sources_not_null     | n           | NOT NULL observed_sources                                                                                                                   |
| doc_provider_thread_owner_user_id_not_null        | n           | NOT NULL owner_user_id                                                                                                                      |
| doc_provider_thread_pkey                          | PRIMARY KEY | PRIMARY KEY (conversation_id, provider)                                                                                                     |
| doc_provider_thread_prompt_boundary_check         | CHECK       | CHECK ((prompt_boundary ~ '\S'::text))                                                                                                      |
| doc_provider_thread_prompt_boundary_not_null      | n           | NOT NULL prompt_boundary                                                                                                                    |
| doc_provider_thread_provider_not_null             | n           | NOT NULL provider                                                                                                                           |
| doc_provider_thread_stale_reason_check            | CHECK       | CHECK ((stale_reason IS NULL))                                                                                                              |

## Indexes

| Name                     | Definition                                                                                                       |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| doc_provider_thread_pkey | CREATE UNIQUE INDEX doc_provider_thread_pkey ON next.doc_provider_thread USING btree (conversation_id, provider) |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
