# next.deal_client_website_property

## Columns

| Name        | Type    | Default | Nullable | Children                                                                              | Parents                                                                   | Comment |
| ----------- | ------- | ------- | -------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------- |
| address     | text    |         | false    |                                                                                       |                                                                           |         |
| name        | text    |         | true     |                                                                                       |                                                                           |         |
| position    | integer |         | false    |                                                                                       |                                                                           |         |
| property_id | uuid    |         | false    | [next.deal_client_website_photo_approval](next.deal_client_website_photo_approval.md) | [next.property](next.property.md)                                         |         |
| rate        | text    |         | true     |                                                                                       |                                                                           |         |
| revision    | integer |         | false    | [next.deal_client_website_photo_approval](next.deal_client_website_photo_approval.md) | [next.deal_client_website_revision](next.deal_client_website_revision.md) |         |
| size_sf     | integer |         | true     |                                                                                       |                                                                           |         |
| slug        | text    |         | false    | [next.deal_client_website_photo_approval](next.deal_client_website_photo_approval.md) | [next.deal_client_website_revision](next.deal_client_website_revision.md) |         |

## Viewpoints

| Name                                    | Definition                                                                  |
| --------------------------------------- | --------------------------------------------------------------------------- |
| [Client websites](viewpoint-website.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                                       | Type        | Definition                                                                           |
| ---------------------------------------------------------- | ----------- | ------------------------------------------------------------------------------------ |
| deal_client_website_property_address_check                 | CHECK       | CHECK ((address ~ '\S'::text))                                                       |
| deal_client_website_property_address_not_null              | n           | NOT NULL address                                                                     |
| deal_client_website_property_name_check                    | CHECK       | CHECK ((name ~ '\S'::text))                                                          |
| deal_client_website_property_pkey                          | PRIMARY KEY | PRIMARY KEY (slug, revision, "position")                                             |
| deal_client_website_property_position_check                | CHECK       | CHECK (("position" > 0))                                                             |
| deal_client_website_property_position_not_null             | n           | NOT NULL "position"                                                                  |
| deal_client_website_property_property_id_fkey              | FOREIGN KEY | FOREIGN KEY (property_id) REFERENCES property(id)                                    |
| deal_client_website_property_property_id_not_null          | n           | NOT NULL property_id                                                                 |
| deal_client_website_property_rate_check                    | CHECK       | CHECK ((rate ~ '\S'::text))                                                          |
| deal_client_website_property_revision_not_null             | n           | NOT NULL revision                                                                    |
| deal_client_website_property_size_sf_check                 | CHECK       | CHECK ((size_sf > 0))                                                                |
| deal_client_website_property_slug_not_null                 | n           | NOT NULL slug                                                                        |
| deal_client_website_property_slug_revision_fkey            | FOREIGN KEY | FOREIGN KEY (slug, revision) REFERENCES deal_client_website_revision(slug, revision) |
| deal_client_website_property_slug_revision_property_id_key | UNIQUE      | UNIQUE (slug, revision, property_id)                                                 |

## Indexes

| Name                                                       | Definition                                                                                                                                                    |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| deal_client_website_property_pkey                          | CREATE UNIQUE INDEX deal_client_website_property_pkey ON next.deal_client_website_property USING btree (slug, revision, "position")                           |
| deal_client_website_property_slug_revision_property_id_key | CREATE UNIQUE INDEX deal_client_website_property_slug_revision_property_id_key ON next.deal_client_website_property USING btree (slug, revision, property_id) |

## Triggers

| Name                          | Definition                                                                                                                                                                      |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| guard_client_website_property | CREATE TRIGGER guard_client_website_property BEFORE INSERT OR DELETE OR UPDATE ON next.deal_client_website_property FOR EACH ROW EXECUTE FUNCTION guard_client_website_member() |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
