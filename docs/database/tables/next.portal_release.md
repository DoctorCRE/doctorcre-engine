# next.portal_release

## Columns

| Name                    | Type                     | Default               | Nullable | Children                                                                | Parents                                                                   | Comment |
| ----------------------- | ------------------------ | --------------------- | -------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------- |
| base_rent_psf_year      | numeric                  |                       | true     |                                                                         |                                                                           |         |
| build_out_contribution  | text                     |                       | true     |                                                                         |                                                                           |         |
| cost_as_of_on           | date                     |                       | true     |                                                                         |                                                                           |         |
| deal_id                 | uuid                     |                       | false    | [next.portal_presentation_release](next.portal_presentation_release.md) | [next.deal](next.deal.md)                                                 |         |
| estimated_opex_psf_year | numeric                  |                       | true     |                                                                         |                                                                           |         |
| id                      | uuid                     | gen_random_uuid()     | false    | [next.portal_presentation_release](next.portal_presentation_release.md) |                                                                           |         |
| kind                    | text                     |                       | false    | [next.portal_presentation_release](next.portal_presentation_release.md) |                                                                           |         |
| parking_summary         | text                     |                       | true     |                                                                         |                                                                           |         |
| photo_object_key        | text                     |                       | true     |                                                                         |                                                                           |         |
| released_at             | timestamp with time zone | statement_timestamp() | false    |                                                                         |                                                                           |         |
| released_by             | uuid                     |                       | false    |                                                                         | [next.app_user](next.app_user.md)                                         |         |
| rentable_sq_ft          | integer                  |                       | true     |                                                                         |                                                                           |         |
| space_notes             | text                     |                       | true     |                                                                         |                                                                           |         |
| subject_id              | uuid                     |                       | true     |                                                                         |                                                                           |         |
| suite_label             | text                     |                       | true     |                                                                         |                                                                           |         |
| website_revision        | integer                  |                       | true     |                                                                         | [next.deal_client_website_revision](next.deal_client_website_revision.md) |         |
| website_slug            | text                     |                       | true     |                                                                         | [next.deal_client_website_revision](next.deal_client_website_revision.md) |         |
| withdrawn_at            | timestamp with time zone |                       | true     |                                                                         |                                                                           |         |

## Viewpoints

| Name                                        | Definition                                      |
| ------------------------------------------- | ----------------------------------------------- |
| [Client portal](viewpoint-client-portal.md) | Enrollment, shared records and client activity. |

## Constraints

| Name                                              | Type        | Definition                                                                                                                                                                                                                                                     |
| ------------------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| portal_release_base_rent_psf_year_check           | CHECK       | CHECK ((base_rent_psf_year >= (0)::numeric))                                                                                                                                                                                                                   |
| portal_release_check                              | CHECK       | CHECK (<br />CASE<br />    WHEN (kind = 'website_revision'::text) THEN ((subject_id IS NULL) AND (num_nonnulls(website_slug, website_revision) = 2))<br />    ELSE ((subject_id IS NOT NULL) AND (num_nonnulls(website_slug, website_revision) = 0))<br />END) |
| portal_release_check1                             | CHECK       | CHECK (((kind = 'property'::text) OR (num_nonnulls(base_rent_psf_year, estimated_opex_psf_year, rentable_sq_ft, cost_as_of_on, build_out_contribution, parking_summary, space_notes, suite_label, photo_object_key) = 0)))                                     |
| portal_release_deal_id_fkey                       | FOREIGN KEY | FOREIGN KEY (deal_id) REFERENCES deal(id)                                                                                                                                                                                                                      |
| portal_release_deal_id_not_null                   | n           | NOT NULL deal_id                                                                                                                                                                                                                                               |
| portal_release_estimated_opex_psf_year_check      | CHECK       | CHECK ((estimated_opex_psf_year >= (0)::numeric))                                                                                                                                                                                                              |
| portal_release_id_not_null                        | n           | NOT NULL id                                                                                                                                                                                                                                                    |
| portal_release_kind_check                         | CHECK       | CHECK ((kind = ANY (ARRAY['deal_summary'::text, 'critical_date'::text, 'next_step'::text, 'document_version'::text, 'tour_revision'::text, 'client_copy'::text, 'website_revision'::text, 'property'::text])))                                                 |
| portal_release_kind_not_null                      | n           | NOT NULL kind                                                                                                                                                                                                                                                  |
| portal_release_photo_object_key_check             | CHECK       | CHECK ((photo_object_key ~ '\S'::text))                                                                                                                                                                                                                        |
| portal_release_pkey                               | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                                                                                                                                               |
| portal_release_released_at_not_null               | n           | NOT NULL released_at                                                                                                                                                                                                                                           |
| portal_release_released_by_fkey                   | FOREIGN KEY | FOREIGN KEY (released_by) REFERENCES app_user(id)                                                                                                                                                                                                              |
| portal_release_released_by_not_null               | n           | NOT NULL released_by                                                                                                                                                                                                                                           |
| portal_release_rentable_sq_ft_check               | CHECK       | CHECK ((rentable_sq_ft > 0))                                                                                                                                                                                                                                   |
| portal_release_website_slug_website_revision_fkey | FOREIGN KEY | FOREIGN KEY (website_slug, website_revision) REFERENCES deal_client_website_revision(slug, revision)                                                                                                                                                           |

## Indexes

| Name                        | Definition                                                                                                                                                                 |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| portal_release_deal_kind    | CREATE UNIQUE INDEX portal_release_deal_kind ON next.portal_release USING btree (id, deal_id, kind)                                                                        |
| portal_release_live_subject | CREATE UNIQUE INDEX portal_release_live_subject ON next.portal_release USING btree (deal_id, kind, subject_id) WHERE ((withdrawn_at IS NULL) AND (subject_id IS NOT NULL)) |
| portal_release_live_website | CREATE UNIQUE INDEX portal_release_live_website ON next.portal_release USING btree (deal_id) WHERE ((withdrawn_at IS NULL) AND (kind = 'website_revision'::text))          |
| portal_release_pkey         | CREATE UNIQUE INDEX portal_release_pkey ON next.portal_release USING btree (id)                                                                                            |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
