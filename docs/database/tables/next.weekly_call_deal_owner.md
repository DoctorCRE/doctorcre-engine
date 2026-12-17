# next.weekly_call_deal_owner

## Columns

| Name              | Type    | Default     | Nullable | Extra Definition                                | Children                                    | Parents                                           | Comment |
| ----------------- | ------- | ----------- | -------- | ----------------------------------------------- | ------------------------------------------- | ------------------------------------------------- | ------- |
| call_id           | uuid    |             | false    |                                                 | [next.weekly_update](next.weekly_update.md) | [next.weekly_call_deal](next.weekly_call_deal.md) |         |
| deal_id           | uuid    |             | false    |                                                 | [next.weekly_update](next.weekly_update.md) | [next.weekly_call_deal](next.weekly_call_deal.md) |         |
| evidence_revision | integer | 1           | false    |                                                 |                                             |                                                   |         |
| fingerprint       | text    |             | false    | GENERATED ALWAYS AS md5((sources)::text) STORED |                                             |                                                   |         |
| owner_is_partner  | boolean |             | false    | GENERATED ALWAYS AS true STORED                 |                                             | [next.app_user](next.app_user.md)                 |         |
| owner_user_id     | uuid    |             | false    |                                                 | [next.weekly_update](next.weekly_update.md) | [next.app_user](next.app_user.md)                 |         |
| sources           | jsonb   | '[]'::jsonb | false    |                                                 |                                             |                                                   |         |

## Viewpoints

| Name                                    | Definition                                                                  |
| --------------------------------------- | --------------------------------------------------------------------------- |
| [Weekly call](viewpoint-weekly-call.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                                       | Type        | Definition                                                                                |
| ---------------------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------- |
| weekly_call_deal_owner_call_id_deal_id_fkey                | FOREIGN KEY | FOREIGN KEY (call_id, deal_id) REFERENCES weekly_call_deal(call_id, deal_id)              |
| weekly_call_deal_owner_call_id_not_null                    | n           | NOT NULL call_id                                                                          |
| weekly_call_deal_owner_deal_id_not_null                    | n           | NOT NULL deal_id                                                                          |
| weekly_call_deal_owner_evidence_revision_check             | CHECK       | CHECK ((evidence_revision > 0))                                                           |
| weekly_call_deal_owner_evidence_revision_not_null          | n           | NOT NULL evidence_revision                                                                |
| weekly_call_deal_owner_fingerprint_not_null                | n           | NOT NULL fingerprint                                                                      |
| weekly_call_deal_owner_owner_is_partner_not_null           | n           | NOT NULL owner_is_partner                                                                 |
| weekly_call_deal_owner_owner_user_id_not_null              | n           | NOT NULL owner_user_id                                                                    |
| weekly_call_deal_owner_owner_user_id_owner_is_partner_fkey | FOREIGN KEY | FOREIGN KEY (owner_user_id, owner_is_partner) REFERENCES app_user(id, is_account_partner) |
| weekly_call_deal_owner_pkey                                | PRIMARY KEY | PRIMARY KEY (call_id, deal_id, owner_user_id)                                             |
| weekly_call_deal_owner_sources_check                       | CHECK       | CHECK (weekly_source_set(sources))                                                        |
| weekly_call_deal_owner_sources_not_null                    | n           | NOT NULL sources                                                                          |

## Indexes

| Name                        | Definition                                                                                                                   |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| weekly_call_deal_owner_pkey | CREATE UNIQUE INDEX weekly_call_deal_owner_pkey ON next.weekly_call_deal_owner USING btree (call_id, deal_id, owner_user_id) |

## Triggers

| Name                 | Definition                                                                                                                                      |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| keep_weekly_evidence | CREATE TRIGGER keep_weekly_evidence BEFORE INSERT OR UPDATE ON next.weekly_call_deal_owner FOR EACH ROW EXECUTE FUNCTION keep_weekly_evidence() |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
