# next.knowledge_source

## Columns

| Name                | Type                     | Default           | Nullable | Children | Parents                                               | Comment |
| ------------------- | ------------------------ | ----------------- | -------- | -------- | ----------------------------------------------------- | ------- |
| activity_id         | uuid                     |                   | true     |          | [next.activity](next.activity.md)                     |         |
| changed_at          | timestamp with time zone |                   | false    |          |                                                       |         |
| changed_by_job      | text                     |                   | true     |          | [next.job](next.job.md)                               |         |
| changed_by_user_id  | uuid                     |                   | true     |          | [next.app_user](next.app_user.md)                     |         |
| changed_for_user_id | uuid                     |                   | true     |          | [next.app_user](next.app_user.md)                     |         |
| deal_id             | uuid                     |                   | true     |          | [next.deal](next.deal.md)                             |         |
| document_id         | uuid                     |                   | true     |          | [next.document](next.document.md)                     |         |
| id                  | uuid                     | gen_random_uuid() | false    |          |                                                       |         |
| item_id             | uuid                     |                   | false    |          | [next.knowledge_revision](next.knowledge_revision.md) |         |
| locator             | text                     |                   | true     |          |                                                       |         |
| observed_on         | date                     |                   | true     |          |                                                       |         |
| version             | integer                  |                   | false    |          | [next.knowledge_revision](next.knowledge_revision.md) |         |

## Viewpoints

| Name                                | Definition                                       |
| ----------------------------------- | ------------------------------------------------ |
| [Knowledge](viewpoint-knowledge.md) | Sourced knowledge, revisions, and applicability. |

## Constraints

| Name                                                            | Type        | Definition                                                                                                                           |
| --------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| knowledge_source_activity_id_fkey                               | FOREIGN KEY | FOREIGN KEY (activity_id) REFERENCES activity(id)                                                                                    |
| knowledge_source_changed_at_not_null                            | n           | NOT NULL changed_at                                                                                                                  |
| knowledge_source_changed_by_a_user_or_a_job                     | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL)))) |
| knowledge_source_changed_by_job_fkey                            | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                    |
| knowledge_source_changed_by_user_id_fkey                        | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                             |
| knowledge_source_changed_for_user_id_fkey                       | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                            |
| knowledge_source_check                                          | CHECK       | CHECK ((num_nonnulls(locator, document_id, activity_id, deal_id) = 1))                                                               |
| knowledge_source_deal_id_fkey                                   | FOREIGN KEY | FOREIGN KEY (deal_id) REFERENCES deal(id)                                                                                            |
| knowledge_source_document_id_fkey                               | FOREIGN KEY | FOREIGN KEY (document_id) REFERENCES document(id)                                                                                    |
| knowledge_source_id_not_null                                    | n           | NOT NULL id                                                                                                                          |
| knowledge_source_item_id_not_null                               | n           | NOT NULL item_id                                                                                                                     |
| knowledge_source_item_id_version_fkey                           | FOREIGN KEY | FOREIGN KEY (item_id, version) REFERENCES knowledge_revision(item_id, version)                                                       |
| knowledge_source_item_id_version_locator_document_id_activi_key | UNIQUE      | UNIQUE NULLS NOT DISTINCT (item_id, version, locator, document_id, activity_id, deal_id)                                             |
| knowledge_source_locator_check                                  | CHECK       | CHECK ((locator ~ '\S'::text))                                                                                                       |
| knowledge_source_observed_on_check                              | CHECK       | CHECK (isfinite(observed_on))                                                                                                        |
| knowledge_source_pkey                                           | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                     |
| knowledge_source_version_not_null                               | n           | NOT NULL version                                                                                                                     |

## Indexes

| Name                                                            | Definition                                                                                                                                                                                                 |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| knowledge_source_item_id_version_locator_document_id_activi_key | CREATE UNIQUE INDEX knowledge_source_item_id_version_locator_document_id_activi_key ON next.knowledge_source USING btree (item_id, version, locator, document_id, activity_id, deal_id) NULLS NOT DISTINCT |
| knowledge_source_pkey                                           | CREATE UNIQUE INDEX knowledge_source_pkey ON next.knowledge_source USING btree (id)                                                                                                                        |

## Triggers

| Name                  | Definition                                                                                                                                            |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| guard_knowledge_child | CREATE TRIGGER guard_knowledge_child BEFORE INSERT OR DELETE OR UPDATE ON next.knowledge_source FOR EACH ROW EXECUTE FUNCTION guard_knowledge_child() |
| record_change         | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.knowledge_source FOR EACH ROW EXECUTE FUNCTION record_change('id')              |
| stamp_change          | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.knowledge_source FOR EACH ROW EXECUTE FUNCTION stamp_change()                             |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
