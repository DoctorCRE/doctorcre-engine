# next.deal_todo_progress

## Columns

| Name                | Type                     | Default | Nullable | Children                                                                                                                                                                              | Parents                           | Comment |
| ------------------- | ------------------------ | ------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ------- |
| changed_at          | timestamp with time zone |         | false    |                                                                                                                                                                                       |                                   |         |
| changed_by_job      | text                     |         | true     |                                                                                                                                                                                       | [next.job](next.job.md)           |         |
| changed_by_user_id  | uuid                     |         | true     |                                                                                                                                                                                       | [next.app_user](next.app_user.md) |         |
| changed_for_user_id | uuid                     |         | true     |                                                                                                                                                                                       | [next.app_user](next.app_user.md) |         |
| completed_at        | timestamp with time zone |         | true     |                                                                                                                                                                                       |                                   |         |
| deal_id             | uuid                     |         | false    | [next.deal_todo_mail_proof](next.deal_todo_mail_proof.md) [next.doc_handled_playbook_step](next.doc_handled_playbook_step.md) [next.playbook_completion](next.playbook_completion.md) | [next.deal](next.deal.md)         |         |
| result_detail       | text                     |         | true     |                                                                                                                                                                                       |                                   |         |
| result_summary      | text                     |         | true     |                                                                                                                                                                                       |                                   |         |
| settled             | boolean                  | false   | false    |                                                                                                                                                                                       |                                   |         |
| skip_reason         | text                     |         | true     |                                                                                                                                                                                       |                                   |         |
| todo_key            | text                     |         | false    | [next.deal_todo_mail_proof](next.deal_todo_mail_proof.md) [next.doc_handled_playbook_step](next.doc_handled_playbook_step.md) [next.playbook_completion](next.playbook_completion.md) | [next.todo](next.todo.md)         |         |

## Viewpoints

| Name                                | Definition                                                     |
| ----------------------------------- | -------------------------------------------------------------- |
| [Workflows](viewpoint-workflows.md) | Workflow selectors, ordered placements, and stable to-do keys. |

## Constraints

| Name                                          | Type        | Definition                                                                                                                           |
| --------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| deal_todo_progress_changed_at_not_null        | n           | NOT NULL changed_at                                                                                                                  |
| deal_todo_progress_changed_by_a_user_or_a_job | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL)))) |
| deal_todo_progress_changed_by_job_fkey        | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                    |
| deal_todo_progress_changed_by_user_id_fkey    | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                             |
| deal_todo_progress_changed_for_user_id_fkey   | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                            |
| deal_todo_progress_completed_at_check         | CHECK       | CHECK (isfinite(completed_at))                                                                                                       |
| deal_todo_progress_deal_id_fkey               | FOREIGN KEY | FOREIGN KEY (deal_id) REFERENCES deal(id)                                                                                            |
| deal_todo_progress_deal_id_not_null           | n           | NOT NULL deal_id                                                                                                                     |
| deal_todo_progress_pkey                       | PRIMARY KEY | PRIMARY KEY (deal_id, todo_key)                                                                                                      |
| deal_todo_progress_result_detail_check        | CHECK       | CHECK (((result_detail IS NULL) OR (result_detail ~ '\S'::text)))                                                                    |
| deal_todo_progress_result_summary_check       | CHECK       | CHECK (((result_summary IS NULL) OR (result_summary ~ '\S'::text)))                                                                  |
| deal_todo_progress_settled_not_null           | n           | NOT NULL settled                                                                                                                     |
| deal_todo_progress_skip_reason_check          | CHECK       | CHECK ((skip_reason ~ '\S'::text))                                                                                                   |
| deal_todo_progress_todo_key_fkey              | FOREIGN KEY | FOREIGN KEY (todo_key) REFERENCES todo(key)                                                                                          |
| deal_todo_progress_todo_key_not_null          | n           | NOT NULL todo_key                                                                                                                    |

## Indexes

| Name                    | Definition                                                                                             |
| ----------------------- | ------------------------------------------------------------------------------------------------------ |
| deal_todo_progress_pkey | CREATE UNIQUE INDEX deal_todo_progress_pkey ON next.deal_todo_progress USING btree (deal_id, todo_key) |

## Triggers

| Name          | Definition                                                                                                                                                  |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| record_change | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.deal_todo_progress FOR EACH ROW EXECUTE FUNCTION record_change('deal_id', 'todo_key') |
| stamp_change  | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.deal_todo_progress FOR EACH ROW EXECUTE FUNCTION stamp_change()                                 |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
