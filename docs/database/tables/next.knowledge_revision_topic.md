# next.knowledge_revision_topic

## Columns

| Name                | Type                     | Default | Nullable | Children | Parents                                               | Comment |
| ------------------- | ------------------------ | ------- | -------- | -------- | ----------------------------------------------------- | ------- |
| changed_at          | timestamp with time zone |         | false    |          |                                                       |         |
| changed_by_job      | text                     |         | true     |          | [next.job](next.job.md)                               |         |
| changed_by_user_id  | uuid                     |         | true     |          | [next.app_user](next.app_user.md)                     |         |
| changed_for_user_id | uuid                     |         | true     |          | [next.app_user](next.app_user.md)                     |         |
| item_id             | uuid                     |         | false    |          | [next.knowledge_revision](next.knowledge_revision.md) |         |
| topic               | text                     |         | false    |          | [next.knowledge_topic](next.knowledge_topic.md)       |         |
| version             | integer                  |         | false    |          | [next.knowledge_revision](next.knowledge_revision.md) |         |

## Viewpoints

| Name                                | Definition                                       |
| ----------------------------------- | ------------------------------------------------ |
| [Knowledge](viewpoint-knowledge.md) | Sourced knowledge, revisions, and applicability. |

## Constraints

| Name                                                | Type        | Definition                                                                                                                           |
| --------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| knowledge_revision_topic_changed_at_not_null        | n           | NOT NULL changed_at                                                                                                                  |
| knowledge_revision_topic_changed_by_a_user_or_a_job | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL)))) |
| knowledge_revision_topic_changed_by_job_fkey        | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                    |
| knowledge_revision_topic_changed_by_user_id_fkey    | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                             |
| knowledge_revision_topic_changed_for_user_id_fkey   | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                            |
| knowledge_revision_topic_item_id_not_null           | n           | NOT NULL item_id                                                                                                                     |
| knowledge_revision_topic_item_id_version_fkey       | FOREIGN KEY | FOREIGN KEY (item_id, version) REFERENCES knowledge_revision(item_id, version)                                                       |
| knowledge_revision_topic_pkey                       | PRIMARY KEY | PRIMARY KEY (item_id, version, topic)                                                                                                |
| knowledge_revision_topic_topic_fkey                 | FOREIGN KEY | FOREIGN KEY (topic) REFERENCES knowledge_topic(slug)                                                                                 |
| knowledge_revision_topic_topic_not_null             | n           | NOT NULL topic                                                                                                                       |
| knowledge_revision_topic_version_not_null           | n           | NOT NULL version                                                                                                                     |

## Indexes

| Name                          | Definition                                                                                                               |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| knowledge_revision_topic_pkey | CREATE UNIQUE INDEX knowledge_revision_topic_pkey ON next.knowledge_revision_topic USING btree (item_id, version, topic) |

## Triggers

| Name                  | Definition                                                                                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| guard_knowledge_child | CREATE TRIGGER guard_knowledge_child BEFORE INSERT OR DELETE OR UPDATE ON next.knowledge_revision_topic FOR EACH ROW EXECUTE FUNCTION guard_knowledge_child()             |
| record_change         | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.knowledge_revision_topic FOR EACH ROW EXECUTE FUNCTION record_change('item_id', 'version', 'topic') |
| stamp_change          | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.knowledge_revision_topic FOR EACH ROW EXECUTE FUNCTION stamp_change()                                         |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
