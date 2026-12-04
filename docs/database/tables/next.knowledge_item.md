# next.knowledge_item

## Columns

| Name                | Type                     | Default           | Nullable | Extra Definition                | Children                                                                                                                                                                                                                                                                                              | Parents                           | Comment |
| ------------------- | ------------------------ | ----------------- | -------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ------- |
| changed_at          | timestamp with time zone |                   | false    |                                 |                                                                                                                                                                                                                                                                                                       |                                   |         |
| changed_by_job      | text                     |                   | true     |                                 |                                                                                                                                                                                                                                                                                                       | [next.job](next.job.md)           |         |
| changed_by_user_id  | uuid                     |                   | true     |                                 |                                                                                                                                                                                                                                                                                                       | [next.app_user](next.app_user.md) |         |
| changed_for_user_id | uuid                     |                   | true     |                                 |                                                                                                                                                                                                                                                                                                       | [next.app_user](next.app_user.md) |         |
| id                  | uuid                     | gen_random_uuid() | false    |                                 | [next.idea_source](next.idea_source.md) [next.knowledge_concept_link](next.knowledge_concept_link.md) [next.knowledge_revision](next.knowledge_revision.md) [next.knowledge_supersession](next.knowledge_supersession.md) [next.save_receipt](next.save_receipt.md) [next.workflow](next.workflow.md) |                                   |         |
| kind                | text                     |                   | false    |                                 |                                                                                                                                                                                                                                                                                                       |                                   |         |
| owner_is_partner    | boolean                  |                   | true     | GENERATED ALWAYS AS true STORED |                                                                                                                                                                                                                                                                                                       | [next.app_user](next.app_user.md) |         |
| private_to_user_id  | uuid                     |                   | true     |                                 |                                                                                                                                                                                                                                                                                                       | [next.app_user](next.app_user.md) |         |

## Viewpoints

| Name                                | Definition                                       |
| ----------------------------------- | ------------------------------------------------ |
| [Knowledge](viewpoint-knowledge.md) | Sourced knowledge, revisions, and applicability. |

## Constraints

| Name                                                    | Type        | Definition                                                                                                                                                                                                                          |
| ------------------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| knowledge_item_changed_at_not_null                      | n           | NOT NULL changed_at                                                                                                                                                                                                                 |
| knowledge_item_changed_by_a_user_or_a_job               | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL))))                                                                                                |
| knowledge_item_changed_by_job_fkey                      | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                                                                                                                   |
| knowledge_item_changed_by_user_id_fkey                  | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                                                                                                                            |
| knowledge_item_changed_for_user_id_fkey                 | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                                                                                                                           |
| knowledge_item_check                                    | CHECK       | CHECK (((kind <> 'workflow'::text) OR (private_to_user_id IS NULL)))                                                                                                                                                                |
| knowledge_item_id_not_null                              | n           | NOT NULL id                                                                                                                                                                                                                         |
| knowledge_item_kind_check                               | CHECK       | CHECK ((kind = ANY (ARRAY['workflow'::text, 'playbook'::text, 'rule_of_thumb'::text, 'market_observation'::text, 'lender_term'::text, 'company_rule'::text, 'doctrine'::text, 'procedure'::text, 'rubric'::text, 'lesson'::text]))) |
| knowledge_item_kind_not_null                            | n           | NOT NULL kind                                                                                                                                                                                                                       |
| knowledge_item_pkey                                     | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                                                                                                                    |
| knowledge_item_private_to_user_id_owner_is_partner_fkey | FOREIGN KEY | FOREIGN KEY (private_to_user_id, owner_is_partner) REFERENCES app_user(id, is_account_partner)                                                                                                                                      |

## Indexes

| Name                | Definition                                                                      |
| ------------------- | ------------------------------------------------------------------------------- |
| knowledge_item_pkey | CREATE UNIQUE INDEX knowledge_item_pkey ON next.knowledge_item USING btree (id) |

## Triggers

| Name          | Definition                                                                                                                             |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| record_change | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.knowledge_item FOR EACH ROW EXECUTE FUNCTION record_change('id') |
| stamp_change  | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.knowledge_item FOR EACH ROW EXECUTE FUNCTION stamp_change()                |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
