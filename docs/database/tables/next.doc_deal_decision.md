# next.doc_deal_decision

## Columns

| Name              | Type   | Default | Nullable | Children | Parents                                                                                                                   | Comment |
| ----------------- | ------ | ------- | -------- | -------- | ------------------------------------------------------------------------------------------------------------------------- | ------- |
| activity_id       | uuid   |         | false    |          | [next.activity](next.activity.md)                                                                                         |         |
| basis_hash        | text   |         | true     |          |                                                                                                                           |         |
| client_turn_id    | uuid   |         | true     |          | [next.doc_email_draft](next.doc_email_draft.md)                                                                           |         |
| deal_id           | uuid   |         | false    |          | [next.deal](next.deal.md)                                                                                                 |         |
| note_change_id    | bigint |         | true     |          | [next.change](next.change.md)                                                                                             |         |
| owner_user_id     | uuid   |         | false    |          | [next.app_user](next.app_user.md) [next.doc_email_draft](next.doc_email_draft.md) [next.reply_draft](next.reply_draft.md) |         |
| reply_id          | uuid   |         | true     |          | [next.reply_draft](next.reply_draft.md)                                                                                   |         |
| source_session_id | uuid   |         | true     |          |                                                                                                                           |         |

## Viewpoints

| Name                    | Definition                                                                  |
| ----------------------- | --------------------------------------------------------------------------- |
| [Doc](viewpoint-doc.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                                | Type        | Definition                                                                                |
| --------------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------- |
| doc_deal_decision_activity_id_deal_id_key           | UNIQUE      | UNIQUE (activity_id, deal_id)                                                             |
| doc_deal_decision_activity_id_fkey                  | FOREIGN KEY | FOREIGN KEY (activity_id) REFERENCES activity(id)                                         |
| doc_deal_decision_activity_id_not_null              | n           | NOT NULL activity_id                                                                      |
| doc_deal_decision_basis_hash_check                  | CHECK       | CHECK ((basis_hash ~ '^[0-9a-f]{64}$'::text))                                             |
| doc_deal_decision_check                             | CHECK       | CHECK (((basis_hash IS NOT NULL) OR (num_nonnulls(reply_id, client_turn_id) = 0)))        |
| doc_deal_decision_check1                            | CHECK       | CHECK (((source_session_id IS NULL) OR (num_nonnulls(reply_id, note_change_id) = 0)))     |
| doc_deal_decision_client_turn_id_key                | UNIQUE      | UNIQUE (client_turn_id)                                                                   |
| doc_deal_decision_client_turn_id_owner_user_id_fkey | FOREIGN KEY | FOREIGN KEY (client_turn_id, owner_user_id) REFERENCES doc_email_draft(id, owner_user_id) |
| doc_deal_decision_deal_id_fkey                      | FOREIGN KEY | FOREIGN KEY (deal_id) REFERENCES deal(id)                                                 |
| doc_deal_decision_deal_id_not_null                  | n           | NOT NULL deal_id                                                                          |
| doc_deal_decision_note_change_id_fkey               | FOREIGN KEY | FOREIGN KEY (note_change_id) REFERENCES change(id)                                        |
| doc_deal_decision_owner_user_id_fkey                | FOREIGN KEY | FOREIGN KEY (owner_user_id) REFERENCES app_user(id)                                       |
| doc_deal_decision_owner_user_id_not_null            | n           | NOT NULL owner_user_id                                                                    |
| doc_deal_decision_pkey                              | PRIMARY KEY | PRIMARY KEY (owner_user_id, activity_id, deal_id)                                         |
| doc_deal_decision_reply_id_key                      | UNIQUE      | UNIQUE (reply_id)                                                                         |
| doc_deal_decision_reply_id_owner_user_id_fkey       | FOREIGN KEY | FOREIGN KEY (reply_id, owner_user_id) REFERENCES reply_draft(id, owner_user_id)           |
| doc_deal_decision_source_session_id_deal_id_key     | UNIQUE      | UNIQUE (source_session_id, deal_id)                                                       |

## Indexes

| Name                                            | Definition                                                                                                                             |
| ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| doc_deal_decision_activity_id_deal_id_key       | CREATE UNIQUE INDEX doc_deal_decision_activity_id_deal_id_key ON next.doc_deal_decision USING btree (activity_id, deal_id)             |
| doc_deal_decision_client_turn_id_key            | CREATE UNIQUE INDEX doc_deal_decision_client_turn_id_key ON next.doc_deal_decision USING btree (client_turn_id)                        |
| doc_deal_decision_pkey                          | CREATE UNIQUE INDEX doc_deal_decision_pkey ON next.doc_deal_decision USING btree (owner_user_id, activity_id, deal_id)                 |
| doc_deal_decision_reply_id_key                  | CREATE UNIQUE INDEX doc_deal_decision_reply_id_key ON next.doc_deal_decision USING btree (reply_id)                                    |
| doc_deal_decision_source_session_id_deal_id_key | CREATE UNIQUE INDEX doc_deal_decision_source_session_id_deal_id_key ON next.doc_deal_decision USING btree (source_session_id, deal_id) |

## Triggers

| Name                      | Definition                                                                                                                                 |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| check_doc_decision_source | CREATE TRIGGER check_doc_decision_source BEFORE INSERT ON next.doc_deal_decision FOR EACH ROW EXECUTE FUNCTION check_doc_decision_source() |
| keep_doc_decision_links   | CREATE TRIGGER keep_doc_decision_links BEFORE UPDATE ON next.doc_deal_decision FOR EACH ROW EXECUTE FUNCTION keep_doc_decision_links()     |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
