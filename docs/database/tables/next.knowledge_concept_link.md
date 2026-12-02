# next.knowledge_concept_link

## Columns

| Name                  | Type                     | Default           | Nullable | Children | Parents                                                             | Comment |
| --------------------- | ------------------------ | ----------------- | -------- | -------- | ------------------------------------------------------------------- | ------- |
| changed_at            | timestamp with time zone |                   | false    |          |                                                                     |         |
| changed_by_job        | text                     |                   | true     |          | [next.job](next.job.md)                                             |         |
| changed_by_user_id    | uuid                     |                   | true     |          | [next.app_user](next.app_user.md)                                   |         |
| changed_for_user_id   | uuid                     |                   | true     |          | [next.app_user](next.app_user.md)                                   |         |
| concept               | text                     |                   | false    |          | [next.knowledge_concept](next.knowledge_concept.md)                 |         |
| document_template_key | text                     |                   | true     |          | [next.company_document_template](next.company_document_template.md) |         |
| email_template_key    | text                     |                   | true     |          | [next.email_template](next.email_template.md)                       |         |
| enforcement           | text                     |                   | false    |          |                                                                     |         |
| id                    | uuid                     | gen_random_uuid() | false    |          |                                                                     |         |
| knowledge_item_id     | uuid                     |                   | true     |          | [next.knowledge_item](next.knowledge_item.md)                       |         |

## Viewpoints

| Name                                | Definition                                       |
| ----------------------------------- | ------------------------------------------------ |
| [Knowledge](viewpoint-knowledge.md) | Sourced knowledge, revisions, and applicability. |

## Constraints

| Name                                              | Type        | Definition                                                                                                                                                              |
| ------------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| knowledge_concept_link_changed_at_not_null        | n           | NOT NULL changed_at                                                                                                                                                     |
| knowledge_concept_link_changed_by_a_user_or_a_job | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL))))                                    |
| knowledge_concept_link_changed_by_job_fkey        | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                                                       |
| knowledge_concept_link_changed_by_user_id_fkey    | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                                                                |
| knowledge_concept_link_changed_for_user_id_fkey   | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                                                               |
| knowledge_concept_link_concept_fkey               | FOREIGN KEY | FOREIGN KEY (concept) REFERENCES knowledge_concept(slug)                                                                                                                |
| knowledge_concept_link_concept_not_null           | n           | NOT NULL concept                                                                                                                                                        |
| knowledge_concept_link_document_template_key_fkey | FOREIGN KEY | FOREIGN KEY (document_template_key) REFERENCES company_document_template(key)                                                                                           |
| knowledge_concept_link_email_template_key_fkey    | FOREIGN KEY | FOREIGN KEY (email_template_key) REFERENCES email_template(key)                                                                                                         |
| knowledge_concept_link_enforcement_check          | CHECK       | CHECK ((enforcement = ANY (ARRAY['advisory'::text, 'mandatory_read'::text, 'mandatory_template'::text])))                                                               |
| knowledge_concept_link_enforcement_not_null       | n           | NOT NULL enforcement                                                                                                                                                    |
| knowledge_concept_link_enforcement_target         | CHECK       | CHECK ((((enforcement <> 'mandatory_read'::text) OR (knowledge_item_id IS NOT NULL)) AND ((enforcement <> 'mandatory_template'::text) OR (knowledge_item_id IS NULL)))) |
| knowledge_concept_link_id_not_null                | n           | NOT NULL id                                                                                                                                                             |
| knowledge_concept_link_knowledge_item_id_fkey     | FOREIGN KEY | FOREIGN KEY (knowledge_item_id) REFERENCES knowledge_item(id)                                                                                                           |
| knowledge_concept_link_one_target                 | CHECK       | CHECK ((num_nonnulls(knowledge_item_id, email_template_key, document_template_key) = 1))                                                                                |
| knowledge_concept_link_pkey                       | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                                                        |
| knowledge_concept_link_unique                     | UNIQUE      | UNIQUE NULLS NOT DISTINCT (concept, knowledge_item_id, email_template_key, document_template_key)                                                                       |

## Indexes

| Name                                     | Definition                                                                                                                                                                              |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| knowledge_concept_link_concept           | CREATE INDEX knowledge_concept_link_concept ON next.knowledge_concept_link USING btree (concept)                                                                                        |
| knowledge_concept_link_document_template | CREATE INDEX knowledge_concept_link_document_template ON next.knowledge_concept_link USING btree (document_template_key) WHERE (document_template_key IS NOT NULL)                      |
| knowledge_concept_link_email_template    | CREATE INDEX knowledge_concept_link_email_template ON next.knowledge_concept_link USING btree (email_template_key) WHERE (email_template_key IS NOT NULL)                               |
| knowledge_concept_link_knowledge_item    | CREATE INDEX knowledge_concept_link_knowledge_item ON next.knowledge_concept_link USING btree (knowledge_item_id) WHERE (knowledge_item_id IS NOT NULL)                                 |
| knowledge_concept_link_pkey              | CREATE UNIQUE INDEX knowledge_concept_link_pkey ON next.knowledge_concept_link USING btree (id)                                                                                         |
| knowledge_concept_link_unique            | CREATE UNIQUE INDEX knowledge_concept_link_unique ON next.knowledge_concept_link USING btree (concept, knowledge_item_id, email_template_key, document_template_key) NULLS NOT DISTINCT |

## Triggers

| Name          | Definition                                                                                                                                     |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| record_change | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.knowledge_concept_link FOR EACH ROW EXECUTE FUNCTION record_change('id') |
| stamp_change  | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.knowledge_concept_link FOR EACH ROW EXECUTE FUNCTION stamp_change()                |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
