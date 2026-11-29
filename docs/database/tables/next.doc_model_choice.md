# next.doc_model_choice

## Columns

| Name               | Type                     | Default | Nullable | Extra Definition                | Children | Parents                           | Comment |
| ------------------ | ------------------------ | ------- | -------- | ------------------------------- | -------- | --------------------------------- | ------- |
| first_effort       | text                     |         | true     |                                 |          |                                   |         |
| first_model        | text                     |         | true     |                                 |          |                                   |         |
| first_provider     | text                     |         | false    |                                 |          |                                   |         |
| is_account_partner | boolean                  |         | true     | GENERATED ALWAYS AS true STORED |          | [next.app_user](next.app_user.md) |         |
| owner_user_id      | uuid                     |         | false    |                                 |          | [next.app_user](next.app_user.md) |         |
| second_effort      | text                     |         | true     |                                 |          |                                   |         |
| second_model       | text                     |         | true     |                                 |          |                                   |         |
| second_provider    | text                     |         | true     |                                 |          |                                   |         |
| updated_at         | timestamp with time zone | now()   | false    |                                 |          |                                   |         |

## Viewpoints

| Name                    | Definition                                                                  |
| ----------------------- | --------------------------------------------------------------------------- |
| [Doc](viewpoint-doc.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                                   | Type        | Definition                                                                                                                                     |
| ------------------------------------------------------ | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| doc_model_choice_check                                 | CHECK       | CHECK (((second_provider = ANY (ARRAY['claude'::text, 'codex'::text, 'grok'::text, 'gemini'::text])) AND (second_provider <> first_provider))) |
| doc_model_choice_check1                                | CHECK       | CHECK (((second_provider IS NOT NULL) OR (num_nonnulls(second_model, second_effort) = 0)))                                                     |
| doc_model_choice_first_effort_check                    | CHECK       | CHECK ((first_effort = ANY (ARRAY['minimal'::text, 'low'::text, 'medium'::text, 'high'::text, 'xhigh'::text, 'max'::text])))                   |
| doc_model_choice_first_model_check                     | CHECK       | CHECK (((first_model ~ '\S'::text) AND (char_length(first_model) <= 100) AND (lower(btrim(first_model)) <> 'default'::text)))                  |
| doc_model_choice_first_provider_check                  | CHECK       | CHECK ((first_provider = ANY (ARRAY['claude'::text, 'codex'::text, 'grok'::text, 'gemini'::text])))                                            |
| doc_model_choice_first_provider_not_null               | n           | NOT NULL first_provider                                                                                                                        |
| doc_model_choice_owner_user_id_is_account_partner_fkey | FOREIGN KEY | FOREIGN KEY (owner_user_id, is_account_partner) REFERENCES app_user(id, is_account_partner)                                                    |
| doc_model_choice_owner_user_id_not_null                | n           | NOT NULL owner_user_id                                                                                                                         |
| doc_model_choice_pkey                                  | PRIMARY KEY | PRIMARY KEY (owner_user_id)                                                                                                                    |
| doc_model_choice_second_effort_check                   | CHECK       | CHECK ((second_effort = ANY (ARRAY['minimal'::text, 'low'::text, 'medium'::text, 'high'::text, 'xhigh'::text, 'max'::text])))                  |
| doc_model_choice_second_model_check                    | CHECK       | CHECK (((second_model ~ '\S'::text) AND (char_length(second_model) <= 100) AND (lower(btrim(second_model)) <> 'default'::text)))               |
| doc_model_choice_updated_at_not_null                   | n           | NOT NULL updated_at                                                                                                                            |

## Indexes

| Name                  | Definition                                                                                     |
| --------------------- | ---------------------------------------------------------------------------------------------- |
| doc_model_choice_pkey | CREATE UNIQUE INDEX doc_model_choice_pkey ON next.doc_model_choice USING btree (owner_user_id) |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
