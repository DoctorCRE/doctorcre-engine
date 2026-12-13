# next.document_extraction_projection

## Columns

| Name          | Type  | Default | Nullable | Children | Parents                                                 | Comment |
| ------------- | ----- | ------- | -------- | -------- | ------------------------------------------------------- | ------- |
| coverage      | text  |         | true     |          |                                                         |         |
| extraction_id | uuid  |         | false    |          | [next.document_extraction](next.document_extraction.md) |         |
| grounded      | jsonb |         | true     |          |                                                         |         |
| source_id     | uuid  |         | true     |          | [next.document_extraction](next.document_extraction.md) |         |

## Viewpoints

| Name                                | Definition                                                                  |
| ----------------------------------- | --------------------------------------------------------------------------- |
| [Documents](viewpoint-documents.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                                  | Type        | Definition                                                                                                                                                                                                                                                      |
| ----------------------------------------------------- | ----------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| document_extraction_projection_check                  | CHECK       | CHECK ((source_id IS DISTINCT FROM extraction_id))                                                                                                                                                                                                              |
| document_extraction_projection_check1                 | CHECK       | CHECK (((source_id IS NULL) = (coverage IS NOT NULL)))                                                                                                                                                                                                          |
| document_extraction_projection_check2                 | CHECK       | CHECK (((grounded IS NOT NULL) = ((source_id IS NOT NULL) OR (coverage = ANY (ARRAY['complete'::text, 'partial'::text, 'unknown'::text])))))                                                                                                                    |
| document_extraction_projection_coverage_check         | CHECK       | CHECK ((coverage = ANY (ARRAY['complete'::text, 'partial'::text, 'no_text'::text, 'unavailable'::text, 'unknown'::text])))                                                                                                                                      |
| document_extraction_projection_extraction_id_fkey     | FOREIGN KEY | FOREIGN KEY (extraction_id) REFERENCES document_extraction(id)                                                                                                                                                                                                  |
| document_extraction_projection_extraction_id_not_null | n           | NOT NULL extraction_id                                                                                                                                                                                                                                          |
| document_extraction_projection_grounded_check         | CHECK       | CHECK (((grounded IS NULL) OR (((jsonb_typeof(grounded) = 'object'::text) AND (grounded @> '{"v": 1}'::jsonb) AND (jsonb_typeof((grounded -> 'readings'::text)) = 'array'::text) AND (jsonb_typeof((grounded -> 'problems'::text)) = 'array'::text)) IS TRUE))) |
| document_extraction_projection_pkey                   | PRIMARY KEY | PRIMARY KEY (extraction_id)                                                                                                                                                                                                                                     |
| document_extraction_projection_source_id_fkey         | FOREIGN KEY | FOREIGN KEY (source_id) REFERENCES document_extraction(id)                                                                                                                                                                                                      |
| document_extraction_projection_source_id_key          | UNIQUE      | UNIQUE (source_id)                                                                                                                                                                                                                                              |

## Indexes

| Name                                         | Definition                                                                                                                      |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| document_extraction_projection_pkey          | CREATE UNIQUE INDEX document_extraction_projection_pkey ON next.document_extraction_projection USING btree (extraction_id)      |
| document_extraction_projection_source_id_key | CREATE UNIQUE INDEX document_extraction_projection_source_id_key ON next.document_extraction_projection USING btree (source_id) |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
