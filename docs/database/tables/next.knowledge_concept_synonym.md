# next.knowledge_concept_synonym

## Columns

| Name                | Type                     | Default | Nullable | Children | Parents                                             | Comment |
| ------------------- | ------------------------ | ------- | -------- | -------- | --------------------------------------------------- | ------- |
| alias               | text                     |         | false    |          |                                                     |         |
| changed_at          | timestamp with time zone |         | false    |          |                                                     |         |
| changed_by_job      | text                     |         | true     |          | [next.job](next.job.md)                             |         |
| changed_by_user_id  | uuid                     |         | true     |          | [next.app_user](next.app_user.md)                   |         |
| changed_for_user_id | uuid                     |         | true     |          | [next.app_user](next.app_user.md)                   |         |
| concept             | text                     |         | false    |          | [next.knowledge_concept](next.knowledge_concept.md) |         |

## Viewpoints

| Name                                | Definition                                       |
| ----------------------------------- | ------------------------------------------------ |
| [Knowledge](viewpoint-knowledge.md) | Sourced knowledge, revisions, and applicability. |

## Constraints

| Name                                                 | Type        | Definition                                                                                                                           |
| ---------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| knowledge_concept_synonym_alias_check                | CHECK       | CHECK (((alias = lower(btrim(alias))) AND (alias <> ''::text) AND (alias ~ '\S'::text)))                                             |
| knowledge_concept_synonym_alias_not_null             | n           | NOT NULL alias                                                                                                                       |
| knowledge_concept_synonym_changed_at_not_null        | n           | NOT NULL changed_at                                                                                                                  |
| knowledge_concept_synonym_changed_by_a_user_or_a_job | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL)))) |
| knowledge_concept_synonym_changed_by_job_fkey        | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                    |
| knowledge_concept_synonym_changed_by_user_id_fkey    | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                             |
| knowledge_concept_synonym_changed_for_user_id_fkey   | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                            |
| knowledge_concept_synonym_concept_fkey               | FOREIGN KEY | FOREIGN KEY (concept) REFERENCES knowledge_concept(slug)                                                                             |
| knowledge_concept_synonym_concept_not_null           | n           | NOT NULL concept                                                                                                                     |
| knowledge_concept_synonym_pkey                       | PRIMARY KEY | PRIMARY KEY (alias)                                                                                                                  |

## Indexes

| Name                              | Definition                                                                                                          |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| knowledge_concept_synonym_concept | CREATE INDEX knowledge_concept_synonym_concept ON next.knowledge_concept_synonym USING btree (concept)              |
| knowledge_concept_synonym_pkey    | CREATE UNIQUE INDEX knowledge_concept_synonym_pkey ON next.knowledge_concept_synonym USING btree (alias)            |
| knowledge_concept_synonym_trgm    | CREATE INDEX knowledge_concept_synonym_trgm ON next.knowledge_concept_synonym USING gin (alias public.gin_trgm_ops) |

## Triggers

| Name          | Definition                                                                                                                                           |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| record_change | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.knowledge_concept_synonym FOR EACH ROW EXECUTE FUNCTION record_change('alias') |
| stamp_change  | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.knowledge_concept_synonym FOR EACH ROW EXECUTE FUNCTION stamp_change()                   |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
