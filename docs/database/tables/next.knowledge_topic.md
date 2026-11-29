# next.knowledge_topic

## Columns

| Name                | Type                     | Default | Nullable | Children                                                          | Parents                           | Comment |
| ------------------- | ------------------------ | ------- | -------- | ----------------------------------------------------------------- | --------------------------------- | ------- |
| changed_at          | timestamp with time zone |         | false    |                                                                   |                                   |         |
| changed_by_job      | text                     |         | true     |                                                                   | [next.job](next.job.md)           |         |
| changed_by_user_id  | uuid                     |         | true     |                                                                   | [next.app_user](next.app_user.md) |         |
| changed_for_user_id | uuid                     |         | true     |                                                                   | [next.app_user](next.app_user.md) |         |
| label               | text                     |         | false    |                                                                   |                                   |         |
| slug                | text                     |         | false    | [next.knowledge_revision_topic](next.knowledge_revision_topic.md) |                                   |         |

## Viewpoints

| Name                                | Definition                                       |
| ----------------------------------- | ------------------------------------------------ |
| [Knowledge](viewpoint-knowledge.md) | Sourced knowledge, revisions, and applicability. |

## Constraints

| Name                                       | Type        | Definition                                                                                                                           |
| ------------------------------------------ | ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| knowledge_topic_changed_at_not_null        | n           | NOT NULL changed_at                                                                                                                  |
| knowledge_topic_changed_by_a_user_or_a_job | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL)))) |
| knowledge_topic_changed_by_job_fkey        | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                    |
| knowledge_topic_changed_by_user_id_fkey    | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                             |
| knowledge_topic_changed_for_user_id_fkey   | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                            |
| knowledge_topic_label_check                | CHECK       | CHECK ((label ~ '\S'::text))                                                                                                         |
| knowledge_topic_label_key                  | UNIQUE      | UNIQUE (label)                                                                                                                       |
| knowledge_topic_label_not_null             | n           | NOT NULL label                                                                                                                       |
| knowledge_topic_pkey                       | PRIMARY KEY | PRIMARY KEY (slug)                                                                                                                   |
| knowledge_topic_slug_check                 | CHECK       | CHECK ((slug ~ '^[a-z][a-z0-9_]*$'::text))                                                                                           |
| knowledge_topic_slug_not_null              | n           | NOT NULL slug                                                                                                                        |

## Indexes

| Name                      | Definition                                                                                |
| ------------------------- | ----------------------------------------------------------------------------------------- |
| knowledge_topic_label_key | CREATE UNIQUE INDEX knowledge_topic_label_key ON next.knowledge_topic USING btree (label) |
| knowledge_topic_pkey      | CREATE UNIQUE INDEX knowledge_topic_pkey ON next.knowledge_topic USING btree (slug)       |

## Triggers

| Name          | Definition                                                                                                                                |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| record_change | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.knowledge_topic FOR EACH ROW EXECUTE FUNCTION record_change('slug') |
| stamp_change  | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.knowledge_topic FOR EACH ROW EXECUTE FUNCTION stamp_change()                  |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
