# next.deal_town_history_agent

## Columns

| Name                | Type                     | Default | Nullable | Children | Parents                                             | Comment |
| ------------------- | ------------------------ | ------- | -------- | -------- | --------------------------------------------------- | ------- |
| changed_at          | timestamp with time zone |         | false    |          |                                                     |         |
| changed_by_job      | text                     |         | true     |          | [next.job](next.job.md)                             |         |
| changed_by_user_id  | uuid                     |         | true     |          | [next.app_user](next.app_user.md)                   |         |
| changed_for_user_id | uuid                     |         | true     |          | [next.app_user](next.app_user.md)                   |         |
| evidence_locators   | text[]                   |         | false    |          |                                                     |         |
| history_id          | uuid                     |         | false    |          | [next.deal_town_history](next.deal_town_history.md) |         |
| party_id            | uuid                     |         | false    |          | [next.party](next.party.md)                         |         |

## Viewpoints

| Name                        | Definition                                                                  |
| --------------------------- | --------------------------------------------------------------------------- |
| [Deals](viewpoint-deals.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                               | Type        | Definition                                                                                                                           |
| -------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| deal_town_history_agent_changed_at_not_null        | n           | NOT NULL changed_at                                                                                                                  |
| deal_town_history_agent_changed_by_a_user_or_a_job | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL)))) |
| deal_town_history_agent_changed_by_job_fkey        | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                    |
| deal_town_history_agent_changed_by_user_id_fkey    | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                             |
| deal_town_history_agent_changed_for_user_id_fkey   | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                            |
| deal_town_history_agent_evidence_locators_check    | CHECK       | CHECK (valid_evidence_locators(evidence_locators))                                                                                   |
| deal_town_history_agent_evidence_locators_not_null | n           | NOT NULL evidence_locators                                                                                                           |
| deal_town_history_agent_history_id_fkey            | FOREIGN KEY | FOREIGN KEY (history_id) REFERENCES deal_town_history(id)                                                                            |
| deal_town_history_agent_history_id_not_null        | n           | NOT NULL history_id                                                                                                                  |
| deal_town_history_agent_party_id_fkey              | FOREIGN KEY | FOREIGN KEY (party_id) REFERENCES party(id)                                                                                          |
| deal_town_history_agent_party_id_not_null          | n           | NOT NULL party_id                                                                                                                    |
| deal_town_history_agent_pkey                       | PRIMARY KEY | PRIMARY KEY (history_id, party_id)                                                                                                   |

## Indexes

| Name                         | Definition                                                                                                          |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| deal_town_history_agent_pkey | CREATE UNIQUE INDEX deal_town_history_agent_pkey ON next.deal_town_history_agent USING btree (history_id, party_id) |

## Triggers

| Name          | Definition                                                                                                                                                          |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| record_change | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.deal_town_history_agent FOR EACH ROW EXECUTE FUNCTION record_change('history_id', 'party_id') |
| stamp_change  | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.deal_town_history_agent FOR EACH ROW EXECUTE FUNCTION stamp_change()                                    |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
