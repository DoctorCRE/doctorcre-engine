# next.doc_local_filing

## Columns

| Name           | Type                     | Default           | Nullable | Children | Parents                           | Comment |
| -------------- | ------------------------ | ----------------- | -------- | -------- | --------------------------------- | ------- |
| approval_id    | uuid                     |                   | true     |          |                                   |         |
| claim_id       | uuid                     |                   | false    |          |                                   |         |
| deal_receipt   | jsonb                    |                   | true     |          |                                   |         |
| execution_id   | uuid                     |                   | true     |          |                                   |         |
| expires_at     | timestamp with time zone |                   | false    |          |                                   |         |
| file           | jsonb                    |                   | false    |          |                                   |         |
| id             | uuid                     | gen_random_uuid() | false    |          |                                   |         |
| inline_bytes   | jsonb                    |                   | true     |          |                                   |         |
| link_id        | uuid                     |                   | false    |          |                                   |         |
| mode           | text                     |                   | false    |          |                                   |         |
| outcome        | jsonb                    |                   | true     |          |                                   |         |
| owner_user_id  | uuid                     |                   | false    |          | [next.doc_turn](next.doc_turn.md) |         |
| requested_path | text                     |                   | false    |          |                                   |         |
| target         | jsonb                    |                   | true     |          |                                   |         |
| turn_id        | uuid                     |                   | false    |          | [next.doc_turn](next.doc_turn.md) |         |

## Viewpoints

| Name                    | Definition                                                                  |
| ----------------------- | --------------------------------------------------------------------------- |
| [Doc](viewpoint-doc.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                        | Type        | Definition                                                                                                                                               |
| ------------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| doc_local_filing_approval_id_key            | UNIQUE      | UNIQUE (approval_id)                                                                                                                                     |
| doc_local_filing_check                      | CHECK       | CHECK (((deal_receipt IS NULL) OR (mode = 'both'::text)))                                                                                                |
| doc_local_filing_check1                     | CHECK       | CHECK (((execution_id IS NULL) OR ((approval_id IS NOT NULL) AND (target IS NOT NULL) AND ((mode = 'local_only'::text) OR (deal_receipt IS NOT NULL))))) |
| doc_local_filing_claim_id_not_null          | n           | NOT NULL claim_id                                                                                                                                        |
| doc_local_filing_execution_id_key           | UNIQUE      | UNIQUE (execution_id)                                                                                                                                    |
| doc_local_filing_expires_at_not_null        | n           | NOT NULL expires_at                                                                                                                                      |
| doc_local_filing_file_not_null              | n           | NOT NULL file                                                                                                                                            |
| doc_local_filing_id_not_null                | n           | NOT NULL id                                                                                                                                              |
| doc_local_filing_link_id_not_null           | n           | NOT NULL link_id                                                                                                                                         |
| doc_local_filing_mode_check                 | CHECK       | CHECK ((mode = ANY (ARRAY['local_only'::text, 'both'::text])))                                                                                           |
| doc_local_filing_mode_not_null              | n           | NOT NULL mode                                                                                                                                            |
| doc_local_filing_owner_user_id_not_null     | n           | NOT NULL owner_user_id                                                                                                                                   |
| doc_local_filing_pkey                       | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                                         |
| doc_local_filing_requested_path_check       | CHECK       | CHECK (((length(requested_path) >= 1) AND (length(requested_path) <= 2048)))                                                                             |
| doc_local_filing_requested_path_not_null    | n           | NOT NULL requested_path                                                                                                                                  |
| doc_local_filing_turn_id_not_null           | n           | NOT NULL turn_id                                                                                                                                         |
| doc_local_filing_turn_id_owner_user_id_fkey | FOREIGN KEY | FOREIGN KEY (turn_id, owner_user_id) REFERENCES doc_turn(id, owner_user_id) ON DELETE CASCADE                                                            |

## Indexes

| Name                              | Definition                                                                                                |
| --------------------------------- | --------------------------------------------------------------------------------------------------------- |
| doc_local_filing_approval_id_key  | CREATE UNIQUE INDEX doc_local_filing_approval_id_key ON next.doc_local_filing USING btree (approval_id)   |
| doc_local_filing_execution_id_key | CREATE UNIQUE INDEX doc_local_filing_execution_id_key ON next.doc_local_filing USING btree (execution_id) |
| doc_local_filing_pkey             | CREATE UNIQUE INDEX doc_local_filing_pkey ON next.doc_local_filing USING btree (id)                       |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
