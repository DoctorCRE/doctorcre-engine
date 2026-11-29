# next.property_market_city

## Columns

| Name                  | Type                     | Default           | Nullable | Children                            | Parents                                 | Comment |
| --------------------- | ------------------------ | ----------------- | -------- | ----------------------------------- | --------------------------------------- | ------- |
| changed_at            | timestamp with time zone |                   | false    |                                     |                                         |         |
| changed_by_job        | text                     |                   | true     |                                     | [next.job](next.job.md)                 |         |
| changed_by_user_id    | uuid                     |                   | true     |                                     | [next.app_user](next.app_user.md)       |         |
| changed_for_user_id   | uuid                     |                   | true     |                                     | [next.app_user](next.app_user.md)       |         |
| city                  | text                     |                   | false    |                                     | [next.market_city](next.market_city.md) |         |
| confirmed_address     | text                     |                   | false    |                                     |                                         |         |
| confirmed_county_fips | county_fips              |                   | false    |                                     |                                         |         |
| home_review_id        | uuid                     | gen_random_uuid() | false    | [next.home_mark](next.home_mark.md) |                                         |         |
| last_checked_on       | date                     |                   | false    |                                     |                                         |         |
| market_id             | uuid                     |                   | false    |                                     | [next.market_city](next.market_city.md) |         |
| observed_on           | date                     |                   | false    |                                     |                                         |         |
| property_id           | uuid                     |                   | false    |                                     | [next.property](next.property.md)       |         |
| source_locator        | text                     |                   | false    |                                     |                                         |         |

## Viewpoints

| Name                                                        | Definition                                                                  |
| ----------------------------------------------------------- | --------------------------------------------------------------------------- |
| [Vendors and territories](viewpoint-vendors-territories.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                                | Type        | Definition                                                                                                                           |
| --------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| property_market_city_changed_at_not_null            | n           | NOT NULL changed_at                                                                                                                  |
| property_market_city_changed_by_a_user_or_a_job     | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL)))) |
| property_market_city_changed_by_job_fkey            | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                    |
| property_market_city_changed_by_user_id_fkey        | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                             |
| property_market_city_changed_for_user_id_fkey       | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                            |
| property_market_city_check                          | CHECK       | CHECK ((observed_on <= last_checked_on))                                                                                             |
| property_market_city_city_not_null                  | n           | NOT NULL city                                                                                                                        |
| property_market_city_confirmed_address_check        | CHECK       | CHECK ((confirmed_address ~ '\S'::text))                                                                                             |
| property_market_city_confirmed_address_not_null     | n           | NOT NULL confirmed_address                                                                                                           |
| property_market_city_confirmed_county_fips_not_null | n           | NOT NULL confirmed_county_fips                                                                                                       |
| property_market_city_home_review_id_key             | UNIQUE      | UNIQUE (home_review_id)                                                                                                              |
| property_market_city_home_review_id_not_null        | n           | NOT NULL home_review_id                                                                                                              |
| property_market_city_last_checked_on_check          | CHECK       | CHECK (isfinite(last_checked_on))                                                                                                    |
| property_market_city_last_checked_on_not_null       | n           | NOT NULL last_checked_on                                                                                                             |
| property_market_city_market_id_city_fkey            | FOREIGN KEY | FOREIGN KEY (market_id, city) REFERENCES market_city(market_id, city)                                                                |
| property_market_city_market_id_not_null             | n           | NOT NULL market_id                                                                                                                   |
| property_market_city_observed_on_check              | CHECK       | CHECK (isfinite(observed_on))                                                                                                        |
| property_market_city_observed_on_not_null           | n           | NOT NULL observed_on                                                                                                                 |
| property_market_city_pkey                           | PRIMARY KEY | PRIMARY KEY (property_id, market_id)                                                                                                 |
| property_market_city_property_id_fkey               | FOREIGN KEY | FOREIGN KEY (property_id) REFERENCES property(id)                                                                                    |
| property_market_city_property_id_not_null           | n           | NOT NULL property_id                                                                                                                 |
| property_market_city_source_locator_check           | CHECK       | CHECK ((source_locator ~ '\S'::text))                                                                                                |
| property_market_city_source_locator_not_null        | n           | NOT NULL source_locator                                                                                                              |

## Indexes

| Name                                    | Definition                                                                                                            |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| property_market_city_home_review_id_key | CREATE UNIQUE INDEX property_market_city_home_review_id_key ON next.property_market_city USING btree (home_review_id) |
| property_market_city_pkey               | CREATE UNIQUE INDEX property_market_city_pkey ON next.property_market_city USING btree (property_id, market_id)       |

## Triggers

| Name                | Definition                                                                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| guard_property_town | CREATE TRIGGER guard_property_town BEFORE INSERT OR UPDATE ON next.property_market_city FOR EACH ROW EXECUTE FUNCTION guard_property_town()                        |
| record_change       | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.property_market_city FOR EACH ROW EXECUTE FUNCTION record_change('property_id', 'market_id') |
| stamp_change        | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.property_market_city FOR EACH ROW EXECUTE FUNCTION stamp_change()                                      |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
