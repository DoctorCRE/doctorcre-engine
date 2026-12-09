# next.portal_upload

## Columns

| Name           | Type                     | Default               | Nullable | Children | Parents                                                                                           | Comment |
| -------------- | ------------------------ | --------------------- | -------- | -------- | ------------------------------------------------------------------------------------------------- | ------- |
| activity_id    | uuid                     |                       | true     |          | [next.activity](next.activity.md)                                                                 |         |
| attempt        | uuid                     |                       | false    |          |                                                                                                   |         |
| bytes          | integer                  |                       | false    |          |                                                                                                   |         |
| created_at     | timestamp with time zone | statement_timestamp() | false    |          |                                                                                                   |         |
| deal_id        | uuid                     |                       | false    |          | [next.document](next.document.md) [next.portal_document_request](next.portal_document_request.md) |         |
| document_id    | uuid                     |                       | true     |          | [next.document](next.document.md)                                                                 |         |
| id             | uuid                     | gen_random_uuid()     | false    |          |                                                                                                   |         |
| mime           | text                     |                       | false    |          |                                                                                                   |         |
| quarantine_key | text                     |                       | false    |          |                                                                                                   |         |
| request_id     | uuid                     |                       | false    |          | [next.portal_document_request](next.portal_document_request.md)                                   |         |
| review_note    | text                     |                       | true     |          |                                                                                                   |         |
| sha256         | text                     |                       | false    |          |                                                                                                   |         |
| state          | text                     |                       | false    |          |                                                                                                   |         |
| uploaded_by    | uuid                     |                       | false    |          | [next.portal_document_request](next.portal_document_request.md)                                   |         |

## Viewpoints

| Name                                        | Definition                                      |
| ------------------------------------------- | ----------------------------------------------- |
| [Client portal](viewpoint-client-portal.md) | Enrollment, shared records and client activity. |

## Constraints

| Name                                              | Type        | Definition                                                                                                   |
| ------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------ |
| portal_upload_activity_id_fkey                    | FOREIGN KEY | FOREIGN KEY (activity_id) REFERENCES activity(id)                                                            |
| portal_upload_activity_id_key                     | UNIQUE      | UNIQUE (activity_id)                                                                                         |
| portal_upload_attempt_not_null                    | n           | NOT NULL attempt                                                                                             |
| portal_upload_bytes_check                         | CHECK       | CHECK (((bytes >= 1) AND (bytes <= 26214400)))                                                               |
| portal_upload_bytes_not_null                      | n           | NOT NULL bytes                                                                                               |
| portal_upload_check                               | CHECK       | CHECK (((state = 'accepted'::text) = (document_id IS NOT NULL)))                                             |
| portal_upload_created_at_not_null                 | n           | NOT NULL created_at                                                                                          |
| portal_upload_deal_id_not_null                    | n           | NOT NULL deal_id                                                                                             |
| portal_upload_document_id_deal_id_fkey            | FOREIGN KEY | FOREIGN KEY (document_id, deal_id) REFERENCES document(id, deal_id)                                          |
| portal_upload_document_id_key                     | UNIQUE      | UNIQUE (document_id)                                                                                         |
| portal_upload_id_not_null                         | n           | NOT NULL id                                                                                                  |
| portal_upload_mime_check                          | CHECK       | CHECK ((mime = ANY (ARRAY['application/pdf'::text, 'image/jpeg'::text, 'image/png'::text])))                 |
| portal_upload_mime_not_null                       | n           | NOT NULL mime                                                                                                |
| portal_upload_pkey                                | PRIMARY KEY | PRIMARY KEY (id)                                                                                             |
| portal_upload_quarantine_key_check                | CHECK       | CHECK ((quarantine_key ~ '^portal-quarantine/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'::text))             |
| portal_upload_quarantine_key_key                  | UNIQUE      | UNIQUE (quarantine_key)                                                                                      |
| portal_upload_quarantine_key_not_null             | n           | NOT NULL quarantine_key                                                                                      |
| portal_upload_request_id_attempt_key              | UNIQUE      | UNIQUE (request_id, attempt)                                                                                 |
| portal_upload_request_id_deal_id_uploaded_by_fkey | FOREIGN KEY | FOREIGN KEY (request_id, deal_id, uploaded_by) REFERENCES portal_document_request(id, deal_id, party_id)     |
| portal_upload_request_id_not_null                 | n           | NOT NULL request_id                                                                                          |
| portal_upload_sha256_check                        | CHECK       | CHECK ((sha256 ~ '^[0-9a-f]{64}$'::text))                                                                    |
| portal_upload_sha256_not_null                     | n           | NOT NULL sha256                                                                                              |
| portal_upload_state_check                         | CHECK       | CHECK ((state = ANY (ARRAY['checking'::text, 'in_review'::text, 'accepted'::text, 'needs_reupload'::text]))) |
| portal_upload_state_not_null                      | n           | NOT NULL state                                                                                               |
| portal_upload_uploaded_by_not_null                | n           | NOT NULL uploaded_by                                                                                         |

## Indexes

| Name                                 | Definition                                                                                                       |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| portal_upload_activity_id_key        | CREATE UNIQUE INDEX portal_upload_activity_id_key ON next.portal_upload USING btree (activity_id)                |
| portal_upload_contact                | CREATE INDEX portal_upload_contact ON next.portal_upload USING btree (uploaded_by, deal_id)                      |
| portal_upload_document_id_key        | CREATE UNIQUE INDEX portal_upload_document_id_key ON next.portal_upload USING btree (document_id)                |
| portal_upload_pkey                   | CREATE UNIQUE INDEX portal_upload_pkey ON next.portal_upload USING btree (id)                                    |
| portal_upload_quarantine_key_key     | CREATE UNIQUE INDEX portal_upload_quarantine_key_key ON next.portal_upload USING btree (quarantine_key)          |
| portal_upload_request_id_attempt_key | CREATE UNIQUE INDEX portal_upload_request_id_attempt_key ON next.portal_upload USING btree (request_id, attempt) |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
