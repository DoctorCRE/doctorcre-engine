# next.company_document_template

## Columns

| Name                | Type                     | Default     | Nullable | Children                                                      | Parents                             | Comment |
| ------------------- | ------------------------ | ----------- | -------- | ------------------------------------------------------------- | ----------------------------------- | ------- |
| bytes               | integer                  |             | false    |                                                               |                                     |         |
| changed_at          | timestamp with time zone |             | false    |                                                               |                                     |         |
| changed_by_job      | text                     |             | true     |                                                               | [next.job](next.job.md)             |         |
| changed_by_user_id  | uuid                     |             | true     |                                                               | [next.app_user](next.app_user.md)   |         |
| changed_for_user_id | uuid                     |             | true     |                                                               | [next.app_user](next.app_user.md)   |         |
| deal_kind           | text                     |             | true     |                                                               | [next.deal_kind](next.deal_kind.md) |         |
| file_name           | text                     |             | false    |                                                               |                                     |         |
| format              | text                     |             | false    |                                                               |                                     |         |
| key                 | text                     |             | false    | [next.knowledge_concept_link](next.knowledge_concept_link.md) |                                     |         |
| name                | text                     |             | false    |                                                               |                                     |         |
| phase               | text                     |             | true     |                                                               | [next.phase](next.phase.md)         |         |
| r2_key              | text                     |             | false    |                                                               |                                     |         |
| retired_on          | date                     |             | true     |                                                               |                                     |         |
| role                | text                     |             | false    |                                                               |                                     |         |
| schema_spec         | jsonb                    | '{}'::jsonb | false    |                                                               |                                     |         |
| sha256              | text                     |             | false    |                                                               |                                     |         |
| todo_key            | text                     |             | true     |                                                               | [next.todo](next.todo.md)           |         |

## Viewpoints

| Name                                | Definition                                       |
| ----------------------------------- | ------------------------------------------------ |
| [Knowledge](viewpoint-knowledge.md) | Sourced knowledge, revisions, and applicability. |

## Constraints

| Name                                                 | Type        | Definition                                                                                                                                                                                                            |
| ---------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| company_document_template_bytes_check                | CHECK       | CHECK ((bytes > 0))                                                                                                                                                                                                   |
| company_document_template_bytes_not_null             | n           | NOT NULL bytes                                                                                                                                                                                                        |
| company_document_template_changed_at_not_null        | n           | NOT NULL changed_at                                                                                                                                                                                                   |
| company_document_template_changed_by_a_user_or_a_job | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL))))                                                                                  |
| company_document_template_changed_by_job_fkey        | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                                                                                                     |
| company_document_template_changed_by_user_id_fkey    | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                                                                                                              |
| company_document_template_changed_for_user_id_fkey   | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                                                                                                             |
| company_document_template_deal_kind_fkey             | FOREIGN KEY | FOREIGN KEY (deal_kind) REFERENCES deal_kind(slug)                                                                                                                                                                    |
| company_document_template_file_name_check            | CHECK       | CHECK ((file_name ~ '^[^/\\]+\.(docx                                                                                                                                                                                  | xlsx)$'::text)) |
| company_document_template_file_name_not_null         | n           | NOT NULL file_name                                                                                                                                                                                                    |
| company_document_template_format_check               | CHECK       | CHECK ((format = ANY (ARRAY['docx'::text, 'xlsx'::text])))                                                                                                                                                            |
| company_document_template_format_extension           | CHECK       | CHECK (("right"(file_name, (length(format) + 1)) = ('.'::text                                                                                                                                                         |                 | format))) |
| company_document_template_format_not_null            | n           | NOT NULL format                                                                                                                                                                                                       |
| company_document_template_key_check                  | CHECK       | CHECK ((key ~ '^[a-z][a-z0-9_]*$'::text))                                                                                                                                                                             |
| company_document_template_key_not_null               | n           | NOT NULL key                                                                                                                                                                                                          |
| company_document_template_name_check                 | CHECK       | CHECK (((btrim(name) = name) AND (name <> ''::text) AND (name ~ '\S'::text)))                                                                                                                                         |
| company_document_template_name_not_null              | n           | NOT NULL name                                                                                                                                                                                                         |
| company_document_template_phase_check                | CHECK       | CHECK ((phase = ANY (ARRAY['pending'::text, 'research'::text, 'site_selection'::text, 'negotiation'::text, 'legal'::text, 'due_diligence'::text, 'closing'::text, 'closed'::text])))                                  |
| company_document_template_phase_fkey                 | FOREIGN KEY | FOREIGN KEY (phase) REFERENCES phase(slug)                                                                                                                                                                            |
| company_document_template_pkey                       | PRIMARY KEY | PRIMARY KEY (key)                                                                                                                                                                                                     |
| company_document_template_r2_key                     | CHECK       | CHECK ((r2_key = ('company-templates/'::text                                                                                                                                                                          |                 | sha256))) |
| company_document_template_r2_key_not_null            | n           | NOT NULL r2_key                                                                                                                                                                                                       |
| company_document_template_retired_on_check           | CHECK       | CHECK (isfinite(retired_on))                                                                                                                                                                                          |
| company_document_template_role_check                 | CHECK       | CHECK ((role = ANY (ARRAY['loi'::text, 'rfp'::text, 'comparison_grid'::text, 'financial_model'::text, 'checklist'::text, 'clause_library'::text, 'letter'::text, 'agreement'::text, 'intake'::text, 'other'::text]))) |
| company_document_template_role_not_null              | n           | NOT NULL role                                                                                                                                                                                                         |
| company_document_template_schema_spec_check          | CHECK       | CHECK ((jsonb_typeof(schema_spec) = 'object'::text))                                                                                                                                                                  |
| company_document_template_schema_spec_not_null       | n           | NOT NULL schema_spec                                                                                                                                                                                                  |
| company_document_template_sha256_check               | CHECK       | CHECK ((sha256 ~ '^[0-9a-f]{64}$'::text))                                                                                                                                                                             |
| company_document_template_sha256_not_null            | n           | NOT NULL sha256                                                                                                                                                                                                       |
| company_document_template_todo_key_fkey              | FOREIGN KEY | FOREIGN KEY (todo_key) REFERENCES todo(key)                                                                                                                                                                           |

## Indexes

| Name                                 | Definition                                                                                                                                    |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| company_document_template_phase_kind | CREATE INDEX company_document_template_phase_kind ON next.company_document_template USING btree (phase, deal_kind) WHERE (retired_on IS NULL) |
| company_document_template_pkey       | CREATE UNIQUE INDEX company_document_template_pkey ON next.company_document_template USING btree (key)                                        |
| company_document_template_todo       | CREATE INDEX company_document_template_todo ON next.company_document_template USING btree (todo_key) WHERE (todo_key IS NOT NULL)             |

## Triggers

| Name          | Definition                                                                                                                                         |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| record_change | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.company_document_template FOR EACH ROW EXECUTE FUNCTION record_change('key') |
| stamp_change  | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.company_document_template FOR EACH ROW EXECUTE FUNCTION stamp_change()                 |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
