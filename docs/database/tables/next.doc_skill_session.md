# next.doc_skill_session

## Columns

| Name               | Type                     | Default | Nullable | Extra Definition                          | Children | Parents                                                                             | Comment |
| ------------------ | ------------------------ | ------- | -------- | ----------------------------------------- | -------- | ----------------------------------------------------------------------------------- | ------- |
| completed_at       | timestamp with time zone |         | true     |                                           |          |                                                                                     |         |
| completed_position | integer                  |         | true     |                                           |          | [next.doc_turn](next.doc_turn.md)                                                   |         |
| conversation_id    | uuid                     |         | false    |                                           |          | [next.doc_conversation](next.doc_conversation.md) [next.doc_turn](next.doc_turn.md) |         |
| deal_id            | uuid                     |         | true     |                                           |          | [next.deal](next.deal.md)                                                           |         |
| lead_id            | uuid                     |         | true     |                                           |          | [next.party_role](next.party_role.md)                                               |         |
| lead_role          | text                     |         | true     | GENERATED ALWAYS AS 'lead'::text STORED   |          | [next.party_role](next.party_role.md)                                               |         |
| owner_user_id      | uuid                     |         | false    |                                           |          | [next.doc_conversation](next.doc_conversation.md)                                   |         |
| skill              | text                     |         | false    |                                           |          |                                                                                     |         |
| vendor_id          | uuid                     |         | true     |                                           |          | [next.party_role](next.party_role.md)                                               |         |
| vendor_role        | text                     |         | true     | GENERATED ALWAYS AS 'vendor'::text STORED |          | [next.party_role](next.party_role.md)                                               |         |

## Viewpoints

| Name                    | Definition                                                                  |
| ----------------------- | --------------------------------------------------------------------------- |
| [Doc](viewpoint-doc.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                       | Type        | Definition                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------ | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| doc_skill_session_completed_turn           | FOREIGN KEY | FOREIGN KEY (conversation_id, completed_position) REFERENCES doc_turn(conversation_id, "position")                                                                                                                                                                                                                                                                      |
| doc_skill_session_completion               | CHECK       | CHECK (((completed_position IS NULL) = (completed_at IS NULL)))                                                                                                                                                                                                                                                                                                         |
| doc_skill_session_conversation_id_not_null | n           | NOT NULL conversation_id                                                                                                                                                                                                                                                                                                                                                |
| doc_skill_session_deal_id_fkey             | FOREIGN KEY | FOREIGN KEY (deal_id) REFERENCES deal(id) ON DELETE CASCADE                                                                                                                                                                                                                                                                                                             |
| doc_skill_session_exact                    | UNIQUE      | UNIQUE NULLS NOT DISTINCT (owner_user_id, skill, deal_id, lead_id, vendor_id)                                                                                                                                                                                                                                                                                           |
| doc_skill_session_lead                     | FOREIGN KEY | FOREIGN KEY (lead_id, lead_role) REFERENCES party_role(party_id, role) ON DELETE CASCADE DEFERRABLE                                                                                                                                                                                                                                                                     |
| doc_skill_session_owner_chat               | FOREIGN KEY | FOREIGN KEY (conversation_id, owner_user_id) REFERENCES doc_conversation(id, owner_user_id) ON DELETE CASCADE                                                                                                                                                                                                                                                           |
| doc_skill_session_owner_user_id_not_null   | n           | NOT NULL owner_user_id                                                                                                                                                                                                                                                                                                                                                  |
| doc_skill_session_pkey                     | PRIMARY KEY | PRIMARY KEY (conversation_id)                                                                                                                                                                                                                                                                                                                                           |
| doc_skill_session_record                   | CHECK       | CHECK (((num_nonnulls(deal_id, lead_id, vendor_id) = 1) AND (((skill = ANY (ARRAY['client_website'::text, 'requirement_email'::text, 'compare_lois'::text, 'catch_me_up'::text, 'presentation'::text])) AND (deal_id IS NOT NULL)) OR ((skill = 'lead_outreach'::text) AND (lead_id IS NOT NULL)) OR ((skill = 'vendor_outreach'::text) AND (vendor_id IS NOT NULL))))) |
| doc_skill_session_skill_not_null           | n           | NOT NULL skill                                                                                                                                                                                                                                                                                                                                                          |
| doc_skill_session_vendor                   | FOREIGN KEY | FOREIGN KEY (vendor_id, vendor_role) REFERENCES party_role(party_id, role) ON DELETE CASCADE DEFERRABLE                                                                                                                                                                                                                                                                 |

## Indexes

| Name                    | Definition                                                                                                                                               |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| doc_skill_session_exact | CREATE UNIQUE INDEX doc_skill_session_exact ON next.doc_skill_session USING btree (owner_user_id, skill, deal_id, lead_id, vendor_id) NULLS NOT DISTINCT |
| doc_skill_session_pkey  | CREATE UNIQUE INDEX doc_skill_session_pkey ON next.doc_skill_session USING btree (conversation_id)                                                       |

## Triggers

| Name                        | Definition                                                                                                                                                                                                                                                                             |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| record_doc_skill_completion | CREATE TRIGGER record_doc_skill_completion AFTER UPDATE OF completed_position ON next.doc_skill_session FOR EACH ROW WHEN (((new.completed_position IS NOT NULL) AND (new.completed_position IS DISTINCT FROM old.completed_position))) EXECUTE FUNCTION record_doc_skill_completion() |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
