# next.doc_preference_signal

## Columns

| Name             | Type                     | Default             | Nullable | Children | Parents                           | Comment |
| ---------------- | ------------------------ | ------------------- | -------- | -------- | --------------------------------- | ------- |
| job_kind         | text                     |                     | true     |          |                                   |         |
| observed_at      | timestamp with time zone | clock_timestamp()   | false    |          |                                   |         |
| signal           | text                     |                     | false    |          |                                   |         |
| source_action_id | text                     |                     | false    |          |                                   |         |
| user_id          | uuid                     | knowledge_partner() | false    |          | [next.app_user](next.app_user.md) |         |

## Viewpoints

| Name                    | Definition                                                                  |
| ----------------------- | --------------------------------------------------------------------------- |
| [Doc](viewpoint-doc.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                            | Type        | Definition                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| doc_preference_signal_job_kind_check            | CHECK       | CHECK ((job_kind = ANY (ARRAY['date_ahead'::text, 'development_match'::text, 'deal_no_next_step'::text, 'deal_quiet'::text, 'email_unanswered'::text, 'signed_document_filed'::text, 'call_finished'::text, 'portal_upload'::text, 'website_inquiry'::text, 'collector_failed'::text, 'weekly_practice_list'::text, 'weekly_call'::text, 'weekly_update'::text, 'deal_note_added'::text]))) |
| doc_preference_signal_observed_at_check         | CHECK       | CHECK (isfinite(observed_at))                                                                                                                                                                                                                                                                                                                                                               |
| doc_preference_signal_observed_at_not_null      | n           | NOT NULL observed_at                                                                                                                                                                                                                                                                                                                                                                        |
| doc_preference_signal_pkey                      | PRIMARY KEY | PRIMARY KEY (user_id, source_action_id, signal)                                                                                                                                                                                                                                                                                                                                             |
| doc_preference_signal_signal_not_null           | n           | NOT NULL signal                                                                                                                                                                                                                                                                                                                                                                             |
| doc_preference_signal_source                    | CHECK       | CHECK (<br />CASE<br />    WHEN (signal = ANY (ARRAY['rejected_work'::text, 'edited_before_approve'::text])) THEN ((job_kind IS NOT NULL) AND (source_action_id ~ (('^'::text                                                                                                                                                                                                               |     | signal) |     | '/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'::text)))<br />    ELSE ((job_kind IS NULL) AND<br />    CASE<br />        WHEN (signal = ANY (ARRAY['shorter_drafts_for'::text, 'shorter_drafts_against'::text])) THEN (source_action_id ~ '^(reply | doc_email | daily)/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})?$'::text)<br />        WHEN (signal = 'rewrite_kept'::text) THEN (source_action_id ~ '^(reply | doc_email | daily)/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'::text)<br />        WHEN (signal = ANY (ARRAY['drop_reply'::text, 'drop_reply_too_short'::text])) THEN (source_action_id ~ '^drop_reply/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*$'::text)<br />        WHEN (signal = 'drop_step'::text) THEN (source_action_id ~ '^drop_step/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[1-9][0-9]*$'::text)<br />        WHEN (signal = ANY (ARRAY['drop_proposal'::text, 'daily_skip'::text])) THEN (source_action_id ~ (('^'::text |     | signal) |     | '/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'::text))<br />        WHEN (signal = ANY (ARRAY['drop_mark'::text, 'undo_mail_link'::text])) THEN (source_action_id ~ (('^'::text |     | signal) |     | '/[1-9][0-9]*$'::text))<br />        ELSE false<br />    END)<br />END) |
| doc_preference_signal_source_action_id_not_null | n           | NOT NULL source_action_id                                                                                                                                                                                                                                                                                                                                                                   |
| doc_preference_signal_user_id_fkey              | FOREIGN KEY | FOREIGN KEY (user_id) REFERENCES app_user(id)                                                                                                                                                                                                                                                                                                                                               |
| doc_preference_signal_user_id_not_null          | n           | NOT NULL user_id                                                                                                                                                                                                                                                                                                                                                                            |

## Indexes

| Name                         | Definition                                                                                                                   |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| doc_preference_signal_pkey   | CREATE UNIQUE INDEX doc_preference_signal_pkey ON next.doc_preference_signal USING btree (user_id, source_action_id, signal) |
| doc_preference_signal_recent | CREATE INDEX doc_preference_signal_recent ON next.doc_preference_signal USING btree (user_id, signal, observed_at DESC)      |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
