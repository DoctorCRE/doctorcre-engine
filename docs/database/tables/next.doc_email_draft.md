# next.doc_email_draft

## Columns

| Name            | Type            | Default      | Nullable | Children                                                | Parents                                                                             | Comment |
| --------------- | --------------- | ------------ | -------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------- |
| approval_id     | uuid            |              | true     |                                                         | [next.save_receipt](next.save_receipt.md)                                           |         |
| body            | text            |              | false    |                                                         |                                                                                     |         |
| conversation_id | uuid            |              | false    |                                                         | [next.doc_conversation](next.doc_conversation.md)                                   |         |
| document_ids    | uuid[]          | '{}'::uuid[] | false    |                                                         |                                                                                     |         |
| id              | uuid            |              | false    | [next.reply_draft_release](next.reply_draft_release.md) | [next.doc_turn](next.doc_turn.md)                                                   |         |
| owner_user_id   | uuid            |              | false    | [next.reply_draft_release](next.reply_draft_release.md) | [next.doc_conversation](next.doc_conversation.md) [next.doc_turn](next.doc_turn.md) |         |
| plan_line_key   | uuid            |              | true     |                                                         | [next.save_receipt](next.save_receipt.md)                                           |         |
| recipients      | email_address[] |              | false    |                                                         |                                                                                     |         |
| subject         | text            |              | false    |                                                         |                                                                                     |         |
| target_id       | uuid            |              | false    |                                                         |                                                                                     |         |
| target_kind     | text            |              | false    |                                                         |                                                                                     |         |
| version         | integer         | 1            | false    |                                                         |                                                                                     |         |

## Viewpoints

| Name                    | Definition                                                                  |
| ----------------------- | --------------------------------------------------------------------------- |
| [Doc](viewpoint-doc.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                               | Type        | Definition                                                                                                                                                                                                            |
| -------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| doc_email_approval_copies                          | TRIGGER     | CREATE CONSTRAINT TRIGGER doc_email_approval_copies AFTER UPDATE ON next.doc_email_draft DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((new.approval_id IS NOT NULL)) EXECUTE FUNCTION doc_email_approval_copies() |
| doc_email_draft_approval_id_fkey                   | FOREIGN KEY | FOREIGN KEY (approval_id) REFERENCES save_receipt(idempotency_key) DEFERRABLE INITIALLY DEFERRED                                                                                                                      |
| doc_email_draft_approval_id_key                    | UNIQUE      | UNIQUE (approval_id)                                                                                                                                                                                                  |
| doc_email_draft_body_check                         | CHECK       | CHECK ((body ~ '\S'::text))                                                                                                                                                                                           |
| doc_email_draft_body_not_null                      | n           | NOT NULL body                                                                                                                                                                                                         |
| doc_email_draft_conversation_id_not_null           | n           | NOT NULL conversation_id                                                                                                                                                                                              |
| doc_email_draft_conversation_id_owner_user_id_fkey | FOREIGN KEY | FOREIGN KEY (conversation_id, owner_user_id) REFERENCES doc_conversation(id, owner_user_id)                                                                                                                           |
| doc_email_draft_document_ids_check                 | CHECK       | CHECK (((cardinality(document_ids) <= 10) AND (array_position(document_ids, NULL::uuid) IS NULL)))                                                                                                                    |
| doc_email_draft_document_ids_not_null              | n           | NOT NULL document_ids                                                                                                                                                                                                 |
| doc_email_draft_id_not_null                        | n           | NOT NULL id                                                                                                                                                                                                           |
| doc_email_draft_id_owner_user_id_fkey              | FOREIGN KEY | FOREIGN KEY (id, owner_user_id) REFERENCES doc_turn(id, owner_user_id)                                                                                                                                                |
| doc_email_draft_id_owner_user_id_key               | UNIQUE      | UNIQUE (id, owner_user_id)                                                                                                                                                                                            |
| doc_email_draft_owner_user_id_not_null             | n           | NOT NULL owner_user_id                                                                                                                                                                                                |
| doc_email_draft_pkey                               | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                                                                                                      |
| doc_email_draft_plan_line_key_fkey                 | FOREIGN KEY | FOREIGN KEY (plan_line_key) REFERENCES save_receipt(idempotency_key)                                                                                                                                                  |
| doc_email_draft_recipients_check                   | CHECK       | CHECK ((((cardinality(recipients) >= 1) AND (cardinality(recipients) <= 50)) AND (array_position(recipients, (NULL::text)::email_address) IS NULL)))                                                                  |
| doc_email_draft_recipients_not_null                | n           | NOT NULL recipients                                                                                                                                                                                                   |
| doc_email_draft_subject_check                      | CHECK       | CHECK (((subject ~ '\S'::text) AND (char_length(subject) <= 998)))                                                                                                                                                    |
| doc_email_draft_subject_not_null                   | n           | NOT NULL subject                                                                                                                                                                                                      |
| doc_email_draft_target_id_not_null                 | n           | NOT NULL target_id                                                                                                                                                                                                    |
| doc_email_draft_target_kind_check                  | CHECK       | CHECK ((target_kind = ANY (ARRAY['deal'::text, 'lead'::text, 'vendor'::text])))                                                                                                                                       |
| doc_email_draft_target_kind_not_null               | n           | NOT NULL target_kind                                                                                                                                                                                                  |
| doc_email_draft_version_check                      | CHECK       | CHECK ((version > 0))                                                                                                                                                                                                 |
| doc_email_draft_version_not_null                   | n           | NOT NULL version                                                                                                                                                                                                      |

## Indexes

| Name                                 | Definition                                                                                                       |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| doc_email_draft_approval_id_key      | CREATE UNIQUE INDEX doc_email_draft_approval_id_key ON next.doc_email_draft USING btree (approval_id)            |
| doc_email_draft_conversation         | CREATE INDEX doc_email_draft_conversation ON next.doc_email_draft USING btree (conversation_id)                  |
| doc_email_draft_id_owner_user_id_key | CREATE UNIQUE INDEX doc_email_draft_id_owner_user_id_key ON next.doc_email_draft USING btree (id, owner_user_id) |
| doc_email_draft_pkey                 | CREATE UNIQUE INDEX doc_email_draft_pkey ON next.doc_email_draft USING btree (id)                                |

## Triggers

| Name                      | Definition                                                                                                                                                                                                            |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| doc_email_approval_copies | CREATE CONSTRAINT TRIGGER doc_email_approval_copies AFTER UPDATE ON next.doc_email_draft DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((new.approval_id IS NOT NULL)) EXECUTE FUNCTION doc_email_approval_copies() |
| doc_email_draft_facts     | CREATE TRIGGER doc_email_draft_facts BEFORE INSERT OR UPDATE ON next.doc_email_draft FOR EACH ROW EXECUTE FUNCTION keep_doc_email_draft()                                                                             |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
