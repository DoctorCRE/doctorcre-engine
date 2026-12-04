# next.portal_document_request

## Columns

| Name           | Type   | Default                                                               | Nullable | Children                                    | Parents                           | Comment |
| -------------- | ------ | --------------------------------------------------------------------- | -------- | ------------------------------------------- | --------------------------------- | ------- |
| accepted_types | text[] | ARRAY['application/pdf'::text, 'image/jpeg'::text, 'image/png'::text] | false    |                                             |                                   |         |
| deal_id        | uuid   |                                                                       | false    | [next.portal_upload](next.portal_upload.md) | [next.deal](next.deal.md)         |         |
| due_on         | date   |                                                                       | true     |                                             |                                   |         |
| id             | uuid   | gen_random_uuid()                                                     | false    | [next.portal_upload](next.portal_upload.md) |                                   |         |
| label          | text   |                                                                       | false    |                                             |                                   |         |
| party_id       | uuid   |                                                                       | false    | [next.portal_upload](next.portal_upload.md) | [next.party](next.party.md)       |         |
| requested_by   | uuid   |                                                                       | false    |                                             | [next.app_user](next.app_user.md) |         |
| review_note    | text   |                                                                       | true     |                                             |                                   |         |
| state          | text   | 'requested'::text                                                     | false    |                                             |                                   |         |

## Viewpoints

| Name                                        | Definition                                      |
| ------------------------------------------- | ----------------------------------------------- |
| [Client portal](viewpoint-client-portal.md) | Enrollment, shared records and client activity. |

## Constraints

| Name                                            | Type        | Definition                                                                                                                                |
| ----------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| portal_document_request_accepted_types_check    | CHECK       | CHECK (((cardinality(accepted_types) > 0) AND (accepted_types <@ ARRAY['application/pdf'::text, 'image/jpeg'::text, 'image/png'::text]))) |
| portal_document_request_accepted_types_not_null | n           | NOT NULL accepted_types                                                                                                                   |
| portal_document_request_deal_id_fkey            | FOREIGN KEY | FOREIGN KEY (deal_id) REFERENCES deal(id)                                                                                                 |
| portal_document_request_deal_id_not_null        | n           | NOT NULL deal_id                                                                                                                          |
| portal_document_request_id_deal_id_party_id_key | UNIQUE      | UNIQUE (id, deal_id, party_id)                                                                                                            |
| portal_document_request_id_not_null             | n           | NOT NULL id                                                                                                                               |
| portal_document_request_label_check             | CHECK       | CHECK ((label ~ '\S'::text))                                                                                                              |
| portal_document_request_label_not_null          | n           | NOT NULL label                                                                                                                            |
| portal_document_request_party_id_fkey           | FOREIGN KEY | FOREIGN KEY (party_id) REFERENCES party(id)                                                                                               |
| portal_document_request_party_id_not_null       | n           | NOT NULL party_id                                                                                                                         |
| portal_document_request_pkey                    | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                          |
| portal_document_request_requested_by_fkey       | FOREIGN KEY | FOREIGN KEY (requested_by) REFERENCES app_user(id)                                                                                        |
| portal_document_request_requested_by_not_null   | n           | NOT NULL requested_by                                                                                                                     |
| portal_document_request_state_check             | CHECK       | CHECK ((state = ANY (ARRAY['requested'::text, 'in_review'::text, 'accepted'::text])))                                                     |
| portal_document_request_state_not_null          | n           | NOT NULL state                                                                                                                            |

## Indexes

| Name                                            | Definition                                                                                                                              |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| portal_document_request_contact                 | CREATE INDEX portal_document_request_contact ON next.portal_document_request USING btree (party_id, deal_id)                            |
| portal_document_request_id_deal_id_party_id_key | CREATE UNIQUE INDEX portal_document_request_id_deal_id_party_id_key ON next.portal_document_request USING btree (id, deal_id, party_id) |
| portal_document_request_pkey                    | CREATE UNIQUE INDEX portal_document_request_pkey ON next.portal_document_request USING btree (id)                                       |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
