# next.doc_approval_request

## Columns

| Name          | Type  | Default           | Nullable | Children                            | Parents                           | Comment |
| ------------- | ----- | ----------------- | -------- | ----------------------------------- | --------------------------------- | ------- |
| capability    | text  |                   | false    |                                     |                                   |         |
| claim_id      | uuid  |                   | false    |                                     |                                   |         |
| decision      | text  |                   | true     | [next.doc_grant](next.doc_grant.md) |                                   |         |
| file_binding  | jsonb |                   | true     |                                     |                                   |         |
| id            | uuid  | gen_random_uuid() | false    | [next.doc_grant](next.doc_grant.md) |                                   |         |
| limits        | text  |                   | false    |                                     |                                   |         |
| owner_user_id | uuid  |                   | false    | [next.doc_grant](next.doc_grant.md) | [next.doc_turn](next.doc_turn.md) |         |
| target        | text  |                   | false    |                                     |                                   |         |
| turn_id       | uuid  |                   | false    |                                     | [next.doc_turn](next.doc_turn.md) |         |

## Viewpoints

| Name                    | Definition                                                                  |
| ----------------------- | --------------------------------------------------------------------------- |
| [Doc](viewpoint-doc.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                               | Type        | Definition                                                                                                 |
| -------------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------- |
| doc_approval_request_capability_check              | CHECK       | CHECK ((capability = ANY (ARRAY['file_write'::text, 'command_execution'::text, 'external_change'::text]))) |
| doc_approval_request_capability_not_null           | n           | NOT NULL capability                                                                                        |
| doc_approval_request_claim_id_not_null             | n           | NOT NULL claim_id                                                                                          |
| doc_approval_request_decision_check                | CHECK       | CHECK ((decision = ANY (ARRAY['approve'::text, 'deny'::text])))                                            |
| doc_approval_request_id_not_null                   | n           | NOT NULL id                                                                                                |
| doc_approval_request_id_owner_user_id_decision_key | UNIQUE      | UNIQUE (id, owner_user_id, decision)                                                                       |
| doc_approval_request_limits_check                  | CHECK       | CHECK (((length(btrim(limits)) >= 1) AND (length(btrim(limits)) <= 2048)))                                 |
| doc_approval_request_limits_not_null               | n           | NOT NULL limits                                                                                            |
| doc_approval_request_owner_user_id_not_null        | n           | NOT NULL owner_user_id                                                                                     |
| doc_approval_request_pkey                          | PRIMARY KEY | PRIMARY KEY (id)                                                                                           |
| doc_approval_request_target_check                  | CHECK       | CHECK (((length(btrim(target)) >= 1) AND (length(btrim(target)) <= 2048)))                                 |
| doc_approval_request_target_not_null               | n           | NOT NULL target                                                                                            |
| doc_approval_request_turn_id_not_null              | n           | NOT NULL turn_id                                                                                           |
| doc_approval_request_turn_id_owner_user_id_fkey    | FOREIGN KEY | FOREIGN KEY (turn_id, owner_user_id) REFERENCES doc_turn(id, owner_user_id) ON DELETE CASCADE              |

## Indexes

| Name                                               | Definition                                                                                                                                    |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| doc_approval_one_pending                           | CREATE UNIQUE INDEX doc_approval_one_pending ON next.doc_approval_request USING btree (turn_id, claim_id) WHERE (decision IS NULL)            |
| doc_approval_request_id_owner_user_id_decision_key | CREATE UNIQUE INDEX doc_approval_request_id_owner_user_id_decision_key ON next.doc_approval_request USING btree (id, owner_user_id, decision) |
| doc_approval_request_pkey                          | CREATE UNIQUE INDEX doc_approval_request_pkey ON next.doc_approval_request USING btree (id)                                                   |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
