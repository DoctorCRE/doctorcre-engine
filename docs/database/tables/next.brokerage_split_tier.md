# next.brokerage_split_tier

## Columns

| Name                | Type                     | Default           | Nullable | Children | Parents                           | Comment |
| ------------------- | ------------------------ | ----------------- | -------- | -------- | --------------------------------- | ------- |
| agent_share         | numeric(6,5)             |                   | false    |          |                                   |         |
| brokerage_party_id  | uuid                     |                   | false    |          | [next.party](next.party.md)       |         |
| changed_at          | timestamp with time zone |                   | false    |          |                                   |         |
| changed_by_job      | text                     |                   | true     |          | [next.job](next.job.md)           |         |
| changed_by_user_id  | uuid                     |                   | true     |          | [next.app_user](next.app_user.md) |         |
| changed_for_user_id | uuid                     |                   | true     |          | [next.app_user](next.app_user.md) |         |
| created_at          | timestamp with time zone | now()             | false    |          |                                   |         |
| from_volume         | numeric(14,2)            |                   | true     |          |                                   |         |
| id                  | uuid                     | gen_random_uuid() | false    |          |                                   |         |
| user_id             | uuid                     |                   | false    |          | [next.app_user](next.app_user.md) |         |

## Viewpoints

| Name                                    | Definition                                                                  |
| --------------------------------------- | --------------------------------------------------------------------------- |
| [Commissions](viewpoint-commissions.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                             | Type        | Definition                                                                                                                                                                                        |
| ------------------------------------------------ | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| brokerage_split_holds                            | TRIGGER     | CREATE CONSTRAINT TRIGGER brokerage_split_holds AFTER INSERT OR DELETE OR UPDATE ON next.brokerage_split_tier DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION brokerage_split_holds() |
| brokerage_split_tier_agent_share_check           | CHECK       | CHECK (((agent_share > (0)::numeric) AND (agent_share <= (1)::numeric)))                                                                                                                          |
| brokerage_split_tier_agent_share_not_null        | n           | NOT NULL agent_share                                                                                                                                                                              |
| brokerage_split_tier_brokerage_party_id_fkey     | FOREIGN KEY | FOREIGN KEY (brokerage_party_id) REFERENCES party(id)                                                                                                                                             |
| brokerage_split_tier_brokerage_party_id_not_null | n           | NOT NULL brokerage_party_id                                                                                                                                                                       |
| brokerage_split_tier_changed_at_not_null         | n           | NOT NULL changed_at                                                                                                                                                                               |
| brokerage_split_tier_changed_by_a_user_or_a_job  | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL))))                                                              |
| brokerage_split_tier_changed_by_job_fkey         | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                                                                                 |
| brokerage_split_tier_changed_by_user_id_fkey     | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                                                                                          |
| brokerage_split_tier_changed_for_user_id_fkey    | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                                                                                         |
| brokerage_split_tier_created_at_not_null         | n           | NOT NULL created_at                                                                                                                                                                               |
| brokerage_split_tier_from_volume_check           | CHECK       | CHECK ((from_volume >= (0)::numeric))                                                                                                                                                             |
| brokerage_split_tier_id_not_null                 | n           | NOT NULL id                                                                                                                                                                                       |
| brokerage_split_tier_pkey                        | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                                                                                  |
| brokerage_split_tier_user_id_fkey                | FOREIGN KEY | FOREIGN KEY (user_id) REFERENCES app_user(id)                                                                                                                                                     |
| brokerage_split_tier_user_id_from_volume_key     | UNIQUE      | UNIQUE (user_id, from_volume)                                                                                                                                                                     |
| brokerage_split_tier_user_id_not_null            | n           | NOT NULL user_id                                                                                                                                                                                  |

## Indexes

| Name                                         | Definition                                                                                                                        |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| brokerage_split_tier_one_unset               | CREATE UNIQUE INDEX brokerage_split_tier_one_unset ON next.brokerage_split_tier USING btree (user_id) WHERE (from_volume IS NULL) |
| brokerage_split_tier_pkey                    | CREATE UNIQUE INDEX brokerage_split_tier_pkey ON next.brokerage_split_tier USING btree (id)                                       |
| brokerage_split_tier_user_id_from_volume_key | CREATE UNIQUE INDEX brokerage_split_tier_user_id_from_volume_key ON next.brokerage_split_tier USING btree (user_id, from_volume)  |

## Triggers

| Name                  | Definition                                                                                                                                                                                        |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| brokerage_split_holds | CREATE CONSTRAINT TRIGGER brokerage_split_holds AFTER INSERT OR DELETE OR UPDATE ON next.brokerage_split_tier DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION brokerage_split_holds() |
| record_change         | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.brokerage_split_tier FOR EACH ROW EXECUTE FUNCTION record_change('id')                                                      |
| stamp_change          | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.brokerage_split_tier FOR EACH ROW EXECUTE FUNCTION stamp_change()                                                                     |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
