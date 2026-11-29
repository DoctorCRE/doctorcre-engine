# next.deal_town_history

## Columns

| Name                  | Type                     | Default               | Nullable | Extra Definition                | Children                                                                                                            | Parents                                                                       | Comment |
| --------------------- | ------------------------ | --------------------- | -------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------- |
| changed_at            | timestamp with time zone |                       | false    |                                 |                                                                                                                     |                                                                               |         |
| changed_by_job        | text                     |                       | true     |                                 |                                                                                                                     | [next.job](next.job.md)                                                       |         |
| changed_by_user_id    | uuid                     |                       | true     |                                 |                                                                                                                     | [next.app_user](next.app_user.md)                                             |         |
| changed_for_user_id   | uuid                     |                       | true     |                                 |                                                                                                                     | [next.app_user](next.app_user.md)                                             |         |
| city                  | text                     |                       | false    |                                 |                                                                                                                     | [next.market_city](next.market_city.md)                                       |         |
| close_phase_at        | timestamp with time zone |                       | true     |                                 |                                                                                                                     | [next.deal_phase_change](next.deal_phase_change.md)                           |         |
| closed_on             | date                     |                       | false    |                                 |                                                                                                                     |                                                                               |         |
| confirmed_at          | timestamp with time zone | statement_timestamp() | false    |                                 |                                                                                                                     |                                                                               |         |
| confirmed_by_user_id  | uuid                     |                       | false    |                                 |                                                                                                                     | [next.app_user](next.app_user.md)                                             |         |
| confirmed_county_fips | county_fips              |                       | false    |                                 |                                                                                                                     |                                                                               |         |
| confirmer_is_partner  | boolean                  |                       | true     | GENERATED ALWAYS AS true STORED |                                                                                                                     | [next.app_user](next.app_user.md)                                             |         |
| deal_id               | uuid                     |                       | false    |                                 |                                                                                                                     | [next.deal](next.deal.md) [next.deal_phase_change](next.deal_phase_change.md) |         |
| evidence_locator      | text                     |                       | false    |                                 |                                                                                                                     |                                                                               |         |
| id                    | uuid                     | gen_random_uuid()     | false    |                                 | [next.deal_town_history](next.deal_town_history.md) [next.deal_town_history_agent](next.deal_town_history_agent.md) |                                                                               |         |
| import_key            | text                     |                       | true     |                                 |                                                                                                                     |                                                                               |         |
| market_id             | uuid                     |                       | false    |                                 |                                                                                                                     | [next.market_city](next.market_city.md)                                       |         |
| property_id           | uuid                     |                       | false    |                                 |                                                                                                                     | [next.property](next.property.md)                                             |         |
| supersedes_id         | uuid                     |                       | true     |                                 |                                                                                                                     | [next.deal_town_history](next.deal_town_history.md)                           |         |

## Viewpoints

| Name                        | Definition                                                                  |
| --------------------------- | --------------------------------------------------------------------------- |
| [Deals](viewpoint-deals.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                                            | Type        | Definition                                                                                                                           |
| --------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| deal_town_history_changed_at_not_null                           | n           | NOT NULL changed_at                                                                                                                  |
| deal_town_history_changed_by_a_user_or_a_job                    | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL)))) |
| deal_town_history_changed_by_job_fkey                           | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                    |
| deal_town_history_changed_by_user_id_fkey                       | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                             |
| deal_town_history_changed_for_user_id_fkey                      | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                            |
| deal_town_history_check                                         | CHECK       | CHECK ((num_nonnulls(close_phase_at, import_key) = 1))                                                                               |
| deal_town_history_city_not_null                                 | n           | NOT NULL city                                                                                                                        |
| deal_town_history_closed_on_check                               | CHECK       | CHECK (isfinite(closed_on))                                                                                                          |
| deal_town_history_closed_on_not_null                            | n           | NOT NULL closed_on                                                                                                                   |
| deal_town_history_confirmed_at_not_null                         | n           | NOT NULL confirmed_at                                                                                                                |
| deal_town_history_confirmed_by_user_id_confirmer_is_partne_fkey | FOREIGN KEY | FOREIGN KEY (confirmed_by_user_id, confirmer_is_partner) REFERENCES app_user(id, is_account_partner)                                 |
| deal_town_history_confirmed_by_user_id_not_null                 | n           | NOT NULL confirmed_by_user_id                                                                                                        |
| deal_town_history_confirmed_county_fips_not_null                | n           | NOT NULL confirmed_county_fips                                                                                                       |
| deal_town_history_deal_id_close_phase_at_fkey                   | FOREIGN KEY | FOREIGN KEY (deal_id, close_phase_at) REFERENCES deal_phase_change(deal_id, happened_at)                                             |
| deal_town_history_deal_id_fkey                                  | FOREIGN KEY | FOREIGN KEY (deal_id) REFERENCES deal(id)                                                                                            |
| deal_town_history_deal_id_not_null                              | n           | NOT NULL deal_id                                                                                                                     |
| deal_town_history_evidence_locator_check                        | CHECK       | CHECK ((evidence_locator ~ '\S'::text))                                                                                              |
| deal_town_history_evidence_locator_not_null                     | n           | NOT NULL evidence_locator                                                                                                            |
| deal_town_history_id_not_null                                   | n           | NOT NULL id                                                                                                                          |
| deal_town_history_import_key_check                              | CHECK       | CHECK ((import_key ~ '\S'::text))                                                                                                    |
| deal_town_history_market_id_city_fkey                           | FOREIGN KEY | FOREIGN KEY (market_id, city) REFERENCES market_city(market_id, city)                                                                |
| deal_town_history_market_id_not_null                            | n           | NOT NULL market_id                                                                                                                   |
| deal_town_history_pkey                                          | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                     |
| deal_town_history_property_id_fkey                              | FOREIGN KEY | FOREIGN KEY (property_id) REFERENCES property(id)                                                                                    |
| deal_town_history_property_id_not_null                          | n           | NOT NULL property_id                                                                                                                 |
| deal_town_history_supersedes_id_fkey                            | FOREIGN KEY | FOREIGN KEY (supersedes_id) REFERENCES deal_town_history(id)                                                                         |
| deal_town_history_supersedes_id_key                             | UNIQUE      | UNIQUE (supersedes_id)                                                                                                               |

## Indexes

| Name                                | Definition                                                                                                                                                                               |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| deal_town_history_original          | CREATE UNIQUE INDEX deal_town_history_original ON next.deal_town_history USING btree (deal_id, property_id, close_phase_at, import_key) NULLS NOT DISTINCT WHERE (supersedes_id IS NULL) |
| deal_town_history_pkey              | CREATE UNIQUE INDEX deal_town_history_pkey ON next.deal_town_history USING btree (id)                                                                                                    |
| deal_town_history_supersedes_id_key | CREATE UNIQUE INDEX deal_town_history_supersedes_id_key ON next.deal_town_history USING btree (supersedes_id)                                                                            |

## Triggers

| Name          | Definition                                                                                                                                |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| record_change | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.deal_town_history FOR EACH ROW EXECUTE FUNCTION record_change('id') |
| stamp_change  | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.deal_town_history FOR EACH ROW EXECUTE FUNCTION stamp_change()                |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
