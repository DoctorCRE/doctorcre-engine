# next.call_capture_effect

## Columns

| Name               | Type                     | Default | Nullable | Children | Parents                                                                                                           | Comment |
| ------------------ | ------------------------ | ------- | -------- | -------- | ----------------------------------------------------------------------------------------------------------------- | ------- |
| applied            | jsonb                    |         | true     |          |                                                                                                                   |         |
| content_hash       | text                     |         | true     |          |                                                                                                                   |         |
| deal_id            | uuid                     |         | false    |          | [next.call_capture_deal](next.call_capture_deal.md) [next.call_capture_recipient](next.call_capture_recipient.md) |         |
| draft_decision     | text                     |         | true     |          |                                                                                                                   |         |
| effect_key         | text                     |         | false    |          |                                                                                                                   |         |
| kind               | text                     |         | false    |          |                                                                                                                   |         |
| payload            | jsonb                    |         | false    |          |                                                                                                                   |         |
| proposal_id        | uuid                     |         | true     |          | [next.proposal](next.proposal.md)                                                                                 |         |
| recipient_party_id | uuid                     |         | true     |          | [next.call_capture_recipient](next.call_capture_recipient.md)                                                     |         |
| refusal            | text                     |         | true     |          |                                                                                                                   |         |
| source_session_id  | uuid                     |         | false    |          | [next.call_capture_deal](next.call_capture_deal.md) [next.call_capture_recipient](next.call_capture_recipient.md) |         |
| undone_at          | timestamp with time zone |         | true     |          |                                                                                                                   |         |

## Viewpoints

| Name                              | Definition                                                                  |
| --------------------------------- | --------------------------------------------------------------------------- |
| [Activity](viewpoint-activity.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                                            | Type        | Definition                                                                                                                           |
| --------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| call_capture_effect_applied_check                               | CHECK       | CHECK ((jsonb_typeof(applied) = 'object'::text))                                                                                     |
| call_capture_effect_check                                       | CHECK       | CHECK (((undone_at IS NULL) OR (applied IS NOT NULL)))                                                                               |
| call_capture_effect_check1                                      | CHECK       | CHECK (((kind = 'email_draft'::text) = (recipient_party_id IS NOT NULL)))                                                            |
| call_capture_effect_check2                                      | CHECK       | CHECK (((kind = 'email_draft'::text) = (content_hash IS NOT NULL)))                                                                  |
| call_capture_effect_check3                                      | CHECK       | CHECK (((kind = 'email_draft'::text) OR (draft_decision IS NULL)))                                                                   |
| call_capture_effect_check4                                      | CHECK       | CHECK (((kind <> 'email_draft'::text) OR (num_nonnulls(proposal_id, applied) = 0)))                                                  |
| call_capture_effect_check5                                      | CHECK       | CHECK ((num_nonnulls(proposal_id, applied, refusal) <= 1))                                                                           |
| call_capture_effect_content_hash_check                          | CHECK       | CHECK ((content_hash ~ '^[a-f0-9]{64}$'::text))                                                                                      |
| call_capture_effect_deal_id_not_null                            | n           | NOT NULL deal_id                                                                                                                     |
| call_capture_effect_draft_decision_check                        | CHECK       | CHECK ((draft_decision = ANY (ARRAY['approved'::text, 'dismissed'::text])))                                                          |
| call_capture_effect_effect_key_check                            | CHECK       | CHECK ((effect_key ~ '^[a-zA-Z0-9_:-]{1,100}$'::text))                                                                               |
| call_capture_effect_effect_key_not_null                         | n           | NOT NULL effect_key                                                                                                                  |
| call_capture_effect_kind_check                                  | CHECK       | CHECK ((kind = ANY (ARRAY['log_call'::text, 'next_step'::text, 'phase_move'::text, 'email_draft'::text])))                           |
| call_capture_effect_kind_not_null                               | n           | NOT NULL kind                                                                                                                        |
| call_capture_effect_payload_check                               | CHECK       | CHECK ((jsonb_typeof(payload) = 'object'::text))                                                                                     |
| call_capture_effect_payload_not_null                            | n           | NOT NULL payload                                                                                                                     |
| call_capture_effect_pkey                                        | PRIMARY KEY | PRIMARY KEY (source_session_id, effect_key)                                                                                          |
| call_capture_effect_proposal_id_fkey                            | FOREIGN KEY | FOREIGN KEY (proposal_id) REFERENCES proposal(id)                                                                                    |
| call_capture_effect_source_session_id_deal_id_fkey              | FOREIGN KEY | FOREIGN KEY (source_session_id, deal_id) REFERENCES call_capture_deal(source_session_id, deal_id)                                    |
| call_capture_effect_source_session_id_deal_id_recipient_pa_fkey | FOREIGN KEY | FOREIGN KEY (source_session_id, deal_id, recipient_party_id) REFERENCES call_capture_recipient(source_session_id, deal_id, party_id) |
| call_capture_effect_source_session_id_not_null                  | n           | NOT NULL source_session_id                                                                                                           |

## Indexes

| Name                     | Definition                                                                                                           |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| call_capture_effect_pkey | CREATE UNIQUE INDEX call_capture_effect_pkey ON next.call_capture_effect USING btree (source_session_id, effect_key) |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
