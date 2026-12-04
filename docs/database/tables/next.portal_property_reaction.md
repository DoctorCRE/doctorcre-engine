# next.portal_property_reaction

## Columns

| Name                    | Type                     | Default               | Nullable | Children | Parents                                                                   | Comment |
| ----------------------- | ------------------------ | --------------------- | -------- | -------- | ------------------------------------------------------------------------- | ------- |
| deal_id                 | uuid                     |                       | false    |          | [next.deal_property](next.deal_property.md)                               |         |
| legacy_provenance       | text                     |                       | true     |          |                                                                           |         |
| legacy_website_revision | integer                  |                       | true     |          | [next.deal_client_website_revision](next.deal_client_website_revision.md) |         |
| legacy_website_slug     | text                     |                       | true     |          | [next.deal_client_website_revision](next.deal_client_website_revision.md) |         |
| note                    | text                     |                       | true     |          |                                                                           |         |
| party_id                | uuid                     |                       | true     |          | [next.party](next.party.md)                                               |         |
| property_id             | uuid                     |                       | false    |          | [next.deal_property](next.deal_property.md)                               |         |
| reaction                | text                     |                       | false    |          |                                                                           |         |
| tags                    | text[]                   | '{}'::text[]          | false    |          |                                                                           |         |
| updated_at              | timestamp with time zone | statement_timestamp() | false    |          |                                                                           |         |

## Viewpoints

| Name                                        | Definition                                      |
| ------------------------------------------- | ----------------------------------------------- |
| [Client portal](viewpoint-client-portal.md) | Enrollment, shared records and client activity. |

## Constraints

| Name                                                            | Type        | Definition                                                                                                         |
| --------------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------ |
| portal_property_reaction_check                                  | CHECK       | CHECK (((party_id IS NOT NULL) OR (legacy_provenance IS NOT NULL)))                                                |
| portal_property_reaction_check1                                 | CHECK       | CHECK ((num_nonnulls(legacy_provenance, legacy_website_slug, legacy_website_revision) = ANY (ARRAY[0, 3])))        |
| portal_property_reaction_deal_id_not_null                       | n           | NOT NULL deal_id                                                                                                   |
| portal_property_reaction_deal_id_property_id_fkey               | FOREIGN KEY | FOREIGN KEY (deal_id, property_id) REFERENCES deal_property(deal_id, property_id)                                  |
| portal_property_reaction_deal_id_property_id_party_id_key       | UNIQUE      | UNIQUE NULLS NOT DISTINCT (deal_id, property_id, party_id)                                                         |
| portal_property_reaction_legacy_website_slug_legacy_websit_fkey | FOREIGN KEY | FOREIGN KEY (legacy_website_slug, legacy_website_revision) REFERENCES deal_client_website_revision(slug, revision) |
| portal_property_reaction_party_id_fkey                          | FOREIGN KEY | FOREIGN KEY (party_id) REFERENCES party(id)                                                                        |
| portal_property_reaction_property_id_not_null                   | n           | NOT NULL property_id                                                                                               |
| portal_property_reaction_reaction_check                         | CHECK       | CHECK ((reaction = ANY (ARRAY['love'::text, 'maybe'::text, 'pass'::text])))                                        |
| portal_property_reaction_reaction_not_null                      | n           | NOT NULL reaction                                                                                                  |
| portal_property_reaction_tags_not_null                          | n           | NOT NULL tags                                                                                                      |
| portal_property_reaction_updated_at_not_null                    | n           | NOT NULL updated_at                                                                                                |

## Indexes

| Name                                                      | Definition                                                                                                                                                                     |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| portal_property_reaction_deal_id_property_id_party_id_key | CREATE UNIQUE INDEX portal_property_reaction_deal_id_property_id_party_id_key ON next.portal_property_reaction USING btree (deal_id, property_id, party_id) NULLS NOT DISTINCT |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
