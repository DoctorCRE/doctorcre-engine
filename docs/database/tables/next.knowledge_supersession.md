# next.knowledge_supersession

## Columns

| Name                | Type                     | Default | Nullable | Children | Parents                                               | Comment |
| ------------------- | ------------------------ | ------- | -------- | -------- | ----------------------------------------------------- | ------- |
| changed_at          | timestamp with time zone |         | false    |          |                                                       |         |
| changed_by_job      | text                     |         | true     |          | [next.job](next.job.md)                               |         |
| changed_by_user_id  | uuid                     |         | true     |          | [next.app_user](next.app_user.md)                     |         |
| changed_for_user_id | uuid                     |         | true     |          | [next.app_user](next.app_user.md)                     |         |
| item_id             | uuid                     |         | false    |          | [next.knowledge_revision](next.knowledge_revision.md) |         |
| supersedes_item_id  | uuid                     |         | false    |          | [next.knowledge_item](next.knowledge_item.md)         |         |
| version             | integer                  |         | false    |          | [next.knowledge_revision](next.knowledge_revision.md) |         |

## Viewpoints

| Name                                | Definition                                       |
| ----------------------------------- | ------------------------------------------------ |
| [Knowledge](viewpoint-knowledge.md) | Sourced knowledge, revisions, and applicability. |

## Constraints

| Name                                               | Type        | Definition                                                                                                                           |
| -------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| knowledge_supersession_changed_at_not_null         | n           | NOT NULL changed_at                                                                                                                  |
| knowledge_supersession_changed_by_a_user_or_a_job  | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL)))) |
| knowledge_supersession_changed_by_job_fkey         | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                    |
| knowledge_supersession_changed_by_user_id_fkey     | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                             |
| knowledge_supersession_changed_for_user_id_fkey    | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                            |
| knowledge_supersession_item_id_not_null            | n           | NOT NULL item_id                                                                                                                     |
| knowledge_supersession_item_id_version_fkey        | FOREIGN KEY | FOREIGN KEY (item_id, version) REFERENCES knowledge_revision(item_id, version)                                                       |
| knowledge_supersession_not_self                    | CHECK       | CHECK ((item_id <> supersedes_item_id))                                                                                              |
| knowledge_supersession_pkey                        | PRIMARY KEY | PRIMARY KEY (item_id, version, supersedes_item_id)                                                                                   |
| knowledge_supersession_supersedes_item_id_fkey     | FOREIGN KEY | FOREIGN KEY (supersedes_item_id) REFERENCES knowledge_item(id)                                                                       |
| knowledge_supersession_supersedes_item_id_not_null | n           | NOT NULL supersedes_item_id                                                                                                          |
| knowledge_supersession_version_not_null            | n           | NOT NULL version                                                                                                                     |

## Indexes

| Name                              | Definition                                                                                                                        |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| knowledge_supersession_pkey       | CREATE UNIQUE INDEX knowledge_supersession_pkey ON next.knowledge_supersession USING btree (item_id, version, supersedes_item_id) |
| knowledge_supersession_superseded | CREATE INDEX knowledge_supersession_superseded ON next.knowledge_supersession USING btree (supersedes_item_id)                    |

## Triggers

| Name                         | Definition                                                                                                                                                                           |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| guard_knowledge_child        | CREATE TRIGGER guard_knowledge_child BEFORE INSERT OR DELETE OR UPDATE ON next.knowledge_supersession FOR EACH ROW EXECUTE FUNCTION guard_knowledge_child()                          |
| guard_knowledge_supersession | CREATE TRIGGER guard_knowledge_supersession BEFORE INSERT OR UPDATE ON next.knowledge_supersession FOR EACH ROW EXECUTE FUNCTION guard_knowledge_supersession()                      |
| record_change                | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.knowledge_supersession FOR EACH ROW EXECUTE FUNCTION record_change('item_id', 'version', 'supersedes_item_id') |
| stamp_change                 | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.knowledge_supersession FOR EACH ROW EXECUTE FUNCTION stamp_change()                                                      |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
