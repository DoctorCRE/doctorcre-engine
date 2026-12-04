# next.practice_stage

## Columns

| Name                | Type                     | Default | Nullable | Children                                                                                                                    | Parents                           | Comment |
| ------------------- | ------------------------ | ------- | -------- | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------- | ------- |
| changed_at          | timestamp with time zone |         | false    |                                                                                                                             |                                   |         |
| changed_by_job      | text                     |         | true     |                                                                                                                             | [next.job](next.job.md)           |         |
| changed_by_user_id  | uuid                     |         | true     |                                                                                                                             | [next.app_user](next.app_user.md) |         |
| changed_for_user_id | uuid                     |         | true     |                                                                                                                             | [next.app_user](next.app_user.md) |         |
| label               | text                     |         | false    |                                                                                                                             |                                   |         |
| slug                | text                     |         | false    | [next.idea_scope](next.idea_scope.md) [next.knowledge_scope](next.knowledge_scope.md) [next.party_role](next.party_role.md) |                                   |         |

## Viewpoints

| Name                                | Definition                                       |
| ----------------------------------- | ------------------------------------------------ |
| [Knowledge](viewpoint-knowledge.md) | Sourced knowledge, revisions, and applicability. |

## Constraints

| Name                                      | Type        | Definition                                                                                                                           |
| ----------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| practice_stage_changed_at_not_null        | n           | NOT NULL changed_at                                                                                                                  |
| practice_stage_changed_by_a_user_or_a_job | CHECK       | CHECK (((num_nonnulls(changed_by_user_id, changed_by_job) = 1) AND ((changed_by_job IS NOT NULL) OR (changed_for_user_id IS NULL)))) |
| practice_stage_changed_by_job_fkey        | FOREIGN KEY | FOREIGN KEY (changed_by_job) REFERENCES job(slug)                                                                                    |
| practice_stage_changed_by_user_id_fkey    | FOREIGN KEY | FOREIGN KEY (changed_by_user_id) REFERENCES app_user(id)                                                                             |
| practice_stage_changed_for_user_id_fkey   | FOREIGN KEY | FOREIGN KEY (changed_for_user_id) REFERENCES app_user(id)                                                                            |
| practice_stage_label_check                | CHECK       | CHECK ((label ~ '\S'::text))                                                                                                         |
| practice_stage_label_key                  | UNIQUE      | UNIQUE (label)                                                                                                                       |
| practice_stage_label_not_null             | n           | NOT NULL label                                                                                                                       |
| practice_stage_pkey                       | PRIMARY KEY | PRIMARY KEY (slug)                                                                                                                   |
| practice_stage_slug_check                 | CHECK       | CHECK ((slug ~ '^[a-z][a-z0-9_]*$'::text))                                                                                           |
| practice_stage_slug_not_null              | n           | NOT NULL slug                                                                                                                        |

## Indexes

| Name                     | Definition                                                                              |
| ------------------------ | --------------------------------------------------------------------------------------- |
| practice_stage_label_key | CREATE UNIQUE INDEX practice_stage_label_key ON next.practice_stage USING btree (label) |
| practice_stage_pkey      | CREATE UNIQUE INDEX practice_stage_pkey ON next.practice_stage USING btree (slug)       |

## Triggers

| Name          | Definition                                                                                                                               |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| record_change | CREATE TRIGGER record_change AFTER INSERT OR DELETE OR UPDATE ON next.practice_stage FOR EACH ROW EXECUTE FUNCTION record_change('slug') |
| stamp_change  | CREATE TRIGGER stamp_change BEFORE INSERT OR UPDATE ON next.practice_stage FOR EACH ROW EXECUTE FUNCTION stamp_change()                  |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
