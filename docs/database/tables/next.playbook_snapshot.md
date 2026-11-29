# next.playbook_snapshot

## Columns

| Name                | Type                     | Default               | Nullable | Children                                                              | Parents                           | Comment |
| ------------------- | ------------------------ | --------------------- | -------- | --------------------------------------------------------------------- | --------------------------------- | ------- |
| content             | text                     |                       | false    |                                                                       |                                   |         |
| deal_id             | uuid                     |                       | false    |                                                                       | [next.deal](next.deal.md)         |         |
| id                  | uuid                     | gen_random_uuid()     | false    | [next.playbook_snapshot_revision](next.playbook_snapshot_revision.md) |                                   |         |
| input_hash          | text                     |                       | false    |                                                                       |                                   |         |
| prepared_at         | timestamp with time zone | statement_timestamp() | false    |                                                                       |                                   |         |
| prepared_by_user_id | uuid                     | knowledge_partner()   | false    |                                                                       | [next.app_user](next.app_user.md) |         |
| released_at         | timestamp with time zone |                       | true     |                                                                       |                                   |         |
| released_by_user_id | uuid                     |                       | true     |                                                                       | [next.app_user](next.app_user.md) |         |

## Viewpoints

| Name                                | Definition                                                     |
| ----------------------------------- | -------------------------------------------------------------- |
| [Workflows](viewpoint-workflows.md) | Workflow selectors, ordered placements, and stable to-do keys. |

## Constraints

| Name                                           | Type        | Definition                                                                                         |
| ---------------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------- |
| playbook_snapshot_check                        | CHECK       | CHECK ((((released_at IS NULL) = (released_by_user_id IS NULL)) AND (released_at >= prepared_at))) |
| playbook_snapshot_content_check                | CHECK       | CHECK ((content <> ''::text))                                                                      |
| playbook_snapshot_content_not_null             | n           | NOT NULL content                                                                                   |
| playbook_snapshot_deal_id_fkey                 | FOREIGN KEY | FOREIGN KEY (deal_id) REFERENCES deal(id)                                                          |
| playbook_snapshot_deal_id_not_null             | n           | NOT NULL deal_id                                                                                   |
| playbook_snapshot_id_not_null                  | n           | NOT NULL id                                                                                        |
| playbook_snapshot_input_hash_check             | CHECK       | CHECK ((input_hash ~ '^[a-f0-9]{64}$'::text))                                                      |
| playbook_snapshot_input_hash_not_null          | n           | NOT NULL input_hash                                                                                |
| playbook_snapshot_pkey                         | PRIMARY KEY | PRIMARY KEY (id)                                                                                   |
| playbook_snapshot_prepared_at_not_null         | n           | NOT NULL prepared_at                                                                               |
| playbook_snapshot_prepared_by_user_id_fkey     | FOREIGN KEY | FOREIGN KEY (prepared_by_user_id) REFERENCES app_user(id)                                          |
| playbook_snapshot_prepared_by_user_id_not_null | n           | NOT NULL prepared_by_user_id                                                                       |
| playbook_snapshot_released_by_user_id_fkey     | FOREIGN KEY | FOREIGN KEY (released_by_user_id) REFERENCES app_user(id)                                          |

## Indexes

| Name                   | Definition                                                                            |
| ---------------------- | ------------------------------------------------------------------------------------- |
| playbook_snapshot_deal | CREATE INDEX playbook_snapshot_deal ON next.playbook_snapshot USING btree (deal_id)   |
| playbook_snapshot_pkey | CREATE UNIQUE INDEX playbook_snapshot_pkey ON next.playbook_snapshot USING btree (id) |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
