# next.ontology_relationship

## Columns

| Name               | Type    | Default     | Nullable | Extra Definition                                | Children | Parents                                             | Comment |
| ------------------ | ------- | ----------- | -------- | ----------------------------------------------- | -------- | --------------------------------------------------- | ------- |
| binding            | jsonb   |             | true     |                                                 |          |                                                     |         |
| direction          | text    |             | false    |                                                 |          |                                                     |         |
| enforcement_object | text    |             | true     |                                                 |          |                                                     |         |
| key                | text    |             | false    |                                                 |          | [next.ontology_revision](next.ontology_revision.md) |         |
| kind               | text    |             | true     | GENERATED ALWAYS AS 'relationship'::text STORED |          | [next.ontology_revision](next.ontology_revision.md) |         |
| maximum            | integer |             | true     |                                                 |          |                                                     |         |
| minimum            | integer |             | false    |                                                 |          |                                                     |         |
| owning_object      | text    |             | true     |                                                 |          |                                                     |         |
| read_key           | text    |             | true     |                                                 |          |                                                     |         |
| rule_key           | text    |             | true     |                                                 |          | [next.ontology_item](next.ontology_item.md)         |         |
| rule_kind          | text    |             | true     | GENERATED ALWAYS AS 'rule'::text STORED         |          | [next.ontology_item](next.ontology_item.md)         |         |
| selector           | jsonb   | '{}'::jsonb | false    |                                                 |          |                                                     |         |
| source_key         | text    |             | false    |                                                 |          | [next.ontology_item](next.ontology_item.md)         |         |
| source_kind        | text    |             | true     | GENERATED ALWAYS AS 'concept'::text STORED      |          | [next.ontology_item](next.ontology_item.md)         |         |
| target_key         | text    |             | false    |                                                 |          | [next.ontology_item](next.ontology_item.md)         |         |
| version            | integer |             | false    |                                                 |          | [next.ontology_revision](next.ontology_revision.md) |         |

## Viewpoints

| Name                              | Definition                                     |
| --------------------------------- | ---------------------------------------------- |
| [Ontology](viewpoint-ontology.md) | Versioned record definitions and publications. |

## Constraints

| Name                                              | Type        | Definition                                                                             |
| ------------------------------------------------- | ----------- | -------------------------------------------------------------------------------------- |
| ontology_relationship_binding_check               | CHECK       | CHECK ((jsonb_typeof(binding) = 'object'::text))                                       |
| ontology_relationship_check                       | CHECK       | CHECK ((maximum >= minimum))                                                           |
| ontology_relationship_check1                      | CHECK       | CHECK ((num_nonnulls(owning_object, enforcement_object, binding) = ANY (ARRAY[0, 3]))) |
| ontology_relationship_check2                      | CHECK       | CHECK (((enforcement_object IS NOT NULL) OR (read_key IS NOT NULL)))                   |
| ontology_relationship_direction_check             | CHECK       | CHECK ((direction = ANY (ARRAY['forward'::text, 'reverse'::text])))                    |
| ontology_relationship_direction_not_null          | n           | NOT NULL direction                                                                     |
| ontology_relationship_key_not_null                | n           | NOT NULL key                                                                           |
| ontology_relationship_kind_key_version_fkey       | FOREIGN KEY | FOREIGN KEY (kind, key, version) REFERENCES ontology_revision(kind, key, version)      |
| ontology_relationship_minimum_check               | CHECK       | CHECK ((minimum >= 0))                                                                 |
| ontology_relationship_minimum_not_null            | n           | NOT NULL minimum                                                                       |
| ontology_relationship_pkey                        | PRIMARY KEY | PRIMARY KEY (key, version)                                                             |
| ontology_relationship_rule_kind_rule_key_fkey     | FOREIGN KEY | FOREIGN KEY (rule_kind, rule_key) REFERENCES ontology_item(kind, key)                  |
| ontology_relationship_selector_check              | CHECK       | CHECK ((jsonb_typeof(selector) = 'object'::text))                                      |
| ontology_relationship_selector_not_null           | n           | NOT NULL selector                                                                      |
| ontology_relationship_source_key_not_null         | n           | NOT NULL source_key                                                                    |
| ontology_relationship_source_kind_source_key_fkey | FOREIGN KEY | FOREIGN KEY (source_kind, source_key) REFERENCES ontology_item(kind, key)              |
| ontology_relationship_source_kind_target_key_fkey | FOREIGN KEY | FOREIGN KEY (source_kind, target_key) REFERENCES ontology_item(kind, key)              |
| ontology_relationship_target_key_not_null         | n           | NOT NULL target_key                                                                    |
| ontology_relationship_version_not_null            | n           | NOT NULL version                                                                       |

## Indexes

| Name                       | Definition                                                                                              |
| -------------------------- | ------------------------------------------------------------------------------------------------------- |
| ontology_relationship_pkey | CREATE UNIQUE INDEX ontology_relationship_pkey ON next.ontology_relationship USING btree (key, version) |

## Triggers

| Name                   | Definition                                                                                                                                                                 |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ontology_draft_content | CREATE TRIGGER ontology_draft_content BEFORE INSERT OR DELETE OR UPDATE ON next.ontology_relationship FOR EACH ROW EXECUTE FUNCTION ontology_draft_content('relationship') |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
