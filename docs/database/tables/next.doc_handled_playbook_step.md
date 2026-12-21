# next.doc_handled_playbook_step

## Columns

| Name               | Type                     | Default           | Nullable | Extra Definition                | Children | Parents                                                                         | Comment |
| ------------------ | ------------------------ | ----------------- | -------- | ------------------------------- | -------- | ------------------------------------------------------------------------------- | ------- |
| completed_at       | timestamp with time zone |                   | false    |                                 |          |                                                                                 |         |
| deal_id            | uuid                     |                   | false    |                                 |          | [next.deal](next.deal.md) [next.deal_todo_progress](next.deal_todo_progress.md) |         |
| doc_work_id        | uuid                     |                   | false    |                                 |          | [next.doc_work](next.doc_work.md)                                               |         |
| handled_at         | timestamp with time zone | now()             | false    |                                 |          |                                                                                 |         |
| id                 | uuid                     | gen_random_uuid() | false    |                                 |          |                                                                                 |         |
| is_account_partner | boolean                  |                   | false    | GENERATED ALWAYS AS true STORED |          | [next.app_user](next.app_user.md)                                               |         |
| owner_user_id      | uuid                     |                   | false    |                                 |          | [next.app_user](next.app_user.md)                                               |         |
| result_detail      | text                     |                   | false    |                                 |          |                                                                                 |         |
| result_summary     | text                     |                   | false    |                                 |          |                                                                                 |         |
| source_activity_id | uuid                     |                   | true     |                                 |          | [next.activity](next.activity.md)                                               |         |
| todo_key           | text                     |                   | false    |                                 |          | [next.deal_todo_progress](next.deal_todo_progress.md) [next.todo](next.todo.md) |         |
| undone_at          | timestamp with time zone |                   | true     |                                 |          |                                                                                 |         |
| undone_by_user_id  | uuid                     |                   | true     |                                 |          | [next.app_user](next.app_user.md)                                               |         |

## Viewpoints

| Name                    | Definition                                                                  |
| ----------------------- | --------------------------------------------------------------------------- |
| [Doc](viewpoint-doc.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                                            | Type        | Definition                                                                                  |
| --------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------- |
| doc_handled_playbook_step_completed_at_check                    | CHECK       | CHECK (isfinite(completed_at))                                                              |
| doc_handled_playbook_step_completed_at_not_null                 | n           | NOT NULL completed_at                                                                       |
| doc_handled_playbook_step_deal_id_fkey                          | FOREIGN KEY | FOREIGN KEY (deal_id) REFERENCES deal(id)                                                   |
| doc_handled_playbook_step_deal_id_not_null                      | n           | NOT NULL deal_id                                                                            |
| doc_handled_playbook_step_deal_id_todo_key_fkey                 | FOREIGN KEY | FOREIGN KEY (deal_id, todo_key) REFERENCES deal_todo_progress(deal_id, todo_key)            |
| doc_handled_playbook_step_doc_work_id_deal_id_todo_key_key      | UNIQUE      | UNIQUE (doc_work_id, deal_id, todo_key)                                                     |
| doc_handled_playbook_step_doc_work_id_fkey                      | FOREIGN KEY | FOREIGN KEY (doc_work_id) REFERENCES doc_work(id)                                           |
| doc_handled_playbook_step_doc_work_id_not_null                  | n           | NOT NULL doc_work_id                                                                        |
| doc_handled_playbook_step_handled_at_check                      | CHECK       | CHECK (isfinite(handled_at))                                                                |
| doc_handled_playbook_step_handled_at_not_null                   | n           | NOT NULL handled_at                                                                         |
| doc_handled_playbook_step_id_not_null                           | n           | NOT NULL id                                                                                 |
| doc_handled_playbook_step_is_account_partner_not_null           | n           | NOT NULL is_account_partner                                                                 |
| doc_handled_playbook_step_owner_user_id_is_account_partner_fkey | FOREIGN KEY | FOREIGN KEY (owner_user_id, is_account_partner) REFERENCES app_user(id, is_account_partner) |
| doc_handled_playbook_step_owner_user_id_not_null                | n           | NOT NULL owner_user_id                                                                      |
| doc_handled_playbook_step_pkey                                  | PRIMARY KEY | PRIMARY KEY (id)                                                                            |
| doc_handled_playbook_step_result_detail_check                   | CHECK       | CHECK (((result_detail ~ '\S'::text) AND (char_length(result_detail) <= 2000)))             |
| doc_handled_playbook_step_result_detail_not_null                | n           | NOT NULL result_detail                                                                      |
| doc_handled_playbook_step_result_summary_check                  | CHECK       | CHECK (((result_summary ~ '\S'::text) AND (char_length(result_summary) <= 300)))            |
| doc_handled_playbook_step_result_summary_not_null               | n           | NOT NULL result_summary                                                                     |
| doc_handled_playbook_step_source_activity_id_fkey               | FOREIGN KEY | FOREIGN KEY (source_activity_id) REFERENCES activity(id)                                    |
| doc_handled_playbook_step_todo_key_fkey                         | FOREIGN KEY | FOREIGN KEY (todo_key) REFERENCES todo(key)                                                 |
| doc_handled_playbook_step_todo_key_not_null                     | n           | NOT NULL todo_key                                                                           |
| doc_handled_playbook_step_undone                                | CHECK       | CHECK (((undone_at IS NULL) = (undone_by_user_id IS NULL)))                                 |
| doc_handled_playbook_step_undone_at_check                       | CHECK       | CHECK (((undone_at IS NULL) OR isfinite(undone_at)))                                        |
| doc_handled_playbook_step_undone_by_user_id_fkey                | FOREIGN KEY | FOREIGN KEY (undone_by_user_id) REFERENCES app_user(id)                                     |

## Indexes

| Name                                                       | Definition                                                                                                                                                    |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| doc_handled_playbook_step_doc_work_id_deal_id_todo_key_key | CREATE UNIQUE INDEX doc_handled_playbook_step_doc_work_id_deal_id_todo_key_key ON next.doc_handled_playbook_step USING btree (doc_work_id, deal_id, todo_key) |
| doc_handled_playbook_step_owner                            | CREATE INDEX doc_handled_playbook_step_owner ON next.doc_handled_playbook_step USING btree (owner_user_id, handled_at DESC, id DESC)                          |
| doc_handled_playbook_step_pkey                             | CREATE UNIQUE INDEX doc_handled_playbook_step_pkey ON next.doc_handled_playbook_step USING btree (id)                                                         |
| doc_handled_playbook_step_progress                         | CREATE INDEX doc_handled_playbook_step_progress ON next.doc_handled_playbook_step USING btree (deal_id, todo_key)                                             |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
