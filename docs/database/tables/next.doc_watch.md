# next.doc_watch

## Columns

| Name               | Type                     | Default           | Nullable | Extra Definition                | Children | Parents                           | Comment |
| ------------------ | ------------------------ | ----------------- | -------- | ------------------------------- | -------- | --------------------------------- | ------- |
| checked_at         | timestamp with time zone |                   | true     |                                 |          |                                   |         |
| doc_only           | boolean                  | false             | false    |                                 |          |                                   |         |
| ended              | boolean                  | false             | false    |                                 |          |                                   |         |
| history            | jsonb                    | '[]'::jsonb       | false    |                                 |          |                                   |         |
| id                 | uuid                     | gen_random_uuid() | false    |                                 |          |                                   |         |
| is_account_partner | boolean                  |                   | false    | GENERATED ALWAYS AS true STORED |          | [next.app_user](next.app_user.md) |         |
| note               | text                     |                   | true     |                                 |          |                                   |         |
| note_revision      | text                     |                   | true     |                                 |          |                                   |         |
| owner_user_id      | uuid                     |                   | false    |                                 |          | [next.app_user](next.app_user.md) |         |
| paused             | boolean                  | false             | false    |                                 |          |                                   |         |
| revision           | text                     |                   | true     |                                 |          |                                   |         |
| settings           | jsonb                    |                   | false    |                                 |          |                                   |         |
| snoozed_until      | timestamp with time zone |                   | true     |                                 |          |                                   |         |
| target             | text                     |                   | false    |                                 |          |                                   |         |
| version            | integer                  | 1                 | false    |                                 |          |                                   |         |

## Viewpoints

| Name                    | Definition                                                                  |
| ----------------------- | --------------------------------------------------------------------------- |
| [Doc](viewpoint-doc.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                            | Type        | Definition                                                                                  |
| ----------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------- |
| doc_watch_doc_only_not_null                     | n           | NOT NULL doc_only                                                                           |
| doc_watch_ended_not_null                        | n           | NOT NULL ended                                                                              |
| doc_watch_history_check                         | CHECK       | CHECK (((jsonb_typeof(history) = 'array'::text) AND (jsonb_array_length(history) <= 12)))   |
| doc_watch_history_not_null                      | n           | NOT NULL history                                                                            |
| doc_watch_id_not_null                           | n           | NOT NULL id                                                                                 |
| doc_watch_is_account_partner_not_null           | n           | NOT NULL is_account_partner                                                                 |
| doc_watch_note                                  | CHECK       | CHECK (((note IS NULL) = (note_revision IS NULL)))                                          |
| doc_watch_note_check                            | CHECK       | CHECK (((note ~ '\S'::text) AND (char_length(note) <= 4000)))                               |
| doc_watch_note_revision_check                   | CHECK       | CHECK ((note_revision ~ '^[0-9a-f]{64}$'::text))                                            |
| doc_watch_owner_user_id_is_account_partner_fkey | FOREIGN KEY | FOREIGN KEY (owner_user_id, is_account_partner) REFERENCES app_user(id, is_account_partner) |
| doc_watch_owner_user_id_not_null                | n           | NOT NULL owner_user_id                                                                      |
| doc_watch_paused_not_null                       | n           | NOT NULL paused                                                                             |
| doc_watch_pkey                                  | PRIMARY KEY | PRIMARY KEY (id)                                                                            |
| doc_watch_revision_check                        | CHECK       | CHECK ((revision ~ '^[0-9a-f]{64}$'::text))                                                 |
| doc_watch_settings_check                        | CHECK       | CHECK ((jsonb_typeof(settings) = 'object'::text))                                           |
| doc_watch_settings_not_null                     | n           | NOT NULL settings                                                                           |
| doc_watch_target                                | CHECK       | CHECK (((settings ->> 'key'::text) = target))                                               |
| doc_watch_target_check                          | CHECK       | CHECK (((char_length(target) >= 1) AND (char_length(target) <= 200)))                       |
| doc_watch_target_not_null                       | n           | NOT NULL target                                                                             |
| doc_watch_version_check                         | CHECK       | CHECK ((version > 0))                                                                       |
| doc_watch_version_not_null                      | n           | NOT NULL version                                                                            |

## Indexes

| Name             | Definition                                                                                                   |
| ---------------- | ------------------------------------------------------------------------------------------------------------ |
| doc_watch_active | CREATE UNIQUE INDEX doc_watch_active ON next.doc_watch USING btree (owner_user_id, target) WHERE (NOT ended) |
| doc_watch_pkey   | CREATE UNIQUE INDEX doc_watch_pkey ON next.doc_watch USING btree (id)                                        |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
