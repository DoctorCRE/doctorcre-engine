# next.deal_document_comment

## Columns

| Name                | Type                     | Default           | Nullable | Children                                                              | Parents                                                 | Comment |
| ------------------- | ------------------------ | ----------------- | -------- | --------------------------------------------------------------------- | ------------------------------------------------------- | ------- |
| author_user_id      | uuid                     |                   | false    |                                                                       | [next.app_user](next.app_user.md)                       |         |
| changed_at          | timestamp with time zone |                   | false    |                                                                       |                                                         |         |
| changed_by_job      | text                     |                   | true     |                                                                       | [next.job](next.job.md)                                 |         |
| changed_by_user_id  | uuid                     |                   | true     |                                                                       | [next.app_user](next.app_user.md)                       |         |
| changed_for_user_id | uuid                     |                   | true     |                                                                       | [next.app_user](next.app_user.md)                       |         |
| comment             | text                     |                   | false    |                                                                       |                                                         |         |
| content_hash        | text                     |                   | false    |                                                                       |                                                         |         |
| created_at          | timestamp with time zone | now()             | false    |                                                                       |                                                         |         |
| deal_id             | uuid                     |                   | false    |                                                                       | [next.document](next.document.md)                       |         |
| document_id         | uuid                     |                   | false    |                                                                       | [next.document](next.document.md)                       |         |
| extraction_id       | uuid                     |                   | false    |                                                                       | [next.document_extraction](next.document_extraction.md) |         |
| id                  | uuid                     | gen_random_uuid() | false    | [next.activity_document_citation](next.activity_document_citation.md) |                                                         |         |
| page                | integer                  |                   | false    |                                                                       |                                                         |         |
| quote               | text                     |                   | false    |                                                                       |                                                         |         |
| revision            | integer                  | 1                 | false    |                                                                       |                                                         |         |
| updated_at          | timestamp with time zone | now()             | false    |                                                                       |                                                         |         |
| utf16_end           | integer                  |                   | false    |                                                                       |                                                         |         |
| utf16_start         | integer                  |                   | false    |                                                                       |                                                         |         |

## Viewpoints

| Name                                | Definition                                                                  |
| ----------------------------------- | --------------------------------------------------------------------------- |
| [Documents](viewpoint-documents.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                             | Type        | Definition                                                                                                                           |
| ------------------------------------------------ | ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| deal_document_comment_author_user_id_fkey        | FOREIGN KEY | FOREIGN KEY (author_user_id) REFERENCES app_user(id)                                                                                 |
| deal_document_comment_author_user_id_not_null    | n           | NOT NULL author_user_id                                                                                                              |
| deal_document_comment_changed_at_not_null        | n           | NOT NULL changed_at                                                                                                                  |
| deal_document_comment_changed_by_a_user_or_a_job | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL)))) |
| deal_document_comment_changed_by_job_fkey        | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                    |
| deal_document_comment_changed_by_user_id_fkey    | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                             |
| deal_document_comment_changed_for_user_id_fkey   | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                            |
| deal_document_comment_check                      | CHECK       | CHECK ((utf16_end > utf16_start))                                                                                                    |
| deal_document_comment_comment_check              | CHECK       | CHECK (((comment = btrim(comment)) AND (comment ~ '\S'::text) AND (char_length(comment) <= 4000)))                                   |
| deal_document_comment_comment_not_null           | n           | NOT NULL comment                                                                                                                     |
| deal_document_comment_content_hash_check         | CHECK       | CHECK ((content_hash ~ '^[0-9a-f]{64}$'::text))                                                                                      |
| deal_document_comment_content_hash_not_null      | n           | NOT NULL content_hash                                                                                                                |
| deal_document_comment_created_at_not_null        | n           | NOT NULL created_at                                                                                                                  |
| deal_document_comment_deal_id_not_null           | n           | NOT NULL deal_id                                                                                                                     |
| deal_document_comment_document_id_deal_id_fkey   | FOREIGN KEY | FOREIGN KEY (document_id, deal_id) REFERENCES document(id, deal_id)                                                                  |
| deal_document_comment_document_id_not_null       | n           | NOT NULL document_id                                                                                                                 |
| deal_document_comment_extraction_id_fkey         | FOREIGN KEY | FOREIGN KEY (extraction_id) REFERENCES document_extraction(id)                                                                       |
| deal_document_comment_extraction_id_not_null     | n           | NOT NULL extraction_id                                                                                                               |
| deal_document_comment_id_not_null                | n           | NOT NULL id                                                                                                                          |
| deal_document_comment_page_check                 | CHECK       | CHECK ((page >= 1))                                                                                                                  |
| deal_document_comment_page_not_null              | n           | NOT NULL page                                                                                                                        |
| deal_document_comment_pkey                       | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                     |
| deal_document_comment_quote_check                | CHECK       | CHECK (((quote ~ '\S'::text) AND (char_length(quote) <= 4000)))                                                                      |
| deal_document_comment_quote_not_null             | n           | NOT NULL quote                                                                                                                       |
| deal_document_comment_revision_check             | CHECK       | CHECK ((revision >= 1))                                                                                                              |
| deal_document_comment_revision_not_null          | n           | NOT NULL revision                                                                                                                    |
| deal_document_comment_updated_at_not_null        | n           | NOT NULL updated_at                                                                                                                  |
| deal_document_comment_utf16_end_not_null         | n           | NOT NULL utf16_end                                                                                                                   |
| deal_document_comment_utf16_start_check          | CHECK       | CHECK ((utf16_start >= 0))                                                                                                           |
| deal_document_comment_utf16_start_not_null       | n           | NOT NULL utf16_start                                                                                                                 |

## Indexes

| Name                             | Definition                                                                                                                   |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| deal_document_comment_deal_doc   | CREATE INDEX deal_document_comment_deal_doc ON next.deal_document_comment USING btree (deal_id, document_id, created_at, id) |
| deal_document_comment_extraction | CREATE INDEX deal_document_comment_extraction ON next.deal_document_comment USING btree (extraction_id)                      |
| deal_document_comment_pkey       | CREATE UNIQUE INDEX deal_document_comment_pkey ON next.deal_document_comment USING btree (id)                                |

## Triggers

| Name                        | Definition                                                                                                                                                            |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| deal_document_comment_facts | CREATE TRIGGER deal_document_comment_facts BEFORE INSERT OR DELETE OR UPDATE ON next.deal_document_comment FOR EACH ROW EXECUTE FUNCTION keep_deal_document_comment() |
| record_change               | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.deal_document_comment FOR EACH ROW EXECUTE FUNCTION record_change('id')                         |
| stamp_change                | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.deal_document_comment FOR EACH ROW EXECUTE FUNCTION stamp_change()                                        |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
