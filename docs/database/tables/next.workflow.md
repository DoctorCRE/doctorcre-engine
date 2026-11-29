# next.workflow

## Columns

| Name                | Type                     | Default | Nullable | Children                                                                                    | Parents                                       | Comment |
| ------------------- | ------------------------ | ------- | -------- | ------------------------------------------------------------------------------------------- | --------------------------------------------- | ------- |
| changed_at          | timestamp with time zone |         | false    |                                                                                             |                                               |         |
| changed_by_job      | text                     |         | true     |                                                                                             | [next.job](next.job.md)                       |         |
| changed_by_user_id  | uuid                     |         | true     |                                                                                             | [next.app_user](next.app_user.md)             |         |
| changed_for_user_id | uuid                     |         | true     |                                                                                             | [next.app_user](next.app_user.md)             |         |
| deal_kind           | text                     |         | false    |                                                                                             | [next.deal_kind](next.deal_kind.md)           |         |
| id                  | uuid                     |         | false    | [next.knowledge_scope](next.knowledge_scope.md) [next.playbook_step](next.playbook_step.md) | [next.knowledge_item](next.knowledge_item.md) |         |
| selector            | text                     |         | false    |                                                                                             |                                               |         |

## Viewpoints

| Name                                | Definition                                                     |
| ----------------------------------- | -------------------------------------------------------------- |
| [Workflows](viewpoint-workflows.md) | Workflow selectors, ordered placements, and stable to-do keys. |

## Constraints

| Name                                | Type        | Definition                                                                                                                                   |
| ----------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| workflow_changed_at_not_null        | n           | NOT NULL changed_at                                                                                                                          |
| workflow_changed_by_a_user_or_a_job | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL))))         |
| workflow_changed_by_job_fkey        | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                            |
| workflow_changed_by_user_id_fkey    | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                                     |
| workflow_changed_for_user_id_fkey   | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                                    |
| workflow_check                      | CHECK       | CHECK ((((selector <> 'renewal'::text) OR (deal_kind = 'lease'::text)) AND ((selector <> 'fallback'::text) OR (deal_kind = 'other'::text)))) |
| workflow_deal_kind_fkey             | FOREIGN KEY | FOREIGN KEY (deal_kind) REFERENCES deal_kind(slug)                                                                                           |
| workflow_deal_kind_not_null         | n           | NOT NULL deal_kind                                                                                                                           |
| workflow_deal_kind_selector_key     | UNIQUE      | UNIQUE (deal_kind, selector)                                                                                                                 |
| workflow_id_fkey                    | FOREIGN KEY | FOREIGN KEY (id) REFERENCES knowledge_item(id)                                                                                               |
| workflow_id_not_null                | n           | NOT NULL id                                                                                                                                  |
| workflow_pkey                       | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                             |
| workflow_selector_check             | CHECK       | CHECK ((selector = ANY (ARRAY['standard'::text, 'renewal'::text, 'fallback'::text])))                                                        |
| workflow_selector_not_null          | n           | NOT NULL selector                                                                                                                            |

## Indexes

| Name                            | Definition                                                                                             |
| ------------------------------- | ------------------------------------------------------------------------------------------------------ |
| workflow_deal_kind_selector_key | CREATE UNIQUE INDEX workflow_deal_kind_selector_key ON next.workflow USING btree (deal_kind, selector) |
| workflow_pkey                   | CREATE UNIQUE INDEX workflow_pkey ON next.workflow USING btree (id)                                    |

## Triggers

| Name           | Definition                                                                                                                       |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| guard_workflow | CREATE TRIGGER guard_workflow BEFORE INSERT OR DELETE OR UPDATE ON next.workflow FOR EACH ROW EXECUTE FUNCTION guard_workflow()  |
| record_change  | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.workflow FOR EACH ROW EXECUTE FUNCTION record_change('id') |
| stamp_change   | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.workflow FOR EACH ROW EXECUTE FUNCTION stamp_change()                |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
