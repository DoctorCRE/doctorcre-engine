# next.playbook_step

## Columns

| Name                | Type                     | Default         | Nullable | Children                                                                                                          | Parents                                                                                 | Comment |
| ------------------- | ------------------------ | --------------- | -------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------- |
| changed_at          | timestamp with time zone |                 | false    |                                                                                                                   |                                                                                         |         |
| changed_by_job      | text                     |                 | true     |                                                                                                                   | [next.job](next.job.md)                                                                 |         |
| changed_by_user_id  | uuid                     |                 | true     |                                                                                                                   | [next.app_user](next.app_user.md)                                                       |         |
| changed_for_user_id | uuid                     |                 | true     |                                                                                                                   | [next.app_user](next.app_user.md)                                                       |         |
| coaching            | text[]                   | '{}'::text[]    | false    |                                                                                                                   |                                                                                         |         |
| common              | boolean                  |                 | false    |                                                                                                                   |                                                                                         |         |
| label               | text                     |                 | false    |                                                                                                                   |                                                                                         |         |
| notes               | text                     |                 | true     |                                                                                                                   |                                                                                         |         |
| owner_role          | text                     | 'partner'::text | false    |                                                                                                                   |                                                                                         |         |
| phase               | text                     |                 | false    |                                                                                                                   | [next.phase](next.phase.md)                                                             |         |
| position            | integer                  |                 | false    |                                                                                                                   |                                                                                         |         |
| resources           | jsonb                    | '[]'::jsonb     | false    |                                                                                                                   |                                                                                         |         |
| subtasks            | text[]                   | '{}'::text[]    | false    |                                                                                                                   |                                                                                         |         |
| todo_key            | text                     |                 | false    | [next.deal_todo_mail_proof](next.deal_todo_mail_proof.md) [next.playbook_completion](next.playbook_completion.md) | [next.todo](next.todo.md)                                                               |         |
| track               | text                     | 'main'::text    | false    |                                                                                                                   |                                                                                         |         |
| version             | integer                  |                 | false    | [next.deal_todo_mail_proof](next.deal_todo_mail_proof.md) [next.playbook_completion](next.playbook_completion.md) | [next.knowledge_revision](next.knowledge_revision.md)                                   |         |
| workflow_id         | uuid                     |                 | false    | [next.deal_todo_mail_proof](next.deal_todo_mail_proof.md) [next.playbook_completion](next.playbook_completion.md) | [next.knowledge_revision](next.knowledge_revision.md) [next.workflow](next.workflow.md) |         |

## Viewpoints

| Name                                | Definition                                                     |
| ----------------------------------- | -------------------------------------------------------------- |
| [Workflows](viewpoint-workflows.md) | Workflow selectors, ordered placements, and stable to-do keys. |

## Constraints

| Name                                                 | Type        | Definition                                                                                                                                                                           |
| ---------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| playbook_step_changed_at_not_null                    | n           | NOT NULL changed_at                                                                                                                                                                  |
| playbook_step_changed_by_a_user_or_a_job             | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL))))                                                 |
| playbook_step_changed_by_job_fkey                    | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                                                                    |
| playbook_step_changed_by_user_id_fkey                | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                                                                             |
| playbook_step_changed_for_user_id_fkey               | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                                                                            |
| playbook_step_check                                  | CHECK       | CHECK (((track = ANY (ARRAY['main'::text, 'alongside'::text, 'conditional'::text])) OR ((track = 'after_close'::text) AND (phase = 'closed'::text))))                                |
| playbook_step_coaching_check                         | CHECK       | CHECK (((cardinality(coaching) = 0) OR ((COALESCE(array_ndims(coaching), 0) = 1) AND valid_evidence_locators(coaching))))                                                            |
| playbook_step_coaching_not_null                      | n           | NOT NULL coaching                                                                                                                                                                    |
| playbook_step_common_not_null                        | n           | NOT NULL common                                                                                                                                                                      |
| playbook_step_label_check                            | CHECK       | CHECK ((label ~ '\S'::text))                                                                                                                                                         |
| playbook_step_label_not_null                         | n           | NOT NULL label                                                                                                                                                                       |
| playbook_step_notes_check                            | CHECK       | CHECK ((notes ~ '\S'::text))                                                                                                                                                         |
| playbook_step_owner_role_check                       | CHECK       | CHECK ((owner_role = ANY (ARRAY['partner'::text, 'client'::text, 'counsel'::text, 'vendor'::text, 'lender'::text, 'accounting'::text])))                                             |
| playbook_step_owner_role_not_null                    | n           | NOT NULL owner_role                                                                                                                                                                  |
| playbook_step_phase_check                            | CHECK       | CHECK ((phase = ANY (ARRAY['pending'::text, 'research'::text, 'site_selection'::text, 'negotiation'::text, 'legal'::text, 'due_diligence'::text, 'closing'::text, 'closed'::text]))) |
| playbook_step_phase_fkey                             | FOREIGN KEY | FOREIGN KEY (phase) REFERENCES phase(slug)                                                                                                                                           |
| playbook_step_phase_not_null                         | n           | NOT NULL phase                                                                                                                                                                       |
| playbook_step_pkey                                   | PRIMARY KEY | PRIMARY KEY (workflow_id, version, todo_key)                                                                                                                                         |
| playbook_step_position_check                         | CHECK       | CHECK (("position" > 0))                                                                                                                                                             |
| playbook_step_position_not_null                      | n           | NOT NULL "position"                                                                                                                                                                  |
| playbook_step_resources_check                        | CHECK       | CHECK (valid_playbook_resources(resources))                                                                                                                                          |
| playbook_step_resources_not_null                     | n           | NOT NULL resources                                                                                                                                                                   |
| playbook_step_subtasks_check                         | CHECK       | CHECK (((cardinality(subtasks) = 0) OR ((COALESCE(array_ndims(subtasks), 0) = 1) AND valid_evidence_locators(subtasks))))                                                            |
| playbook_step_subtasks_not_null                      | n           | NOT NULL subtasks                                                                                                                                                                    |
| playbook_step_todo_key_fkey                          | FOREIGN KEY | FOREIGN KEY (todo_key) REFERENCES todo(key)                                                                                                                                          |
| playbook_step_todo_key_not_null                      | n           | NOT NULL todo_key                                                                                                                                                                    |
| playbook_step_track_not_null                         | n           | NOT NULL track                                                                                                                                                                       |
| playbook_step_version_not_null                       | n           | NOT NULL version                                                                                                                                                                     |
| playbook_step_workflow_id_fkey                       | FOREIGN KEY | FOREIGN KEY (workflow_id) REFERENCES workflow(id)                                                                                                                                    |
| playbook_step_workflow_id_not_null                   | n           | NOT NULL workflow_id                                                                                                                                                                 |
| playbook_step_workflow_id_version_fkey               | FOREIGN KEY | FOREIGN KEY (workflow_id, version) REFERENCES knowledge_revision(item_id, version)                                                                                                   |
| playbook_step_workflow_id_version_phase_position_key | UNIQUE      | UNIQUE (workflow_id, version, phase, "position") DEFERRABLE INITIALLY DEFERRED                                                                                                       |

## Indexes

| Name                                                 | Definition                                                                                                                                           |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| playbook_step_pkey                                   | CREATE UNIQUE INDEX playbook_step_pkey ON next.playbook_step USING btree (workflow_id, version, todo_key)                                            |
| playbook_step_workflow_id_version_phase_position_key | CREATE UNIQUE INDEX playbook_step_workflow_id_version_phase_position_key ON next.playbook_step USING btree (workflow_id, version, phase, "position") |

## Triggers

| Name                     | Definition                                                                                                                                                            |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| guard_knowledge_child    | CREATE TRIGGER guard_knowledge_child BEFORE INSERT OR DELETE OR UPDATE ON next.playbook_step FOR EACH ROW EXECUTE FUNCTION guard_knowledge_child()                    |
| guard_workflow_placement | CREATE TRIGGER guard_workflow_placement BEFORE INSERT OR UPDATE OF todo_key ON next.playbook_step FOR EACH ROW EXECUTE FUNCTION guard_workflow_placement()            |
| record_change            | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.playbook_step FOR EACH ROW EXECUTE FUNCTION record_change('workflow_id', 'version', 'todo_key') |
| stamp_change             | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.playbook_step FOR EACH ROW EXECUTE FUNCTION stamp_change()                                                |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
