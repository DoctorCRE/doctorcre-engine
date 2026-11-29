# next.playbook_override

## Columns

| Name                | Type                     | Default           | Nullable | Extra Definition                          | Children | Parents                                               | Comment |
| ------------------- | ------------------------ | ----------------- | -------- | ----------------------------------------- | -------- | ----------------------------------------------------- | ------- |
| amount              | numeric                  |                   | false    |                                           |          |                                                       |         |
| changed_at          | timestamp with time zone |                   | false    |                                           |          |                                                       |         |
| changed_by_job      | text                     |                   | true     |                                           |          | [next.job](next.job.md)                               |         |
| changed_by_user_id  | uuid                     |                   | true     |                                           |          | [next.app_user](next.app_user.md)                     |         |
| changed_for_user_id | uuid                     |                   | true     |                                           |          | [next.app_user](next.app_user.md)                     |         |
| client_party_id     | uuid                     |                   | true     |                                           |          | [next.party_role](next.party_role.md)                 |         |
| client_role         | text                     |                   | true     | GENERATED ALWAYS AS 'client'::text STORED |          | [next.party_role](next.party_role.md)                 |         |
| deal_id             | uuid                     |                   | true     |                                           |          | [next.deal](next.deal.md)                             |         |
| ended_at            | timestamp with time zone |                   | true     |                                           |          |                                                       |         |
| id                  | uuid                     | gen_random_uuid() | false    |                                           |          |                                                       |         |
| item_id             | uuid                     |                   | false    |                                           |          | [next.knowledge_revision](next.knowledge_revision.md) |         |
| reason              | text                     |                   | false    |                                           |          |                                                       |         |
| todo_key            | text                     |                   | false    |                                           |          | [next.todo](next.todo.md)                             |         |
| upper_amount        | numeric                  |                   | true     |                                           |          |                                                       |         |
| version             | integer                  |                   | false    |                                           |          | [next.knowledge_revision](next.knowledge_revision.md) |         |

## Viewpoints

| Name                                | Definition                                                     |
| ----------------------------------- | -------------------------------------------------------------- |
| [Workflows](viewpoint-workflows.md) | Workflow selectors, ordered placements, and stable to-do keys. |

## Constraints

| Name                                               | Type        | Definition                                                                                                                           |
| -------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| playbook_override_amount_not_null                  | n           | NOT NULL amount                                                                                                                      |
| playbook_override_changed_at_not_null              | n           | NOT NULL changed_at                                                                                                                  |
| playbook_override_changed_by_a_user_or_a_job       | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL)))) |
| playbook_override_changed_by_job_fkey              | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                    |
| playbook_override_changed_by_user_id_fkey          | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                             |
| playbook_override_changed_for_user_id_fkey         | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                            |
| playbook_override_check                            | CHECK       | CHECK ((num_nonnulls(client_party_id, deal_id) = 1))                                                                                 |
| playbook_override_client_party_id_client_role_fkey | FOREIGN KEY | FOREIGN KEY (client_party_id, client_role) REFERENCES party_role(party_id, role) DEFERRABLE INITIALLY DEFERRED                       |
| playbook_override_deal_id_fkey                     | FOREIGN KEY | FOREIGN KEY (deal_id) REFERENCES deal(id)                                                                                            |
| playbook_override_ended_at_check                   | CHECK       | CHECK (isfinite(ended_at))                                                                                                           |
| playbook_override_id_not_null                      | n           | NOT NULL id                                                                                                                          |
| playbook_override_item_id_not_null                 | n           | NOT NULL item_id                                                                                                                     |
| playbook_override_item_id_version_fkey             | FOREIGN KEY | FOREIGN KEY (item_id, version) REFERENCES knowledge_revision(item_id, version)                                                       |
| playbook_override_pkey                             | PRIMARY KEY | PRIMARY KEY (id)                                                                                                                     |
| playbook_override_reason_check                     | CHECK       | CHECK ((reason ~ '\S'::text))                                                                                                        |
| playbook_override_reason_not_null                  | n           | NOT NULL reason                                                                                                                      |
| playbook_override_todo_key_fkey                    | FOREIGN KEY | FOREIGN KEY (todo_key) REFERENCES todo(key)                                                                                          |
| playbook_override_todo_key_not_null                | n           | NOT NULL todo_key                                                                                                                    |
| playbook_override_version_not_null                 | n           | NOT NULL version                                                                                                                     |

## Indexes

| Name                       | Definition                                                                                                                                                                              |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| playbook_override_client   | CREATE INDEX playbook_override_client ON next.playbook_override USING btree (client_party_id) WHERE (client_party_id IS NOT NULL)                                                       |
| playbook_override_one_live | CREATE UNIQUE INDEX playbook_override_one_live ON next.playbook_override USING btree (todo_key, client_party_id, deal_id, item_id, version) NULLS NOT DISTINCT WHERE (ended_at IS NULL) |
| playbook_override_pkey     | CREATE UNIQUE INDEX playbook_override_pkey ON next.playbook_override USING btree (id)                                                                                                   |

## Triggers

| Name                    | Definition                                                                                                                                       |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| guard_playbook_override | CREATE TRIGGER guard_playbook_override BEFORE INSERT OR UPDATE ON next.playbook_override FOR EACH ROW EXECUTE FUNCTION guard_playbook_override() |
| record_change           | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.playbook_override FOR EACH ROW EXECUTE FUNCTION record_change('id')        |
| stamp_change            | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.playbook_override FOR EACH ROW EXECUTE FUNCTION stamp_change()                       |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
