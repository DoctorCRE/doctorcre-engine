# next.knowledge_scope

## Columns

| Name                | Type                     | Default           | Nullable | Extra Definition                          | Children | Parents                                                               | Comment |
| ------------------- | ------------------------ | ----------------- | -------- | ----------------------------------------- | -------- | --------------------------------------------------------------------- | ------- |
| changed_at          | timestamp with time zone |                   | false    |                                           |          |                                                                       |         |
| changed_by_job      | text                     |                   | true     |                                           |          | [next.job](next.job.md)                                               |         |
| changed_by_user_id  | uuid                     |                   | true     |                                           |          | [next.app_user](next.app_user.md)                                     |         |
| changed_for_user_id | uuid                     |                   | true     |                                           |          | [next.app_user](next.app_user.md)                                     |         |
| client_party_id     | uuid                     |                   | true     |                                           |          | [next.party_role](next.party_role.md)                                 |         |
| client_role         | text                     |                   | true     | GENERATED ALWAYS AS 'client'::text STORED |          | [next.party_role](next.party_role.md)                                 |         |
| concept             | text                     |                   | true     |                                           |          | [next.knowledge_concept](next.knowledge_concept.md)                   |         |
| deal_id             | uuid                     |                   | true     |                                           |          | [next.deal](next.deal.md)                                             |         |
| deal_kind           | text                     |                   | true     |                                           |          | [next.deal_kind](next.deal_kind.md)                                   |         |
| id                  | uuid                     | gen_random_uuid() | false    |                                           |          |                                                                       |         |
| item_id             | uuid                     |                   | false    |                                           |          | [next.knowledge_revision](next.knowledge_revision.md)                 |         |
| market_city         | text                     |                   | true     |                                           |          | [next.market_city](next.market_city.md)                               |         |
| market_id           | uuid                     |                   | true     |                                           |          | [next.market](next.market.md) [next.market_city](next.market_city.md) |         |
| phase               | text                     |                   | true     |                                           |          | [next.phase](next.phase.md)                                           |         |
| practice_stage      | text                     |                   | true     |                                           |          | [next.practice_stage](next.practice_stage.md)                         |         |
| practice_type       | text                     |                   | true     |                                           |          | [next.practice_type](next.practice_type.md)                           |         |
| todo_key            | text                     |                   | true     |                                           |          | [next.todo](next.todo.md)                                             |         |
| version             | integer                  |                   | false    |                                           |          | [next.knowledge_revision](next.knowledge_revision.md)                 |         |
| workflow_id         | uuid                     |                   | true     |                                           |          | [next.workflow](next.workflow.md)                                     |         |

## Viewpoints

| Name                                | Definition                                       |
| ----------------------------------- | ------------------------------------------------ |
| [Knowledge](viewpoint-knowledge.md) | Sourced knowledge, revisions, and applicability. |

## Constraints

| Name                                             | Type        | Definition                                                                                                                                                                                             |
| ------------------------------------------------ | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| knowledge_scope_changed_at_not_null              | n           | NOT NULL changed_at                                                                                                                                                                                    |
| knowledge_scope_changed_by_a_user_or_a_job       | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL))))                                                                   |
| knowledge_scope_changed_by_job_fkey              | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                                                                                      |
| knowledge_scope_changed_by_user_id_fkey          | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                                                                                               |
| knowledge_scope_changed_for_user_id_fkey         | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                                                                                              |
| knowledge_scope_check                            | CHECK       | CHECK (((market_city IS NULL) OR (market_id IS NOT NULL)))                                                                                                                                             |
| knowledge_scope_client_party_id_client_role_fkey | FOREIGN KEY | FOREIGN KEY (client_party_id, client_role) REFERENCES party_role(party_id, role) DEFERRABLE INITIALLY DEFERRED                                                                                         |
| knowledge_scope_concept_fkey                     | FOREIGN KEY | FOREIGN KEY (concept) REFERENCES knowledge_concept(slug)                                                                                                                                               |
| knowledge_scope_deal_id_fkey                     | FOREIGN KEY | FOREIGN KEY (deal_id) REFERENCES deal(id)                                                                                                                                                              |
| knowledge_scope_deal_kind_fkey                   | FOREIGN KEY | FOREIGN KEY (deal_kind) REFERENCES deal_kind(slug)                                                                                                                                                     |
| knowledge_scope_has_selector                     | CHECK       | CHECK ((num_nonnulls(deal_kind, practice_type, practice_stage, market_id, client_party_id, deal_id, workflow_id, todo_key, phase, concept) > 0))                                                       |
| knowledge_scope_id_not_null                      | n           | NOT NULL id                                                                                                                                                                                            |
| knowledge_scope_item_id_not_null                 | n           | NOT NULL item_id                                                                                                                                                                                       |
| knowledge_scope_item_id_version_fkey             | FOREIGN KEY | FOREIGN KEY (item_id, version) REFERENCES knowledge_revision(item_id, version)                                                                                                                         |
| knowledge_scope_market_id_fkey                   | FOREIGN KEY | FOREIGN KEY (market_id) REFERENCES market(id)                                                                                                                                                          |
| knowledge_scope_market_id_market_city_fkey       | FOREIGN KEY | FOREIGN KEY (market_id, market_city) REFERENCES market_city(market_id, city)                                                                                                                           |
| knowledge_scope_phase_check                      | CHECK       | CHECK ((phase = ANY (ARRAY['pending'::text, 'research'::text, 'site_selection'::text, 'negotiation'::text, 'legal'::text, 'due_diligence'::text, 'closing'::text, 'closed'::text])))                   |
| knowledge_scope_phase_fkey                       | FOREIGN KEY | FOREIGN KEY (phase) REFERENCES phase(slug)                                                                                                                                                             |
| knowledge_scope_pkey                             | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                                                                                       |
| knowledge_scope_practice_stage_fkey              | FOREIGN KEY | FOREIGN KEY (practice_stage) REFERENCES practice_stage(slug)                                                                                                                                           |
| knowledge_scope_practice_type_fkey               | FOREIGN KEY | FOREIGN KEY (practice_type) REFERENCES practice_type(slug)                                                                                                                                             |
| knowledge_scope_todo_key_fkey                    | FOREIGN KEY | FOREIGN KEY (todo_key) REFERENCES todo(key)                                                                                                                                                            |
| knowledge_scope_unique_selectors                 | UNIQUE      | UNIQUE NULLS NOT DISTINCT (item_id, version, deal_kind, practice_type, practice_stage, market_id, market_city, client_party_id, deal_id, workflow_id, todo_key, phase, concept)                        |
| knowledge_scope_version_not_null                 | n           | NOT NULL version                                                                                                                                                                                       |
| knowledge_scope_workflow_id_fkey                 | FOREIGN KEY | FOREIGN KEY (workflow_id) REFERENCES workflow(id)                                                                                                                                                      |
| recheck_merged_knowledge_client                  | TRIGGER     | CREATE CONSTRAINT TRIGGER recheck_merged_knowledge_client AFTER DELETE OR UPDATE ON next.knowledge_scope DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION recheck_merged_knowledge_client() |

## Indexes

| Name                             | Definition                                                                                                                                                                                                                                                        |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| knowledge_scope_client           | CREATE INDEX knowledge_scope_client ON next.knowledge_scope USING btree (client_party_id) WHERE (client_party_id IS NOT NULL)                                                                                                                                     |
| knowledge_scope_concept          | CREATE INDEX knowledge_scope_concept ON next.knowledge_scope USING btree (concept) WHERE (concept IS NOT NULL)                                                                                                                                                    |
| knowledge_scope_phase            | CREATE INDEX knowledge_scope_phase ON next.knowledge_scope USING btree (phase) WHERE (phase IS NOT NULL)                                                                                                                                                          |
| knowledge_scope_pkey             | CREATE UNIQUE INDEX knowledge_scope_pkey ON next.knowledge_scope USING btree (id)                                                                                                                                                                                 |
| knowledge_scope_unique_selectors | CREATE UNIQUE INDEX knowledge_scope_unique_selectors ON next.knowledge_scope USING btree (item_id, version, deal_kind, practice_type, practice_stage, market_id, market_city, client_party_id, deal_id, workflow_id, todo_key, phase, concept) NULLS NOT DISTINCT |

## Triggers

| Name                            | Definition                                                                                                                                                                                             |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| guard_knowledge_child           | CREATE TRIGGER guard_knowledge_child BEFORE INSERT OR DELETE OR UPDATE ON next.knowledge_scope FOR EACH ROW EXECUTE FUNCTION guard_knowledge_child()                                                   |
| guard_knowledge_scope           | CREATE TRIGGER guard_knowledge_scope BEFORE INSERT OR UPDATE ON next.knowledge_scope FOR EACH ROW EXECUTE FUNCTION guard_knowledge_scope()                                                             |
| recheck_merged_knowledge_client | CREATE CONSTRAINT TRIGGER recheck_merged_knowledge_client AFTER DELETE OR UPDATE ON next.knowledge_scope DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION recheck_merged_knowledge_client() |
| record_change                   | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.knowledge_scope FOR EACH ROW EXECUTE FUNCTION record_change('id')                                                                |
| stamp_change                    | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.knowledge_scope FOR EACH ROW EXECUTE FUNCTION stamp_change()                                                                               |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
