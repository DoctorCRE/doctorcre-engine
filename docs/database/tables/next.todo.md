# next.todo

## Columns

| Name                | Type                     | Default | Nullable | Children                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Parents                           | Comment |
| ------------------- | ------------------------ | ------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ------- |
| changed_at          | timestamp with time zone |         | false    |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |                                   |         |
| changed_by_job      | text                     |         | true     |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | [next.job](next.job.md)           |         |
| changed_by_user_id  | uuid                     |         | true     |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | [next.app_user](next.app_user.md) |         |
| changed_for_user_id | uuid                     |         | true     |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | [next.app_user](next.app_user.md) |         |
| completion_mode     | text                     |         | false    |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |                                   |         |
| key                 | text                     |         | false    | [next.call_purpose](next.call_purpose.md) [next.company_document_template](next.company_document_template.md) [next.deal_plan_date](next.deal_plan_date.md) [next.deal_todo_progress](next.deal_todo_progress.md) [next.doc_handled_playbook_step](next.doc_handled_playbook_step.md) [next.knowledge_scope](next.knowledge_scope.md) [next.playbook_override](next.playbook_override.md) [next.playbook_step](next.playbook_step.md) [next.proposal](next.proposal.md) [next.typical_length](next.typical_length.md) |                                   |         |

## Viewpoints

| Name                                | Definition                                                     |
| ----------------------------------- | -------------------------------------------------------------- |
| [Workflows](viewpoint-workflows.md) | Workflow selectors, ordered placements, and stable to-do keys. |

## Constraints

| Name                            | Type        | Definition                                                                                                                           |
| ------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| todo_changed_at_not_null        | n           | NOT NULL changed_at                                                                                                                  |
| todo_changed_by_a_user_or_a_job | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL)))) |
| todo_changed_by_job_fkey        | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                    |
| todo_changed_by_user_id_fkey    | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                             |
| todo_changed_for_user_id_fkey   | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                            |
| todo_completion_mode_check      | CHECK       | CHECK ((completion_mode = ANY (ARRAY['evidence'::text, 'partner_checked'::text, 'timing_only'::text])))                              |
| todo_completion_mode_not_null   | n           | NOT NULL completion_mode                                                                                                             |
| todo_key_check                  | CHECK       | CHECK ((key ~ '^[a-z][a-z0-9_]*$'::text))                                                                                            |
| todo_key_not_null               | n           | NOT NULL key                                                                                                                         |
| todo_pkey                       | PRIMARY KEY | PRIMARY KEY (key)                                                                                                                    |

## Indexes

| Name      | Definition                                                   |
| --------- | ------------------------------------------------------------ |
| todo_pkey | CREATE UNIQUE INDEX todo_pkey ON next.todo USING btree (key) |

## Triggers

| Name          | Definition                                                                                                                    |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| guard_todo    | CREATE TRIGGER guard_todo BEFORE DELETE OR UPDATE ON next.todo FOR EACH ROW EXECUTE FUNCTION guard_todo()                     |
| record_change | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.todo FOR EACH ROW EXECUTE FUNCTION record_change('key') |
| stamp_change  | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.todo FOR EACH ROW EXECUTE FUNCTION stamp_change()                 |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
