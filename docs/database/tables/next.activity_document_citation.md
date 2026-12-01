# next.activity_document_citation

## Columns

| Name                | Type                     | Default | Nullable | Extra Definition                        | Children | Parents                                                                         | Comment |
| ------------------- | ------------------------ | ------- | -------- | --------------------------------------- | -------- | ------------------------------------------------------------------------------- | ------- |
| activity_id         | uuid                     |         | false    |                                         |          | [next.activity](next.activity.md) [next.activity_about](next.activity_about.md) |         |
| activity_kind       | text                     |         | false    | GENERATED ALWAYS AS 'note'::text STORED |          | [next.activity](next.activity.md)                                               |         |
| changed_at          | timestamp with time zone |         | false    |                                         |          |                                                                                 |         |
| changed_by_job      | text                     |         | true     |                                         |          | [next.job](next.job.md)                                                         |         |
| changed_by_user_id  | uuid                     |         | true     |                                         |          | [next.app_user](next.app_user.md)                                               |         |
| changed_for_user_id | uuid                     |         | true     |                                         |          | [next.app_user](next.app_user.md)                                               |         |
| comment_id          | uuid                     |         | true     |                                         |          | [next.deal_document_comment](next.deal_document_comment.md)                     |         |
| content_hash        | text                     |         | false    |                                         |          |                                                                                 |         |
| created_at          | timestamp with time zone | now()   | false    |                                         |          |                                                                                 |         |
| deal_id             | uuid                     |         | false    |                                         |          | [next.activity_about](next.activity_about.md) [next.document](next.document.md) |         |
| document_id         | uuid                     |         | false    |                                         |          | [next.document](next.document.md)                                               |         |
| extraction_id       | uuid                     |         | false    |                                         |          | [next.document_extraction](next.document_extraction.md)                         |         |
| page                | integer                  |         | false    |                                         |          |                                                                                 |         |
| quote               | text                     |         | false    |                                         |          |                                                                                 |         |
| utf16_end           | integer                  |         | false    |                                         |          |                                                                                 |         |
| utf16_start         | integer                  |         | false    |                                         |          |                                                                                 |         |

## Viewpoints

| Name                              | Definition                                                                  |
| --------------------------------- | --------------------------------------------------------------------------- |
| [Activity](viewpoint-activity.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                                      | Type        | Definition                                                                                                                           |
| --------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| activity_document_citation_activity_id_activity_kind_fkey | FOREIGN KEY | FOREIGN KEY (activity_id, activity_kind) REFERENCES activity(id, kind)                                                               |
| activity_document_citation_activity_id_deal_id_fkey       | FOREIGN KEY | FOREIGN KEY (activity_id, deal_id) REFERENCES activity_about(activity_id, deal_id) DEFERRABLE INITIALLY DEFERRED                     |
| activity_document_citation_activity_id_not_null           | n           | NOT NULL activity_id                                                                                                                 |
| activity_document_citation_activity_kind_not_null         | n           | NOT NULL activity_kind                                                                                                               |
| activity_document_citation_changed_at_not_null            | n           | NOT NULL changed_at                                                                                                                  |
| activity_document_citation_changed_by_a_user_or_a_job     | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL)))) |
| activity_document_citation_changed_by_job_fkey            | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                    |
| activity_document_citation_changed_by_user_id_fkey        | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                             |
| activity_document_citation_changed_for_user_id_fkey       | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                            |
| activity_document_citation_check                          | CHECK       | CHECK ((utf16_end > utf16_start))                                                                                                    |
| activity_document_citation_comment_id_fkey                | FOREIGN KEY | FOREIGN KEY (comment_id) REFERENCES deal_document_comment(id) ON DELETE SET NULL                                                     |
| activity_document_citation_content_hash_check             | CHECK       | CHECK ((content_hash ~ '^[0-9a-f]{64}$'::text))                                                                                      |
| activity_document_citation_content_hash_not_null          | n           | NOT NULL content_hash                                                                                                                |
| activity_document_citation_created_at_not_null            | n           | NOT NULL created_at                                                                                                                  |
| activity_document_citation_deal_id_not_null               | n           | NOT NULL deal_id                                                                                                                     |
| activity_document_citation_document_id_deal_id_fkey       | FOREIGN KEY | FOREIGN KEY (document_id, deal_id) REFERENCES document(id, deal_id)                                                                  |
| activity_document_citation_document_id_not_null           | n           | NOT NULL document_id                                                                                                                 |
| activity_document_citation_extraction_id_fkey             | FOREIGN KEY | FOREIGN KEY (extraction_id) REFERENCES document_extraction(id)                                                                       |
| activity_document_citation_extraction_id_not_null         | n           | NOT NULL extraction_id                                                                                                               |
| activity_document_citation_page_check                     | CHECK       | CHECK ((page >= 1))                                                                                                                  |
| activity_document_citation_page_not_null                  | n           | NOT NULL page                                                                                                                        |
| activity_document_citation_pkey                           | PRIMARY KEY | PRIMARY KEY (activity_id)                                                                                                            |
| activity_document_citation_quote_check                    | CHECK       | CHECK (((quote ~ '\S'::text) AND (char_length(quote) <= 4000)))                                                                      |
| activity_document_citation_quote_not_null                 | n           | NOT NULL quote                                                                                                                       |
| activity_document_citation_utf16_end_not_null             | n           | NOT NULL utf16_end                                                                                                                   |
| activity_document_citation_utf16_start_check              | CHECK       | CHECK ((utf16_start >= 0))                                                                                                           |
| activity_document_citation_utf16_start_not_null           | n           | NOT NULL utf16_start                                                                                                                 |

## Indexes

| Name                                  | Definition                                                                                                                               |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| activity_document_citation_deal       | CREATE INDEX activity_document_citation_deal ON next.activity_document_citation USING btree (deal_id, created_at DESC, activity_id DESC) |
| activity_document_citation_extraction | CREATE INDEX activity_document_citation_extraction ON next.activity_document_citation USING btree (extraction_id)                        |
| activity_document_citation_pkey       | CREATE UNIQUE INDEX activity_document_citation_pkey ON next.activity_document_citation USING btree (activity_id)                         |

## Triggers

| Name                             | Definition                                                                                                                                                       |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| activity_document_citation_facts | CREATE TRIGGER activity_document_citation_facts BEFORE INSERT ON next.activity_document_citation FOR EACH ROW EXECUTE FUNCTION keep_activity_document_citation() |
| record_change                    | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.activity_document_citation FOR EACH ROW EXECUTE FUNCTION record_change('activity_id')      |
| stamp_change                     | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.activity_document_citation FOR EACH ROW EXECUTE FUNCTION stamp_change()                              |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
