# next.marketing_attribution

## Columns

| Name      | Type | Default | Nullable | Children | Parents                                                             | Comment |
| --------- | ---- | ------- | -------- | -------- | ------------------------------------------------------------------- | ------- |
| how       | text |         | false    |          |                                                                     |         |
| link_code | text |         | true     |          | [next.tracked_link](next.tracked_link.md)                           |         |
| party_id  | uuid |         | false    |          | [next.party](next.party.md)                                         |         |
| post_id   | uuid |         | false    |          | [next.post](next.post.md) [next.tracked_link](next.tracked_link.md) |         |

## Viewpoints

| Name                                              | Definition                                                                  |
| ------------------------------------------------- | --------------------------------------------------------------------------- |
| [Marketing review](viewpoint-marketing-review.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                      | Type        | Definition                                                                                                                                                                                                                       |
| ----------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| marketing_attribution_check               | CHECK       | CHECK (((how = 'tracked_link'::text) = (link_code IS NOT NULL)))                                                                                                                                                                 |
| marketing_attribution_how_check           | CHECK       | CHECK ((how = ANY (ARRAY['tracked_link'::text, 'lead_said'::text, 'partner_judgment'::text])))                                                                                                                                   |
| marketing_attribution_how_not_null        | n           | NOT NULL how                                                                                                                                                                                                                     |
| marketing_attribution_link_not_for_post   | FOREIGN KEY | FOREIGN KEY (link_code, post_id) REFERENCES tracked_link(code, post_id)                                                                                                                                                          |
| marketing_attribution_party_found_by_post | TRIGGER     | CREATE CONSTRAINT TRIGGER marketing_attribution_party_found_by_post AFTER INSERT OR UPDATE ON next.marketing_attribution DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION marketing_attribution_party_found_by_post() |
| marketing_attribution_party_id_fkey       | FOREIGN KEY | FOREIGN KEY (party_id) REFERENCES party(id)                                                                                                                                                                                      |
| marketing_attribution_party_id_not_null   | n           | NOT NULL party_id                                                                                                                                                                                                                |
| marketing_attribution_pkey                | PRIMARY KEY | PRIMARY KEY (party_id)                                                                                                                                                                                                           |
| marketing_attribution_post_id_fkey        | FOREIGN KEY | FOREIGN KEY (post_id) REFERENCES post(id)                                                                                                                                                                                        |
| marketing_attribution_post_id_not_null    | n           | NOT NULL post_id                                                                                                                                                                                                                 |

## Indexes

| Name                       | Definition                                                                                          |
| -------------------------- | --------------------------------------------------------------------------------------------------- |
| marketing_attribution_pkey | CREATE UNIQUE INDEX marketing_attribution_pkey ON next.marketing_attribution USING btree (party_id) |

## Triggers

| Name                                      | Definition                                                                                                                                                                                                                       |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| marketing_attribution_party_found_by_post | CREATE CONSTRAINT TRIGGER marketing_attribution_party_found_by_post AFTER INSERT OR UPDATE ON next.marketing_attribution DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION marketing_attribution_party_found_by_post() |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
