# next.doc_turn_attachment

## Columns

| Name          | Type                     | Default           | Nullable | Children | Parents                           | Comment |
| ------------- | ------------------------ | ----------------- | -------- | -------- | --------------------------------- | ------- |
| bytes         | integer                  |                   | false    |          |                                   |         |
| claim_id      | uuid                     |                   | true     |          |                                   |         |
| content_type  | text                     |                   | false    |          |                                   |         |
| expires_at    | timestamp with time zone |                   | false    |          |                                   |         |
| id            | uuid                     | gen_random_uuid() | false    |          |                                   |         |
| link_hash     | text                     |                   | true     |          |                                   |         |
| name          | text                     |                   | false    |          |                                   |         |
| owner_user_id | uuid                     |                   | false    |          | [next.doc_turn](next.doc_turn.md) |         |
| position      | smallint                 |                   | false    |          |                                   |         |
| r2_key        | text                     |                   | false    |          |                                   |         |
| sha256        | text                     |                   | false    |          |                                   |         |
| turn_id       | uuid                     |                   | false    |          | [next.doc_turn](next.doc_turn.md) |         |

## Viewpoints

| Name                    | Definition                                                                  |
| ----------------------- | --------------------------------------------------------------------------- |
| [Doc](viewpoint-doc.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                       | Type        | Definition                                                                                                               |
| ------------------------------------------ | ----------- | ------------------------------------------------------------------------------------------------------------------------ |
| doc_turn_attachment_bytes_check            | CHECK       | CHECK (((bytes >= 1) AND (bytes <= 5000000)))                                                                            |
| doc_turn_attachment_bytes_not_null         | n           | NOT NULL bytes                                                                                                           |
| doc_turn_attachment_claim                  | CHECK       | CHECK (((claim_id IS NULL) = (link_hash IS NULL)))                                                                       |
| doc_turn_attachment_content_type_check     | CHECK       | CHECK ((content_type = ANY (ARRAY['application/pdf'::text, 'image/jpeg'::text, 'image/png'::text, 'image/webp'::text]))) |
| doc_turn_attachment_content_type_not_null  | n           | NOT NULL content_type                                                                                                    |
| doc_turn_attachment_expires_at_not_null    | n           | NOT NULL expires_at                                                                                                      |
| doc_turn_attachment_id_not_null            | n           | NOT NULL id                                                                                                              |
| doc_turn_attachment_name_check             | CHECK       | CHECK (((name ~ '\S'::text) AND (char_length(name) <= 255)))                                                             |
| doc_turn_attachment_name_not_null          | n           | NOT NULL name                                                                                                            |
| doc_turn_attachment_owner_user_id_not_null | n           | NOT NULL owner_user_id                                                                                                   |
| doc_turn_attachment_pkey                   | PRIMARY KEY | PRIMARY KEY (id)                                                                                                         |
| doc_turn_attachment_position_check         | CHECK       | CHECK ((("position" >= 1) AND ("position" <= 4)))                                                                        |
| doc_turn_attachment_position_not_null      | n           | NOT NULL "position"                                                                                                      |
| doc_turn_attachment_r2_key_not_null        | n           | NOT NULL r2_key                                                                                                          |
| doc_turn_attachment_sha256_check           | CHECK       | CHECK ((sha256 ~ '^[0-9a-f]{64}$'::text))                                                                                |
| doc_turn_attachment_sha256_not_null        | n           | NOT NULL sha256                                                                                                          |
| doc_turn_attachment_turn                   | FOREIGN KEY | FOREIGN KEY (turn_id, owner_user_id) REFERENCES doc_turn(id, owner_user_id) ON DELETE CASCADE                            |
| doc_turn_attachment_turn_id_not_null       | n           | NOT NULL turn_id                                                                                                         |
| doc_turn_attachment_turn_id_position_key   | UNIQUE      | UNIQUE (turn_id, "position")                                                                                             |

## Indexes

| Name                                     | Definition                                                                                                                 |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| doc_turn_attachment_pkey                 | CREATE UNIQUE INDEX doc_turn_attachment_pkey ON next.doc_turn_attachment USING btree (id)                                  |
| doc_turn_attachment_turn_id_position_key | CREATE UNIQUE INDEX doc_turn_attachment_turn_id_position_key ON next.doc_turn_attachment USING btree (turn_id, "position") |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
