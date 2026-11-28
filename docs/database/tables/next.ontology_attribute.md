# next.ontology_attribute

## Columns

| Name           | Type    | Default | Nullable | Extra Definition                             | Children | Parents                                             | Comment |
| -------------- | ------- | ------- | -------- | -------------------------------------------- | -------- | --------------------------------------------------- | ------- |
| empty_meaning  | text    |         | false    |                                              |          |                                                     |         |
| key            | text    |         | false    |                                              |          | [next.ontology_revision](next.ontology_revision.md) |         |
| kind           | text    |         | true     | GENERATED ALWAYS AS 'attribute'::text STORED |          | [next.ontology_revision](next.ontology_revision.md) |         |
| owner_key      | text    |         | false    |                                              |          | [next.ontology_item](next.ontology_item.md)         |         |
| owner_kind     | text    |         | false    |                                              |          | [next.ontology_item](next.ontology_item.md)         |         |
| source_field   | text    |         | false    |                                              |          |                                                     |         |
| storage_object | text    |         | false    |                                              |          |                                                     |         |
| unit           | text    |         | true     |                                              |          |                                                     |         |
| value_type     | text    |         | false    |                                              |          |                                                     |         |
| version        | integer |         | false    |                                              |          | [next.ontology_revision](next.ontology_revision.md) |         |

## Viewpoints

| Name                              | Definition                                     |
| --------------------------------- | ---------------------------------------------- |
| [Ontology](viewpoint-ontology.md) | Versioned record definitions and publications. |

## Constraints

| Name                                         | Type        | Definition                                                                        |
| -------------------------------------------- | ----------- | --------------------------------------------------------------------------------- |
| ontology_attribute_empty_meaning_check       | CHECK       | CHECK ((empty_meaning ~ '\S'::text))                                              |
| ontology_attribute_empty_meaning_not_null    | n           | NOT NULL empty_meaning                                                            |
| ontology_attribute_key_not_null              | n           | NOT NULL key                                                                      |
| ontology_attribute_kind_key_version_fkey     | FOREIGN KEY | FOREIGN KEY (kind, key, version) REFERENCES ontology_revision(kind, key, version) |
| ontology_attribute_owner_key_not_null        | n           | NOT NULL owner_key                                                                |
| ontology_attribute_owner_kind_check          | CHECK       | CHECK ((owner_kind = ANY (ARRAY['concept'::text, 'metric'::text])))               |
| ontology_attribute_owner_kind_not_null       | n           | NOT NULL owner_kind                                                               |
| ontology_attribute_owner_kind_owner_key_fkey | FOREIGN KEY | FOREIGN KEY (owner_kind, owner_key) REFERENCES ontology_item(kind, key)           |
| ontology_attribute_pkey                      | PRIMARY KEY | PRIMARY KEY (key, version)                                                        |
| ontology_attribute_source_field_not_null     | n           | NOT NULL source_field                                                             |
| ontology_attribute_storage_object_not_null   | n           | NOT NULL storage_object                                                           |
| ontology_attribute_value_type_not_null       | n           | NOT NULL value_type                                                               |
| ontology_attribute_version_not_null          | n           | NOT NULL version                                                                  |

## Indexes

| Name                    | Definition                                                                                        |
| ----------------------- | ------------------------------------------------------------------------------------------------- |
| ontology_attribute_pkey | CREATE UNIQUE INDEX ontology_attribute_pkey ON next.ontology_attribute USING btree (key, version) |

## Triggers

| Name                   | Definition                                                                                                                                                           |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ontology_draft_content | CREATE TRIGGER ontology_draft_content BEFORE INSERT OR DELETE OR UPDATE ON next.ontology_attribute FOR EACH ROW EXECUTE FUNCTION ontology_draft_content('attribute') |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
