# next.deal_presentation_crop

## Columns

| Name        | Type  | Default           | Nullable | Extra Definition                                           | Children | Parents                                                     | Comment |
| ----------- | ----- | ----------------- | -------- | ---------------------------------------------------------- | -------- | ----------------------------------------------------------- | ------- |
| created_by  | uuid  |                   | false    |                                                            |          | [next.app_user](next.app_user.md)                           |         |
| deal_id     | uuid  |                   | false    |                                                            |          | [next.deal](next.deal.md) [next.document](next.document.md) |         |
| document_id | uuid  |                   | false    |                                                            |          | [next.document](next.document.md)                           |         |
| id          | uuid  | gen_random_uuid() | false    |                                                            |          |                                                             |         |
| metadata    | jsonb |                   | false    |                                                            |          |                                                             |         |
| sha256      | text  |                   | false    | GENERATED ALWAYS AS (metadata -\>\> 'sha256'::text) STORED |          |                                                             |         |

## Viewpoints

| Name                        | Definition                                                                  |
| --------------------------- | --------------------------------------------------------------------------- |
| [Deals](viewpoint-deals.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                                    | Type        | Definition                                                                             |
| ------------------------------------------------------- | ----------- | -------------------------------------------------------------------------------------- |
| deal_presentation_crop_check                            | CHECK       | CHECK ((NOT ((document_id)::text IS DISTINCT FROM (metadata ->> 'documentId'::text)))) |
| deal_presentation_crop_created_by_fkey                  | FOREIGN KEY | FOREIGN KEY (created_by) REFERENCES app_user(id)                                       |
| deal_presentation_crop_created_by_not_null              | n           | NOT NULL created_by                                                                    |
| deal_presentation_crop_deal_id_document_id_metadata_key | UNIQUE      | UNIQUE (deal_id, document_id, metadata)                                                |
| deal_presentation_crop_deal_id_fkey                     | FOREIGN KEY | FOREIGN KEY (deal_id) REFERENCES deal(id)                                              |
| deal_presentation_crop_deal_id_not_null                 | n           | NOT NULL deal_id                                                                       |
| deal_presentation_crop_document_id_deal_id_fkey         | FOREIGN KEY | FOREIGN KEY (document_id, deal_id) REFERENCES document(id, deal_id)                    |
| deal_presentation_crop_document_id_not_null             | n           | NOT NULL document_id                                                                   |
| deal_presentation_crop_id_not_null                      | n           | NOT NULL id                                                                            |
| deal_presentation_crop_metadata_check                   | CHECK       | CHECK ((jsonb_typeof(metadata) = 'object'::text))                                      |
| deal_presentation_crop_metadata_not_null                | n           | NOT NULL metadata                                                                      |
| deal_presentation_crop_pkey                             | PRIMARY KEY | PRIMARY KEY (id)                                                                       |
| deal_presentation_crop_sha256_check                     | CHECK       | CHECK ((sha256 ~ '^[0-9a-f]{64}$'::text))                                              |
| deal_presentation_crop_sha256_not_null                  | n           | NOT NULL sha256                                                                        |

## Indexes

| Name                                                    | Definition                                                                                                                                              |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| deal_presentation_crop_deal_id_document_id_metadata_key | CREATE UNIQUE INDEX deal_presentation_crop_deal_id_document_id_metadata_key ON next.deal_presentation_crop USING btree (deal_id, document_id, metadata) |
| deal_presentation_crop_pkey                             | CREATE UNIQUE INDEX deal_presentation_crop_pkey ON next.deal_presentation_crop USING btree (id)                                                         |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
