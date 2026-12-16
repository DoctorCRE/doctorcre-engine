# next.doc_event

## Columns

| Name           | Type                     | Default           | Nullable | Children                          | Parents                           | Comment |
| -------------- | ------------------------ | ----------------- | -------- | --------------------------------- | --------------------------------- | ------- |
| created_at     | timestamp with time zone | now()             | false    |                                   |                                   |         |
| detected_at    | timestamp with time zone | now()             | false    |                                   |                                   |         |
| expires_at     | timestamp with time zone |                   | true     |                                   |                                   |         |
| id             | uuid                     | gen_random_uuid() | false    | [next.doc_work](next.doc_work.md) |                                   |         |
| job_id         | uuid                     |                   | true     |                                   | [next.doc_work](next.doc_work.md) |         |
| kind           | text                     |                   | false    |                                   |                                   |         |
| occurrence_key | text                     |                   | false    |                                   |                                   |         |
| owner_user_id  | uuid                     |                   | false    |                                   | [next.app_user](next.app_user.md) |         |
| record_id      | uuid                     |                   | false    |                                   |                                   |         |
| record_kind    | text                     |                   | false    |                                   |                                   |         |
| source_version | text                     |                   | false    |                                   |                                   |         |

## Viewpoints

| Name                    | Definition                                                                  |
| ----------------------- | --------------------------------------------------------------------------- |
| [Doc](viewpoint-doc.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                              | Type        | Definition                                                                                                                                                                                                                                                                                                         |
| --------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| doc_event_created_at_not_null     | n           | NOT NULL created_at                                                                                                                                                                                                                                                                                                |
| doc_event_detected_at_check       | CHECK       | CHECK (isfinite(detected_at))                                                                                                                                                                                                                                                                                      |
| doc_event_detected_at_not_null    | n           | NOT NULL detected_at                                                                                                                                                                                                                                                                                               |
| doc_event_expires_at_check        | CHECK       | CHECK (isfinite(expires_at))                                                                                                                                                                                                                                                                                       |
| doc_event_id_not_null             | n           | NOT NULL id                                                                                                                                                                                                                                                                                                        |
| doc_event_job_id_fkey             | FOREIGN KEY | FOREIGN KEY (job_id) REFERENCES doc_work(id) DEFERRABLE INITIALLY DEFERRED                                                                                                                                                                                                                                         |
| doc_event_kind_check              | CHECK       | CHECK ((kind = ANY (ARRAY['date_ahead'::text, 'development_match'::text, 'deal_no_next_step'::text, 'deal_quiet'::text, 'email_unanswered'::text, 'signed_document_filed'::text, 'call_finished'::text, 'portal_upload'::text, 'website_inquiry'::text, 'collector_failed'::text, 'weekly_practice_list'::text]))) |
| doc_event_kind_not_null           | n           | NOT NULL kind                                                                                                                                                                                                                                                                                                      |
| doc_event_occurrence_key_check    | CHECK       | CHECK ((occurrence_key ~ '\S'::text))                                                                                                                                                                                                                                                                              |
| doc_event_occurrence_key_key      | UNIQUE      | UNIQUE (occurrence_key)                                                                                                                                                                                                                                                                                            |
| doc_event_occurrence_key_not_null | n           | NOT NULL occurrence_key                                                                                                                                                                                                                                                                                            |
| doc_event_owner_user_id_fkey      | FOREIGN KEY | FOREIGN KEY (owner_user_id) REFERENCES app_user(id)                                                                                                                                                                                                                                                                |
| doc_event_owner_user_id_not_null  | n           | NOT NULL owner_user_id                                                                                                                                                                                                                                                                                             |
| doc_event_pkey                    | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                                                                                                                                                                                                   |
| doc_event_record_id_not_null      | n           | NOT NULL record_id                                                                                                                                                                                                                                                                                                 |
| doc_event_record_kind_check       | CHECK       | CHECK ((record_kind ~ '\S'::text))                                                                                                                                                                                                                                                                                 |
| doc_event_record_kind_not_null    | n           | NOT NULL record_kind                                                                                                                                                                                                                                                                                               |
| doc_event_source_version_check    | CHECK       | CHECK ((source_version ~ '\S'::text))                                                                                                                                                                                                                                                                              |
| doc_event_source_version_not_null | n           | NOT NULL source_version                                                                                                                                                                                                                                                                                            |

## Indexes

| Name                         | Definition                                                                                                      |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------- |
| doc_event_occurrence_key_key | CREATE UNIQUE INDEX doc_event_occurrence_key_key ON next.doc_event USING btree (occurrence_key)                 |
| doc_event_owner_recent       | CREATE INDEX doc_event_owner_recent ON next.doc_event USING btree (owner_user_id, detected_at DESC)             |
| doc_event_owner_record       | CREATE INDEX doc_event_owner_record ON next.doc_event USING btree (owner_user_id, kind, record_kind, record_id) |
| doc_event_pkey               | CREATE UNIQUE INDEX doc_event_pkey ON next.doc_event USING btree (id)                                           |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
