# next.ontology_metric

## Columns

| Name              | Type    | Default | Nullable | Extra Definition                           | Children | Parents                                             | Comment |
| ----------------- | ------- | ------- | -------- | ------------------------------------------ | -------- | --------------------------------------------------- | ------- |
| date_basis        | text    |         | false    |                                            |          |                                                     |         |
| empty_result      | integer |         | false    |                                            |          |                                                     |         |
| grain_key         | text    |         | false    |                                            |          | [next.ontology_item](next.ontology_item.md)         |         |
| grain_kind        | text    |         | true     | GENERATED ALWAYS AS 'concept'::text STORED |          | [next.ontology_item](next.ontology_item.md)         |         |
| key               | text    |         | false    |                                            |          | [next.ontology_revision](next.ontology_revision.md) |         |
| kind              | text    |         | true     | GENERATED ALWAYS AS 'metric'::text STORED  |          | [next.ontology_revision](next.ontology_revision.md) |         |
| read_key          | text    |         | false    |                                            |          |                                                     |         |
| scope_definitions | jsonb   |         | false    |                                            |          |                                                     |         |
| scope_inputs      | text[]  |         | false    |                                            |          |                                                     |         |
| time_inputs       | text[]  |         | false    |                                            |          |                                                     |         |
| unit              | text    |         | false    |                                            |          |                                                     |         |
| version           | integer |         | false    |                                            |          | [next.ontology_revision](next.ontology_revision.md) |         |

## Viewpoints

| Name                              | Definition                                     |
| --------------------------------- | ---------------------------------------------- |
| [Ontology](viewpoint-ontology.md) | Versioned record definitions and publications. |

## Constraints

| Name                                       | Type        | Definition                                                                        |
| ------------------------------------------ | ----------- | --------------------------------------------------------------------------------- |
| ontology_metric_date_basis_not_null        | n           | NOT NULL date_basis                                                               |
| ontology_metric_empty_result_not_null      | n           | NOT NULL empty_result                                                             |
| ontology_metric_grain_key_not_null         | n           | NOT NULL grain_key                                                                |
| ontology_metric_grain_kind_grain_key_fkey  | FOREIGN KEY | FOREIGN KEY (grain_kind, grain_key) REFERENCES ontology_item(kind, key)           |
| ontology_metric_key_not_null               | n           | NOT NULL key                                                                      |
| ontology_metric_kind_key_version_fkey      | FOREIGN KEY | FOREIGN KEY (kind, key, version) REFERENCES ontology_revision(kind, key, version) |
| ontology_metric_pkey                       | PRIMARY KEY | PRIMARY KEY (key, version)                                                        |
| ontology_metric_read_key_not_null          | n           | NOT NULL read_key                                                                 |
| ontology_metric_scope_definitions_check    | CHECK       | CHECK ((jsonb_typeof(scope_definitions) = 'object'::text))                        |
| ontology_metric_scope_definitions_not_null | n           | NOT NULL scope_definitions                                                        |
| ontology_metric_scope_inputs_not_null      | n           | NOT NULL scope_inputs                                                             |
| ontology_metric_time_inputs_not_null       | n           | NOT NULL time_inputs                                                              |
| ontology_metric_unit_not_null              | n           | NOT NULL unit                                                                     |
| ontology_metric_version_not_null           | n           | NOT NULL version                                                                  |

## Indexes

| Name                 | Definition                                                                                  |
| -------------------- | ------------------------------------------------------------------------------------------- |
| ontology_metric_pkey | CREATE UNIQUE INDEX ontology_metric_pkey ON next.ontology_metric USING btree (key, version) |

## Triggers

| Name                   | Definition                                                                                                                                                     |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ontology_draft_content | CREATE TRIGGER ontology_draft_content BEFORE INSERT OR DELETE OR UPDATE ON next.ontology_metric FOR EACH ROW EXECUTE FUNCTION ontology_draft_content('metric') |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
