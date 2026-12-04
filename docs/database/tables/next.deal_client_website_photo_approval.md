# next.deal_client_website_photo_approval

## Columns

| Name         | Type    | Default | Nullable | Children | Parents                                                                   | Comment |
| ------------ | ------- | ------- | -------- | -------- | ------------------------------------------------------------------------- | ------- |
| approval_ref | text    |         | false    |          |                                                                           |         |
| photo_url    | text    |         | false    |          |                                                                           |         |
| property_id  | uuid    |         | false    |          | [next.deal_client_website_property](next.deal_client_website_property.md) |         |
| revision     | integer |         | false    |          | [next.deal_client_website_property](next.deal_client_website_property.md) |         |
| slug         | text    |         | false    |          | [next.deal_client_website_property](next.deal_client_website_property.md) |         |

## Viewpoints

| Name                                    | Definition                                                                  |
| --------------------------------------- | --------------------------------------------------------------------------- |
| [Client websites](viewpoint-website.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                                            | Type        | Definition                                                                                                                                                                                                                 |
| --------------------------------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| deal_client_website_photo_approv_slug_revision_property_id_fkey | FOREIGN KEY | FOREIGN KEY (slug, revision, property_id) REFERENCES deal_client_website_property(slug, revision, property_id) ON DELETE CASCADE                                                                                           |
| deal_client_website_photo_approval_approval_ref_check           | CHECK       | CHECK ((approval_ref ~ '\S'::text))                                                                                                                                                                                        |
| deal_client_website_photo_approval_approval_ref_not_null        | n           | NOT NULL approval_ref                                                                                                                                                                                                      |
| deal_client_website_photo_approval_photo_url_not_null           | n           | NOT NULL photo_url                                                                                                                                                                                                         |
| deal_client_website_photo_approval_pkey                         | PRIMARY KEY | PRIMARY KEY (slug, revision, property_id)                                                                                                                                                                                  |
| deal_client_website_photo_approval_property_id_not_null         | n           | NOT NULL property_id                                                                                                                                                                                                       |
| deal_client_website_photo_approval_revision_not_null            | n           | NOT NULL revision                                                                                                                                                                                                          |
| deal_client_website_photo_approval_slug_not_null                | n           | NOT NULL slug                                                                                                                                                                                                              |
| website_photo_member_path                                       | CHECK       | CHECK (((photo_url = format('/website-assets/%s/%s/%s/%s'::text, slug, revision, property_id, split_part(photo_url, '/'::text, 6))) AND (split_part(photo_url, '/'::text, 6) ~ '^[a-zA-Z0-9_~-][a-zA-Z0-9_~.-]*$'::text))) |

## Indexes

| Name                                    | Definition                                                                                                                                       |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| deal_client_website_photo_approval_pkey | CREATE UNIQUE INDEX deal_client_website_photo_approval_pkey ON next.deal_client_website_photo_approval USING btree (slug, revision, property_id) |

## Triggers

| Name                                | Definition                                                                                                                                                                                  |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| guard_client_website_photo_approval | CREATE TRIGGER guard_client_website_photo_approval BEFORE INSERT OR DELETE OR UPDATE ON next.deal_client_website_photo_approval FOR EACH ROW EXECUTE FUNCTION guard_client_website_member() |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
