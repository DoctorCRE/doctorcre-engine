# next.doc_handled_deal_fact

## Columns

| Name               | Type                     | Default           | Nullable | Extra Definition                | Children | Parents                           | Comment |
| ------------------ | ------------------------ | ----------------- | -------- | ------------------------------- | -------- | --------------------------------- | ------- |
| deal_id            | uuid                     |                   | false    |                                 |          | [next.deal](next.deal.md)         |         |
| display_value      | text                     |                   | false    |                                 |          |                                   |         |
| doc_work_id        | uuid                     |                   | false    |                                 |          | [next.doc_work](next.doc_work.md) |         |
| evidence_summary   | text                     |                   | false    |                                 |          |                                   |         |
| field_name         | text                     |                   | false    |                                 |          |                                   |         |
| filled_value       | text                     |                   | false    |                                 |          |                                   |         |
| handled_at         | timestamp with time zone | now()             | false    |                                 |          |                                   |         |
| id                 | uuid                     | gen_random_uuid() | false    |                                 |          |                                   |         |
| is_account_partner | boolean                  |                   | false    | GENERATED ALWAYS AS true STORED |          | [next.app_user](next.app_user.md) |         |
| owner_user_id      | uuid                     |                   | false    |                                 |          | [next.app_user](next.app_user.md) |         |
| source_activity_id | uuid                     |                   | true     |                                 |          | [next.activity](next.activity.md) |         |
| undone_at          | timestamp with time zone |                   | true     |                                 |          |                                   |         |
| undone_by_user_id  | uuid                     |                   | true     |                                 |          | [next.app_user](next.app_user.md) |         |

## Viewpoints

| Name                    | Definition                                                                  |
| ----------------------- | --------------------------------------------------------------------------- |
| [Doc](viewpoint-doc.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                                        | Type        | Definition                                                                                                |
| ----------------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------- |
| doc_handled_deal_fact_deal_id_fkey                          | FOREIGN KEY | FOREIGN KEY (deal_id) REFERENCES deal(id)                                                                 |
| doc_handled_deal_fact_deal_id_not_null                      | n           | NOT NULL deal_id                                                                                          |
| doc_handled_deal_fact_display_value_check                   | CHECK       | CHECK (((display_value ~ '\S'::text) AND (char_length(display_value) <= 300)))                            |
| doc_handled_deal_fact_display_value_not_null                | n           | NOT NULL display_value                                                                                    |
| doc_handled_deal_fact_doc_work_id_deal_id_field_name_key    | UNIQUE      | UNIQUE (doc_work_id, deal_id, field_name)                                                                 |
| doc_handled_deal_fact_doc_work_id_fkey                      | FOREIGN KEY | FOREIGN KEY (doc_work_id) REFERENCES doc_work(id)                                                         |
| doc_handled_deal_fact_doc_work_id_not_null                  | n           | NOT NULL doc_work_id                                                                                      |
| doc_handled_deal_fact_evidence_summary_check                | CHECK       | CHECK (((evidence_summary ~ '\S'::text) AND (char_length(evidence_summary) <= 500)))                      |
| doc_handled_deal_fact_evidence_summary_not_null             | n           | NOT NULL evidence_summary                                                                                 |
| doc_handled_deal_fact_field_name_check                      | CHECK       | CHECK ((field_name = ANY (ARRAY['kind'::text, 'reason'::text, 'market_id'::text, 'closed_value'::text]))) |
| doc_handled_deal_fact_field_name_not_null                   | n           | NOT NULL field_name                                                                                       |
| doc_handled_deal_fact_filled_value_check                    | CHECK       | CHECK (((filled_value ~ '\S'::text) AND (char_length(filled_value) <= 200)))                              |
| doc_handled_deal_fact_filled_value_not_null                 | n           | NOT NULL filled_value                                                                                     |
| doc_handled_deal_fact_handled_at_check                      | CHECK       | CHECK (isfinite(handled_at))                                                                              |
| doc_handled_deal_fact_handled_at_not_null                   | n           | NOT NULL handled_at                                                                                       |
| doc_handled_deal_fact_id_not_null                           | n           | NOT NULL id                                                                                               |
| doc_handled_deal_fact_is_account_partner_not_null           | n           | NOT NULL is_account_partner                                                                               |
| doc_handled_deal_fact_owner_user_id_is_account_partner_fkey | FOREIGN KEY | FOREIGN KEY (owner_user_id, is_account_partner) REFERENCES app_user(id, is_account_partner)               |
| doc_handled_deal_fact_owner_user_id_not_null                | n           | NOT NULL owner_user_id                                                                                    |
| doc_handled_deal_fact_pkey                                  | PRIMARY KEY | PRIMARY KEY (id)                                                                                          |
| doc_handled_deal_fact_source_activity_id_fkey               | FOREIGN KEY | FOREIGN KEY (source_activity_id) REFERENCES activity(id)                                                  |
| doc_handled_deal_fact_undone                                | CHECK       | CHECK (((undone_at IS NULL) = (undone_by_user_id IS NULL)))                                               |
| doc_handled_deal_fact_undone_at_check                       | CHECK       | CHECK (((undone_at IS NULL) OR isfinite(undone_at)))                                                      |
| doc_handled_deal_fact_undone_by_user_id_fkey                | FOREIGN KEY | FOREIGN KEY (undone_by_user_id) REFERENCES app_user(id)                                                   |

## Indexes

| Name                                                     | Definition                                                                                                                                                |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| doc_handled_deal_fact_deal                               | CREATE INDEX doc_handled_deal_fact_deal ON next.doc_handled_deal_fact USING btree (deal_id, field_name)                                                   |
| doc_handled_deal_fact_doc_work_id_deal_id_field_name_key | CREATE UNIQUE INDEX doc_handled_deal_fact_doc_work_id_deal_id_field_name_key ON next.doc_handled_deal_fact USING btree (doc_work_id, deal_id, field_name) |
| doc_handled_deal_fact_owner                              | CREATE INDEX doc_handled_deal_fact_owner ON next.doc_handled_deal_fact USING btree (owner_user_id, handled_at DESC, id DESC)                              |
| doc_handled_deal_fact_pkey                               | CREATE UNIQUE INDEX doc_handled_deal_fact_pkey ON next.doc_handled_deal_fact USING btree (id)                                                             |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
