# next.doc_debrief_draft

## Columns

| Name               | Type          | Default | Nullable | Children | Parents                                                                           | Comment |
| ------------------ | ------------- | ------- | -------- | -------- | --------------------------------------------------------------------------------- | ------- |
| body               | text          |         | false    |          |                                                                                   |         |
| debrief_id         | uuid          |         | false    |          | [next.doc_turn](next.doc_turn.md)                                                 |         |
| draft_turn_id      | uuid          |         | true     |          | [next.doc_email_draft](next.doc_email_draft.md)                                   |         |
| line_id            | text          |         | false    |          |                                                                                   |         |
| owner_user_id      | uuid          |         | false    |          | [next.doc_email_draft](next.doc_email_draft.md) [next.doc_turn](next.doc_turn.md) |         |
| recipient          | email_address |         | false    |          |                                                                                   |         |
| recipient_party_id | uuid          |         | false    |          | [next.party](next.party.md)                                                       |         |
| stop_ids           | text[]        |         | false    |          |                                                                                   |         |
| subject            | text          |         | false    |          |                                                                                   |         |

## Viewpoints

| Name                    | Definition                                                                  |
| ----------------------- | --------------------------------------------------------------------------- |
| [Doc](viewpoint-doc.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                               | Type        | Definition                                                                               |
| -------------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------- |
| doc_debrief_draft_body_check                       | CHECK       | CHECK ((body ~ '\S'::text))                                                              |
| doc_debrief_draft_body_not_null                    | n           | NOT NULL body                                                                            |
| doc_debrief_draft_debrief_id_not_null              | n           | NOT NULL debrief_id                                                                      |
| doc_debrief_draft_debrief_id_owner_user_id_fkey    | FOREIGN KEY | FOREIGN KEY (debrief_id, owner_user_id) REFERENCES doc_turn(id, owner_user_id)           |
| doc_debrief_draft_draft_turn_id_key                | UNIQUE      | UNIQUE (draft_turn_id)                                                                   |
| doc_debrief_draft_draft_turn_id_owner_user_id_fkey | FOREIGN KEY | FOREIGN KEY (draft_turn_id, owner_user_id) REFERENCES doc_email_draft(id, owner_user_id) |
| doc_debrief_draft_line_id_check                    | CHECK       | CHECK ((line_id ~ '\S'::text))                                                           |
| doc_debrief_draft_line_id_not_null                 | n           | NOT NULL line_id                                                                         |
| doc_debrief_draft_owner_user_id_not_null           | n           | NOT NULL owner_user_id                                                                   |
| doc_debrief_draft_pkey                             | PRIMARY KEY | PRIMARY KEY (debrief_id, line_id)                                                        |
| doc_debrief_draft_recipient_not_null               | n           | NOT NULL recipient                                                                       |
| doc_debrief_draft_recipient_party_id_fkey          | FOREIGN KEY | FOREIGN KEY (recipient_party_id) REFERENCES party(id)                                    |
| doc_debrief_draft_recipient_party_id_not_null      | n           | NOT NULL recipient_party_id                                                              |
| doc_debrief_draft_stop_ids_check                   | CHECK       | CHECK (((cardinality(stop_ids) > 0) AND (array_position(stop_ids, NULL::text) IS NULL))) |
| doc_debrief_draft_stop_ids_not_null                | n           | NOT NULL stop_ids                                                                        |
| doc_debrief_draft_subject_check                    | CHECK       | CHECK (((subject ~ '\S'::text) AND (char_length(subject) <= 998)))                       |
| doc_debrief_draft_subject_not_null                 | n           | NOT NULL subject                                                                         |

## Indexes

| Name                                | Definition                                                                                                    |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| doc_debrief_draft_draft_turn_id_key | CREATE UNIQUE INDEX doc_debrief_draft_draft_turn_id_key ON next.doc_debrief_draft USING btree (draft_turn_id) |
| doc_debrief_draft_pkey              | CREATE UNIQUE INDEX doc_debrief_draft_pkey ON next.doc_debrief_draft USING btree (debrief_id, line_id)        |

## Triggers

| Name                    | Definition                                                                                                                             |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| keep_doc_decision_links | CREATE TRIGGER keep_doc_decision_links BEFORE UPDATE ON next.doc_debrief_draft FOR EACH ROW EXECUTE FUNCTION keep_doc_decision_links() |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
