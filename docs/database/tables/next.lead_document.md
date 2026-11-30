# next.lead_document

## Columns

| Name             | Type    | Default | Nullable | Extra Definition                                    | Children                                                                                            | Parents                                                                                 | Comment |
| ---------------- | ------- | ------- | -------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------- |
| document_id      | uuid    |         | false    |                                                     | [next.document_extraction](next.document_extraction.md) [next.lead_document](next.lead_document.md) | [next.document](next.document.md)                                                       |         |
| kind             | text    |         | false    |                                                     | [next.lead_document](next.lead_document.md)                                                         | [next.document_kind](next.document_kind.md) [next.lead_document](next.lead_document.md) |         |
| lead_id          | uuid    |         | false    |                                                     | [next.lead_document](next.lead_document.md)                                                         | [next.lead_document](next.lead_document.md) [next.party](next.party.md)                 |         |
| previous_version | integer |         | true     | GENERATED ALWAYS AS NULLIF((version - 1), 0) STORED |                                                                                                     | [next.lead_document](next.lead_document.md)                                             |         |
| supersedes_id    | uuid    |         | true     |                                                     |                                                                                                     | [next.lead_document](next.lead_document.md)                                             |         |
| version          | integer | 1       | false    |                                                     | [next.lead_document](next.lead_document.md)                                                         |                                                                                         |         |

## Viewpoints

| Name                                | Definition                                                                  |
| ----------------------------------- | --------------------------------------------------------------------------- |
| [Documents](viewpoint-documents.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                               | Type        | Definition                                                                                                                 |
| -------------------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------- |
| lead_document_document_id_fkey                     | FOREIGN KEY | FOREIGN KEY (document_id) REFERENCES document(id)                                                                          |
| lead_document_document_id_lead_id_kind_version_key | UNIQUE      | UNIQUE (document_id, lead_id, kind, version)                                                                               |
| lead_document_document_id_not_null                 | n           | NOT NULL document_id                                                                                                       |
| lead_document_kind_fkey                            | FOREIGN KEY | FOREIGN KEY (kind) REFERENCES document_kind(slug)                                                                          |
| lead_document_kind_not_null                        | n           | NOT NULL kind                                                                                                              |
| lead_document_lead_id_fkey                         | FOREIGN KEY | FOREIGN KEY (lead_id) REFERENCES party(id)                                                                                 |
| lead_document_lead_id_not_null                     | n           | NOT NULL lead_id                                                                                                           |
| lead_document_pkey                                 | PRIMARY KEY | PRIMARY KEY (document_id)                                                                                                  |
| lead_document_previous_version                     | FOREIGN KEY | FOREIGN KEY (supersedes_id, lead_id, kind, previous_version) REFERENCES lead_document(document_id, lead_id, kind, version) |
| lead_document_supersedes_id_key                    | UNIQUE      | UNIQUE (supersedes_id)                                                                                                     |
| lead_document_version_check                        | CHECK       | CHECK ((version >= 1))                                                                                                     |
| lead_document_version_has_predecessor              | CHECK       | CHECK (((version = 1) = (supersedes_id IS NULL)))                                                                          |
| lead_document_version_not_null                     | n           | NOT NULL version                                                                                                           |

## Indexes

| Name                                               | Definition                                                                                                                                     |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| lead_document_document_id_lead_id_kind_version_key | CREATE UNIQUE INDEX lead_document_document_id_lead_id_kind_version_key ON next.lead_document USING btree (document_id, lead_id, kind, version) |
| lead_document_lead_id_idx                          | CREATE INDEX lead_document_lead_id_idx ON next.lead_document USING btree (lead_id)                                                             |
| lead_document_pkey                                 | CREATE UNIQUE INDEX lead_document_pkey ON next.lead_document USING btree (document_id)                                                         |
| lead_document_supersedes_id_key                    | CREATE UNIQUE INDEX lead_document_supersedes_id_key ON next.lead_document USING btree (supersedes_id)                                          |

## Triggers

| Name                 | Definition                                                                                                                   |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| lead_document_stored | CREATE TRIGGER lead_document_stored BEFORE INSERT ON next.lead_document FOR EACH ROW EXECUTE FUNCTION lead_document_stored() |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
