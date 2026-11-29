# next.playbook_completion

## Columns

| Name                | Type                     | Default           | Nullable | Children | Parents                                                                                           | Comment |
| ------------------- | ------------------------ | ----------------- | -------- | -------- | ------------------------------------------------------------------------------------------------- | ------- |
| changed_at          | timestamp with time zone |                   | false    |          |                                                                                                   |         |
| changed_by_job      | text                     |                   | true     |          | [next.job](next.job.md)                                                                           |         |
| changed_by_user_id  | uuid                     |                   | true     |          | [next.app_user](next.app_user.md)                                                                 |         |
| changed_for_user_id | uuid                     |                   | true     |          | [next.app_user](next.app_user.md)                                                                 |         |
| completed_at        | timestamp with time zone |                   | false    |          |                                                                                                   |         |
| deal_id             | uuid                     |                   | false    |          | [next.deal_todo_progress](next.deal_todo_progress.md)                                             |         |
| id                  | uuid                     | gen_random_uuid() | false    |          |                                                                                                   |         |
| todo_key            | text                     |                   | false    |          | [next.deal_todo_progress](next.deal_todo_progress.md) [next.playbook_step](next.playbook_step.md) |         |
| version             | integer                  |                   | false    |          | [next.playbook_step](next.playbook_step.md)                                                       |         |
| workflow_id         | uuid                     |                   | false    |          | [next.playbook_step](next.playbook_step.md)                                                       |         |

## Viewpoints

| Name                                | Definition                                                     |
| ----------------------------------- | -------------------------------------------------------------- |
| [Workflows](viewpoint-workflows.md) | Workflow selectors, ordered placements, and stable to-do keys. |

## Constraints

| Name                                                  | Type        | Definition                                                                                                                           |
| ----------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| playbook_completion_changed_at_not_null               | n           | NOT NULL changed_at                                                                                                                  |
| playbook_completion_changed_by_a_user_or_a_job        | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL)))) |
| playbook_completion_changed_by_job_fkey               | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                    |
| playbook_completion_changed_by_user_id_fkey           | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                             |
| playbook_completion_changed_for_user_id_fkey          | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                            |
| playbook_completion_completed_at_check                | CHECK       | CHECK (isfinite(completed_at))                                                                                                       |
| playbook_completion_completed_at_not_null             | n           | NOT NULL completed_at                                                                                                                |
| playbook_completion_deal_id_not_null                  | n           | NOT NULL deal_id                                                                                                                     |
| playbook_completion_deal_id_todo_key_fkey             | FOREIGN KEY | FOREIGN KEY (deal_id, todo_key) REFERENCES deal_todo_progress(deal_id, todo_key)                                                     |
| playbook_completion_id_not_null                       | n           | NOT NULL id                                                                                                                          |
| playbook_completion_pkey                              | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                     |
| playbook_completion_todo_key_not_null                 | n           | NOT NULL todo_key                                                                                                                    |
| playbook_completion_version_not_null                  | n           | NOT NULL version                                                                                                                     |
| playbook_completion_workflow_id_not_null              | n           | NOT NULL workflow_id                                                                                                                 |
| playbook_completion_workflow_id_version_todo_key_fkey | FOREIGN KEY | FOREIGN KEY (workflow_id, version, todo_key) REFERENCES playbook_step(workflow_id, version, todo_key)                                |

## Indexes

| Name                     | Definition                                                                                |
| ------------------------ | ----------------------------------------------------------------------------------------- |
| playbook_completion_pkey | CREATE UNIQUE INDEX playbook_completion_pkey ON next.playbook_completion USING btree (id) |

## Triggers

| Name                       | Definition                                                                                                                                     |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| record_change              | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.playbook_completion FOR EACH ROW EXECUTE FUNCTION record_change('id')    |
| record_playbook_completion | CREATE TRIGGER record_playbook_completion BEFORE INSERT ON next.playbook_completion FOR EACH ROW EXECUTE FUNCTION record_playbook_completion() |
| stamp_change               | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.playbook_completion FOR EACH ROW EXECUTE FUNCTION stamp_change()                   |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
