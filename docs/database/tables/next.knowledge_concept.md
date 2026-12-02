# next.knowledge_concept

## Columns

| Name                | Type                     | Default | Nullable | Children                                                                                                                                                                          | Parents                           | Comment |
| ------------------- | ------------------------ | ------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ------- |
| changed_at          | timestamp with time zone |         | false    |                                                                                                                                                                                   |                                   |         |
| changed_by_job      | text                     |         | true     |                                                                                                                                                                                   | [next.job](next.job.md)           |         |
| changed_by_user_id  | uuid                     |         | true     |                                                                                                                                                                                   | [next.app_user](next.app_user.md) |         |
| changed_for_user_id | uuid                     |         | true     |                                                                                                                                                                                   | [next.app_user](next.app_user.md) |         |
| definition          | text                     |         | false    |                                                                                                                                                                                   |                                   |         |
| kind                | text                     |         | false    |                                                                                                                                                                                   |                                   |         |
| label               | text                     |         | false    |                                                                                                                                                                                   |                                   |         |
| slug                | text                     |         | false    | [next.knowledge_concept_link](next.knowledge_concept_link.md) [next.knowledge_concept_synonym](next.knowledge_concept_synonym.md) [next.knowledge_scope](next.knowledge_scope.md) |                                   |         |

## Viewpoints

| Name                                | Definition                                       |
| ----------------------------------- | ------------------------------------------------ |
| [Knowledge](viewpoint-knowledge.md) | Sourced knowledge, revisions, and applicability. |

## Constraints

| Name                                         | Type        | Definition                                                                                                                           |
| -------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| knowledge_concept_changed_at_not_null        | n           | NOT NULL changed_at                                                                                                                  |
| knowledge_concept_changed_by_a_user_or_a_job | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL)))) |
| knowledge_concept_changed_by_job_fkey        | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                    |
| knowledge_concept_changed_by_user_id_fkey    | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                             |
| knowledge_concept_changed_for_user_id_fkey   | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                            |
| knowledge_concept_definition_check           | CHECK       | CHECK ((definition ~ '\S'::text))                                                                                                    |
| knowledge_concept_definition_not_null        | n           | NOT NULL definition                                                                                                                  |
| knowledge_concept_kind_check                 | CHECK       | CHECK ((kind = ANY (ARRAY['term'::text, 'posture'::text, 'clause'::text, 'calculation'::text, 'document_type'::text])))              |
| knowledge_concept_kind_not_null              | n           | NOT NULL kind                                                                                                                        |
| knowledge_concept_label_check                | CHECK       | CHECK (((btrim(label) = label) AND (label <> ''::text) AND (label ~ '\S'::text)))                                                    |
| knowledge_concept_label_key                  | UNIQUE      | UNIQUE (label)                                                                                                                       |
| knowledge_concept_label_not_null             | n           | NOT NULL label                                                                                                                       |
| knowledge_concept_pkey                       | PRIMARY KEY | PRIMARY KEY (slug)                                                                                                                   |
| knowledge_concept_slug_check                 | CHECK       | CHECK ((slug ~ '^[a-z][a-z0-9_]*$'::text))                                                                                           |
| knowledge_concept_slug_not_null              | n           | NOT NULL slug                                                                                                                        |

## Indexes

| Name                        | Definition                                                                                    |
| --------------------------- | --------------------------------------------------------------------------------------------- |
| knowledge_concept_label_key | CREATE UNIQUE INDEX knowledge_concept_label_key ON next.knowledge_concept USING btree (label) |
| knowledge_concept_pkey      | CREATE UNIQUE INDEX knowledge_concept_pkey ON next.knowledge_concept USING btree (slug)       |

## Triggers

| Name          | Definition                                                                                                                                  |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| record_change | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.knowledge_concept FOR EACH ROW EXECUTE FUNCTION record_change('slug') |
| stamp_change  | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.knowledge_concept FOR EACH ROW EXECUTE FUNCTION stamp_change()                  |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
