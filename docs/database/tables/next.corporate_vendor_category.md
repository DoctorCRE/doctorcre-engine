# next.corporate_vendor_category

## Columns

| Name                | Type                     | Default | Nullable | Extra Definition                          | Children | Parents                                           | Comment |
| ------------------- | ------------------------ | ------- | -------- | ----------------------------------------- | -------- | ------------------------------------------------- | ------- |
| category            | text                     |         | false    |                                           |          | [next.role](next.role.md)                         |         |
| category_of         | text                     |         | false    | GENERATED ALWAYS AS 'vendor'::text STORED |          | [next.role](next.role.md)                         |         |
| changed_at          | timestamp with time zone |         | false    |                                           |          |                                                   |         |
| changed_by_job      | text                     |         | true     |                                           |          | [next.job](next.job.md)                           |         |
| changed_by_user_id  | uuid                     |         | true     |                                           |          | [next.app_user](next.app_user.md)                 |         |
| changed_for_user_id | uuid                     |         | true     |                                           |          | [next.app_user](next.app_user.md)                 |         |
| corporate_vendor_id | uuid                     |         | false    |                                           |          | [next.corporate_vendor](next.corporate_vendor.md) |         |

## Viewpoints

| Name                                                        | Definition                                                                  |
| ----------------------------------------------------------- | --------------------------------------------------------------------------- |
| [Vendors and territories](viewpoint-vendors-territories.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                                   | Type        | Definition                                                                                                                           |
| ------------------------------------------------------ | ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| corporate_vendor_category_category_category_of_fkey    | FOREIGN KEY | FOREIGN KEY (category, category_of) REFERENCES role(slug, category_of)                                                               |
| corporate_vendor_category_category_not_null            | n           | NOT NULL category                                                                                                                    |
| corporate_vendor_category_category_of_not_null         | n           | NOT NULL category_of                                                                                                                 |
| corporate_vendor_category_changed_at_not_null          | n           | NOT NULL changed_at                                                                                                                  |
| corporate_vendor_category_changed_by_a_user_or_a_job   | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL)))) |
| corporate_vendor_category_changed_by_job_fkey          | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                    |
| corporate_vendor_category_changed_by_user_id_fkey      | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                             |
| corporate_vendor_category_changed_for_user_id_fkey     | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                            |
| corporate_vendor_category_corporate_vendor_id_fkey     | FOREIGN KEY | FOREIGN KEY (corporate_vendor_id) REFERENCES corporate_vendor(id)                                                                    |
| corporate_vendor_category_corporate_vendor_id_not_null | n           | NOT NULL corporate_vendor_id                                                                                                         |
| corporate_vendor_category_pkey                         | PRIMARY KEY | PRIMARY KEY (corporate_vendor_id, category)                                                                                          |

## Indexes

| Name                           | Definition                                                                                                                       |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| corporate_vendor_category_pkey | CREATE UNIQUE INDEX corporate_vendor_category_pkey ON next.corporate_vendor_category USING btree (corporate_vendor_id, category) |

## Triggers

| Name          | Definition                                                                                                                                                                     |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| record_change | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.corporate_vendor_category FOR EACH ROW EXECUTE FUNCTION record_change('corporate_vendor_id', 'category') |
| stamp_change  | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.corporate_vendor_category FOR EACH ROW EXECUTE FUNCTION stamp_change()                                             |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
