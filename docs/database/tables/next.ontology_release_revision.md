# next.ontology_release_revision

## Columns

| Name            | Type    | Default | Nullable | Extra Definition                            | Children                                                    | Parents                                             | Comment |
| --------------- | ------- | ------- | -------- | ------------------------------------------- | ----------------------------------------------------------- | --------------------------------------------------- | ------- |
| key             | text    |         | false    |                                             | [next.doc_ontology_revision](next.doc_ontology_revision.md) | [next.ontology_revision](next.ontology_revision.md) |         |
| kind            | text    |         | false    |                                             | [next.doc_ontology_revision](next.doc_ontology_revision.md) | [next.ontology_revision](next.ontology_revision.md) |         |
| release_key     | text    |         | false    |                                             | [next.doc_ontology_revision](next.doc_ontology_revision.md) | [next.ontology_release](next.ontology_release.md)   |         |
| revision_status | text    |         | true     | GENERATED ALWAYS AS 'approved'::text STORED |                                                             | [next.ontology_revision](next.ontology_revision.md) |         |
| version         | integer |         | false    |                                             | [next.doc_ontology_revision](next.doc_ontology_revision.md) | [next.ontology_revision](next.ontology_revision.md) |         |

## Viewpoints

| Name                              | Definition                                     |
| --------------------------------- | ---------------------------------------------- |
| [Ontology](viewpoint-ontology.md) | Versioned record definitions and publications. |

## Constraints

| Name                                                            | Type        | Definition                                                                                                 |
| --------------------------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------- |
| ontology_release_revision_exact_member                          | UNIQUE      | UNIQUE (release_key, kind, key, version)                                                                   |
| ontology_release_revision_key_not_null                          | n           | NOT NULL key                                                                                               |
| ontology_release_revision_kind_key_version_revision_status_fkey | FOREIGN KEY | FOREIGN KEY (kind, key, version, revision_status) REFERENCES ontology_revision(kind, key, version, status) |
| ontology_release_revision_kind_not_null                         | n           | NOT NULL kind                                                                                              |
| ontology_release_revision_pkey                                  | PRIMARY KEY | PRIMARY KEY (release_key, kind, key)                                                                       |
| ontology_release_revision_release_key_fkey                      | FOREIGN KEY | FOREIGN KEY (release_key) REFERENCES ontology_release(key)                                                 |
| ontology_release_revision_release_key_not_null                  | n           | NOT NULL release_key                                                                                       |
| ontology_release_revision_version_not_null                      | n           | NOT NULL version                                                                                           |

## Indexes

| Name                                   | Definition                                                                                                                                 |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| ontology_release_revision_exact_member | CREATE UNIQUE INDEX ontology_release_revision_exact_member ON next.ontology_release_revision USING btree (release_key, kind, key, version) |
| ontology_release_revision_pkey         | CREATE UNIQUE INDEX ontology_release_revision_pkey ON next.ontology_release_revision USING btree (release_key, kind, key)                  |

## Triggers

| Name                              | Definition                                                                                                                                                                             |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ontology_release_membership_guard | CREATE TRIGGER ontology_release_membership_guard BEFORE INSERT OR DELETE OR UPDATE ON next.ontology_release_revision FOR EACH ROW EXECUTE FUNCTION ontology_release_membership_guard() |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
