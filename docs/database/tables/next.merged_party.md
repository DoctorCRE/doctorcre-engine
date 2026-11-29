# next.merged_party

## Columns

| Name                | Type                     | Default | Nullable | Children                      | Parents                           | Comment |
| ------------------- | ------------------------ | ------- | -------- | ----------------------------- | --------------------------------- | ------- |
| changed_at          | timestamp with time zone |         | false    |                               |                                   |         |
| changed_by_job      | text                     |         | true     |                               | [next.job](next.job.md)           |         |
| changed_by_user_id  | uuid                     |         | true     |                               | [next.app_user](next.app_user.md) |         |
| changed_for_user_id | uuid                     |         | true     |                               | [next.app_user](next.app_user.md) |         |
| created_at          | timestamp with time zone | now()   | false    |                               |                                   |         |
| id                  | uuid                     |         | false    | [next.change](next.change.md) |                                   |         |
| survivor_id         | uuid                     |         | false    |                               | [next.party](next.party.md)       |         |

## Viewpoints

| Name                          | Definition                                                                  |
| ----------------------------- | --------------------------------------------------------------------------- |
| [People](viewpoint-people.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                    | Type        | Definition                                                                                                                           |
| --------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| merged_party_changed_at_not_null        | n           | NOT NULL changed_at                                                                                                                  |
| merged_party_changed_by_a_user_or_a_job | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL)))) |
| merged_party_changed_by_job_fkey        | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                    |
| merged_party_changed_by_user_id_fkey    | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                             |
| merged_party_changed_for_user_id_fkey   | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                            |
| merged_party_created_at_not_null        | n           | NOT NULL created_at                                                                                                                  |
| merged_party_id_not_null                | n           | NOT NULL id                                                                                                                          |
| merged_party_pkey                       | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                     |
| merged_party_survivor_id_fkey           | FOREIGN KEY | FOREIGN KEY (survivor_id) REFERENCES party(id)                                                                                       |
| merged_party_survivor_id_not_null       | n           | NOT NULL survivor_id                                                                                                                 |

## Indexes

| Name              | Definition                                                                  |
| ----------------- | --------------------------------------------------------------------------- |
| merged_party_pkey | CREATE UNIQUE INDEX merged_party_pkey ON next.merged_party USING btree (id) |

## Triggers

| Name                  | Definition                                                                                                                           |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| merge_deal_town_agent | CREATE TRIGGER merge_deal_town_agent AFTER INSERT ON next.merged_party FOR EACH ROW EXECUTE FUNCTION merge_deal_town_agent()         |
| record_change         | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.merged_party FOR EACH ROW EXECUTE FUNCTION record_change('id') |
| stamp_change          | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.merged_party FOR EACH ROW EXECUTE FUNCTION stamp_change()                |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
