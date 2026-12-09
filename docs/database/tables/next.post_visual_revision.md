# next.post_visual_revision

## Columns

| Name                 | Type                     | Default           | Nullable | Children | Parents                               | Comment |
| -------------------- | ------------------------ | ----------------- | -------- | -------- | ------------------------------------- | ------- |
| annotations          | jsonb                    | '[]'::jsonb       | false    |          |                                       |         |
| changed_at           | timestamp with time zone |                   | false    |          |                                       |         |
| changed_by_job       | text                     |                   | true     |          | [next.job](next.job.md)               |         |
| changed_by_user_id   | uuid                     |                   | true     |          | [next.app_user](next.app_user.md)     |         |
| changed_for_user_id  | uuid                     |                   | true     |          | [next.app_user](next.app_user.md)     |         |
| document_id          | uuid                     |                   | false    |          | [next.document](next.document.md)     |         |
| id                   | uuid                     | gen_random_uuid() | false    |          |                                       |         |
| note                 | text                     |                   | true     |          |                                       |         |
| position             | smallint                 |                   | false    |          | [next.post_media](next.post_media.md) |         |
| post_id              | uuid                     |                   | false    |          | [next.post_media](next.post_media.md) |         |
| replaced_document_id | uuid                     |                   | true     |          | [next.document](next.document.md)     |         |
| requested_at         | timestamp with time zone | now()             | false    |          |                                       |         |
| requested_by_user_id | uuid                     |                   | false    |          | [next.app_user](next.app_user.md)     |         |
| resolved_at          | timestamp with time zone |                   | true     |          |                                       |         |
| status               | text                     | 'open'::text      | false    |          |                                       |         |

## Viewpoints

| Name                                              | Definition                                                                  |
| ------------------------------------------------- | --------------------------------------------------------------------------- |
| [Marketing review](viewpoint-marketing-review.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                               | Type        | Definition                                                                                                                                                                                                                                     |
| -------------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| post_visual_revision_annotations_check             | CHECK       | CHECK (((jsonb_typeof(annotations) = 'array'::text) AND (jsonb_array_length(annotations) <= 30)))                                                                                                                                              |
| post_visual_revision_annotations_not_null          | n           | NOT NULL annotations                                                                                                                                                                                                                           |
| post_visual_revision_changed_at_not_null           | n           | NOT NULL changed_at                                                                                                                                                                                                                            |
| post_visual_revision_changed_by_a_user_or_a_job    | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL))))                                                                                                           |
| post_visual_revision_changed_by_job_fkey           | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                                                                                                                              |
| post_visual_revision_changed_by_user_id_fkey       | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                                                                                                                                       |
| post_visual_revision_changed_for_user_id_fkey      | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                                                                                                                                      |
| post_visual_revision_document_id_fkey              | FOREIGN KEY | FOREIGN KEY (document_id) REFERENCES document(id)                                                                                                                                                                                              |
| post_visual_revision_document_id_not_null          | n           | NOT NULL document_id                                                                                                                                                                                                                           |
| post_visual_revision_holds_post                    | TRIGGER     | CREATE CONSTRAINT TRIGGER post_visual_revision_holds_post AFTER INSERT OR UPDATE ON next.post_visual_revision DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((new.status = 'open'::text)) EXECUTE FUNCTION post_visual_revision_holds_post() |
| post_visual_revision_id_not_null                   | n           | NOT NULL id                                                                                                                                                                                                                                    |
| post_visual_revision_note_check                    | CHECK       | CHECK ((note ~ '\S'::text))                                                                                                                                                                                                                    |
| post_visual_revision_pkey                          | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                                                                                                                               |
| post_visual_revision_position_not_null             | n           | NOT NULL "position"                                                                                                                                                                                                                            |
| post_visual_revision_post_id_not_null              | n           | NOT NULL post_id                                                                                                                                                                                                                               |
| post_visual_revision_post_id_position_fkey         | FOREIGN KEY | FOREIGN KEY (post_id, "position") REFERENCES post_media(post_id, "position")                                                                                                                                                                   |
| post_visual_revision_replaced_document_id_fkey     | FOREIGN KEY | FOREIGN KEY (replaced_document_id) REFERENCES document(id)                                                                                                                                                                                     |
| post_visual_revision_replacement_resolves          | CHECK       | CHECK (((replaced_document_id IS NULL) OR (status = 'resolved'::text)))                                                                                                                                                                        |
| post_visual_revision_requested_at_not_null         | n           | NOT NULL requested_at                                                                                                                                                                                                                          |
| post_visual_revision_requested_by_user_id_fkey     | FOREIGN KEY | FOREIGN KEY (requested_by_user_id) REFERENCES app_user(id)                                                                                                                                                                                     |
| post_visual_revision_requested_by_user_id_not_null | n           | NOT NULL requested_by_user_id                                                                                                                                                                                                                  |
| post_visual_revision_resolved_at                   | CHECK       | CHECK (((status = 'resolved'::text) = (resolved_at IS NOT NULL)))                                                                                                                                                                              |
| post_visual_revision_says_what                     | CHECK       | CHECK (((note IS NOT NULL) OR (jsonb_array_length(annotations) > 0)))                                                                                                                                                                          |
| post_visual_revision_status_check                  | CHECK       | CHECK ((status = ANY (ARRAY['open'::text, 'resolved'::text])))                                                                                                                                                                                 |
| post_visual_revision_status_not_null               | n           | NOT NULL status                                                                                                                                                                                                                                |

## Indexes

| Name                           | Definition                                                                                                                                     |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| post_visual_revision_one_open  | CREATE UNIQUE INDEX post_visual_revision_one_open ON next.post_visual_revision USING btree (post_id, "position") WHERE (status = 'open'::text) |
| post_visual_revision_pkey      | CREATE UNIQUE INDEX post_visual_revision_pkey ON next.post_visual_revision USING btree (id)                                                    |
| post_visual_revision_post_time | CREATE INDEX post_visual_revision_post_time ON next.post_visual_revision USING btree (post_id, requested_at DESC)                              |

## Triggers

| Name                            | Definition                                                                                                                                                                                                                                     |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| post_visual_revision_holds_post | CREATE CONSTRAINT TRIGGER post_visual_revision_holds_post AFTER INSERT OR UPDATE ON next.post_visual_revision DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN ((new.status = 'open'::text)) EXECUTE FUNCTION post_visual_revision_holds_post() |
| record_change                   | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.post_visual_revision FOR EACH ROW EXECUTE FUNCTION record_change('id')                                                                                                   |
| stamp_change                    | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.post_visual_revision FOR EACH ROW EXECUTE FUNCTION stamp_change()                                                                                                                  |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
