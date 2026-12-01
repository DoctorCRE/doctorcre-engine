# next.corporate_vendor

## Columns

| Name                 | Type                     | Default           | Nullable | Extra Definition                                                                                                                          | Children                                                            | Parents                                                           | Comment |
| -------------------- | ------------------------ | ----------------- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------- | ------- |
| changed_at           | timestamp with time zone |                   | false    |                                                                                                                                           |                                                                     |                                                                   |         |
| changed_by_job       | text                     |                   | true     |                                                                                                                                           |                                                                     | [next.job](next.job.md)                                           |         |
| changed_by_user_id   | uuid                     |                   | true     |                                                                                                                                           |                                                                     | [next.app_user](next.app_user.md)                                 |         |
| changed_for_user_id  | uuid                     |                   | true     |                                                                                                                                           |                                                                     | [next.app_user](next.app_user.md)                                 |         |
| company_contacts     | text                     |                   | true     |                                                                                                                                           |                                                                     |                                                                   |         |
| created_at           | timestamp with time zone | now()             | false    |                                                                                                                                           |                                                                     |                                                                   |         |
| documents            | text                     |                   | true     |                                                                                                                                           |                                                                     |                                                                   |         |
| geography            | text[]                   | '{}'::text[]      | false    |                                                                                                                                           |                                                                     |                                                                   |         |
| id                   | uuid                     | gen_random_uuid() | false    |                                                                                                                                           | [next.corporate_vendor_category](next.corporate_vendor_category.md) |                                                                   |         |
| mvp                  | boolean                  | false             | false    |                                                                                                                                           |                                                                     |                                                                   |         |
| name                 | text                     |                   | false    |                                                                                                                                           |                                                                     |                                                                   |         |
| profile              | text                     |                   | true     |                                                                                                                                           |                                                                     |                                                                   |         |
| promoted_party_id    | uuid                     |                   | true     |                                                                                                                                           |                                                                     | [next.party](next.party.md) [next.party_role](next.party_role.md) |         |
| promoted_role        | text                     |                   | true     | GENERATED ALWAYS AS <br />CASE<br />    WHEN (promoted_party_id IS NOT NULL) THEN 'vendor'::text<br />    ELSE NULL::text<br />END STORED |                                                                     | [next.party_role](next.party_role.md)                             |         |
| raw_industries       | text[]                   | '{}'::text[]      | false    |                                                                                                                                           |                                                                     |                                                                   |         |
| relationship_manager | text                     |                   | true     |                                                                                                                                           |                                                                     |                                                                   |         |
| slug                 | text                     |                   | false    |                                                                                                                                           |                                                                     |                                                                   |         |
| source               | text                     |                   | true     |                                                                                                                                           |                                                                     |                                                                   |         |
| tier                 | text                     |                   | true     |                                                                                                                                           |                                                                     |                                                                   |         |
| verticals            | text[]                   | '{}'::text[]      | false    |                                                                                                                                           |                                                                     |                                                                   |         |
| website              | text                     |                   | true     |                                                                                                                                           |                                                                     |                                                                   |         |

## Viewpoints

| Name                                                        | Definition                                                                  |
| ----------------------------------------------------------- | --------------------------------------------------------------------------- |
| [Vendors and territories](viewpoint-vendors-territories.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                                  | Type        | Definition                                                                                                                           |
| ----------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| corporate_vendor_changed_at_not_null                  | n           | NOT NULL changed_at                                                                                                                  |
| corporate_vendor_changed_by_a_user_or_a_job           | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL)))) |
| corporate_vendor_changed_by_job_fkey                  | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                    |
| corporate_vendor_changed_by_user_id_fkey              | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                             |
| corporate_vendor_changed_for_user_id_fkey             | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                            |
| corporate_vendor_company_contacts_check               | CHECK       | CHECK ((company_contacts ~ '\S'::text))                                                                                              |
| corporate_vendor_created_at_not_null                  | n           | NOT NULL created_at                                                                                                                  |
| corporate_vendor_documents_check                      | CHECK       | CHECK ((documents ~ '\S'::text))                                                                                                     |
| corporate_vendor_geography_check                      | CHECK       | CHECK (trimmed_texts(geography))                                                                                                     |
| corporate_vendor_geography_not_null                   | n           | NOT NULL geography                                                                                                                   |
| corporate_vendor_id_not_null                          | n           | NOT NULL id                                                                                                                          |
| corporate_vendor_mvp_not_null                         | n           | NOT NULL mvp                                                                                                                         |
| corporate_vendor_name_check                           | CHECK       | CHECK (((name = btrim(name)) AND (name ~ '\S'::text)))                                                                               |
| corporate_vendor_name_not_null                        | n           | NOT NULL name                                                                                                                        |
| corporate_vendor_pkey                                 | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                     |
| corporate_vendor_profile_check                        | CHECK       | CHECK ((profile ~ '\S'::text))                                                                                                       |
| corporate_vendor_promoted_party_id_fkey               | FOREIGN KEY | FOREIGN KEY (promoted_party_id) REFERENCES party(id)                                                                                 |
| corporate_vendor_promoted_party_id_promoted_role_fkey | FOREIGN KEY | FOREIGN KEY (promoted_party_id, promoted_role) REFERENCES party_role(party_id, role) DEFERRABLE INITIALLY DEFERRED                   |
| corporate_vendor_raw_industries_check                 | CHECK       | CHECK (trimmed_texts(raw_industries))                                                                                                |
| corporate_vendor_raw_industries_not_null              | n           | NOT NULL raw_industries                                                                                                              |
| corporate_vendor_relationship_manager_check           | CHECK       | CHECK ((relationship_manager ~ '\S'::text))                                                                                          |
| corporate_vendor_slug_check                           | CHECK       | CHECK (((slug = btrim(slug)) AND (slug ~ '\S'::text)))                                                                               |
| corporate_vendor_slug_key                             | UNIQUE      | UNIQUE (slug)                                                                                                                        |
| corporate_vendor_slug_not_null                        | n           | NOT NULL slug                                                                                                                        |
| corporate_vendor_source_check                         | CHECK       | CHECK (((source = btrim(source)) AND (source ~ '\S'::text)))                                                                         |
| corporate_vendor_tier_check                           | CHECK       | CHECK (((tier = btrim(tier)) AND (tier ~ '\S'::text)))                                                                               |
| corporate_vendor_verticals_check                      | CHECK       | CHECK (trimmed_texts(verticals))                                                                                                     |
| corporate_vendor_verticals_not_null                   | n           | NOT NULL verticals                                                                                                                   |
| corporate_vendor_website_check                        | CHECK       | CHECK ((website ~ '\S'::text))                                                                                                       |

## Indexes

| Name                               | Definition                                                                                               |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------- |
| corporate_vendor_pkey              | CREATE UNIQUE INDEX corporate_vendor_pkey ON next.corporate_vendor USING btree (id)                      |
| corporate_vendor_promoted_party_id | CREATE INDEX corporate_vendor_promoted_party_id ON next.corporate_vendor USING btree (promoted_party_id) |
| corporate_vendor_slug_key          | CREATE UNIQUE INDEX corporate_vendor_slug_key ON next.corporate_vendor USING btree (slug)                |

## Triggers

| Name                       | Definition                                                                                                                                                                |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| corporate_vendor_promotion | CREATE TRIGGER corporate_vendor_promotion AFTER INSERT OR UPDATE OF promoted_party_id ON next.corporate_vendor FOR EACH ROW EXECUTE FUNCTION corporate_vendor_promotion() |
| record_change              | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.corporate_vendor FOR EACH ROW EXECUTE FUNCTION record_change('id')                                  |
| stamp_change               | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.corporate_vendor FOR EACH ROW EXECUTE FUNCTION stamp_change()                                                 |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
