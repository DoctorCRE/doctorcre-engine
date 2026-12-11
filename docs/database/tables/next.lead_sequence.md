# next.lead_sequence

## Columns

| Name                | Type                     | Default           | Nullable | Children                                                                                                                | Parents                           | Comment |
| ------------------- | ------------------------ | ----------------- | -------- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ------- |
| active              | boolean                  | true              | false    |                                                                                                                         |                                   |         |
| changed_at          | timestamp with time zone |                   | false    |                                                                                                                         |                                   |         |
| changed_by_job      | text                     |                   | true     |                                                                                                                         | [next.job](next.job.md)           |         |
| changed_by_user_id  | uuid                     |                   | true     |                                                                                                                         | [next.app_user](next.app_user.md) |         |
| changed_for_user_id | uuid                     |                   | true     |                                                                                                                         | [next.app_user](next.app_user.md) |         |
| description         | text                     | ''::text          | false    |                                                                                                                         |                                   |         |
| id                  | uuid                     | gen_random_uuid() | false    | [next.lead_sequence_enrollment](next.lead_sequence_enrollment.md) [next.lead_sequence_step](next.lead_sequence_step.md) |                                   |         |
| name                | text                     |                   | false    |                                                                                                                         |                                   |         |
| play_category       | text                     |                   | false    |                                                                                                                         |                                   |         |
| slug                | text                     |                   | false    |                                                                                                                         |                                   |         |
| updated_at          | timestamp with time zone | now()             | false    |                                                                                                                         |                                   |         |
| vertical            | text                     |                   | true     |                                                                                                                         |                                   |         |

## Viewpoints

| Name                        | Definition                                                                  |
| --------------------------- | --------------------------------------------------------------------------- |
| [Leads](viewpoint-leads.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                     | Type        | Definition                                                                                                                                                                                                         |
| ---------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| lead_sequence_active_not_null            | n           | NOT NULL active                                                                                                                                                                                                    |
| lead_sequence_changed_at_not_null        | n           | NOT NULL changed_at                                                                                                                                                                                                |
| lead_sequence_changed_by_a_user_or_a_job | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL))))                                                                               |
| lead_sequence_changed_by_job_fkey        | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                                                                                                  |
| lead_sequence_changed_by_user_id_fkey    | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                                                                                                           |
| lead_sequence_changed_for_user_id_fkey   | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                                                                                                          |
| lead_sequence_description_not_null       | n           | NOT NULL description                                                                                                                                                                                               |
| lead_sequence_id_not_null                | n           | NOT NULL id                                                                                                                                                                                                        |
| lead_sequence_name_check                 | CHECK       | CHECK ((name ~ '\S'::text))                                                                                                                                                                                        |
| lead_sequence_name_not_null              | n           | NOT NULL name                                                                                                                                                                                                      |
| lead_sequence_pkey                       | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                                                                                                   |
| lead_sequence_play_category_check        | CHECK       | CHECK ((play_category = ANY (ARRAY['lease_renewal'::text, 'associate'::text, 'startup'::text, 'expansion'::text, 'relocating'::text, 'transition'::text, 'unclassified'::text])))                                  |
| lead_sequence_play_category_not_null     | n           | NOT NULL play_category                                                                                                                                                                                             |
| lead_sequence_slug_check                 | CHECK       | CHECK ((slug ~ '\S'::text))                                                                                                                                                                                        |
| lead_sequence_slug_key                   | UNIQUE      | UNIQUE (slug)                                                                                                                                                                                                      |
| lead_sequence_slug_not_null              | n           | NOT NULL slug                                                                                                                                                                                                      |
| lead_sequence_updated_at_not_null        | n           | NOT NULL updated_at                                                                                                                                                                                                |
| lead_sequence_vertical_check             | CHECK       | CHECK ((vertical = ANY (ARRAY['dental'::text, 'medical'::text, 'aprn'::text, 'optometry'::text, 'chiropractic'::text, 'therapy'::text, 'behavioral'::text, 'podiatry'::text, 'veterinary'::text, 'other'::text]))) |

## Indexes

| Name                   | Definition                                                                          |
| ---------------------- | ----------------------------------------------------------------------------------- |
| lead_sequence_pkey     | CREATE UNIQUE INDEX lead_sequence_pkey ON next.lead_sequence USING btree (id)       |
| lead_sequence_slug_key | CREATE UNIQUE INDEX lead_sequence_slug_key ON next.lead_sequence USING btree (slug) |

## Triggers

| Name          | Definition                                                                                                                            |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| record_change | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.lead_sequence FOR EACH ROW EXECUTE FUNCTION record_change('id') |
| stamp_change  | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.lead_sequence FOR EACH ROW EXECUTE FUNCTION stamp_change()                |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
