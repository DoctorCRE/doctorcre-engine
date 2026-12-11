# next.tracked_link

## Columns

| Name        | Type | Default | Nullable | Children                                                                                                                                                                                                  | Parents                                         | Comment |
| ----------- | ---- | ------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | ------- |
| ad_id       | uuid |         | true     |                                                                                                                                                                                                           | [next.ad](next.ad.md)                           |         |
| code        | text |         | false    | [next.inquiry_page_view](next.inquiry_page_view.md) [next.link_click](next.link_click.md) [next.marketing_attribution](next.marketing_attribution.md) [next.marketing_inquiry](next.marketing_inquiry.md) |                                                 |         |
| destination | text |         | false    |                                                                                                                                                                                                           |                                                 |         |
| offer       | text |         | true     | [next.marketing_inquiry](next.marketing_inquiry.md)                                                                                                                                                       | [next.inquiry_offer](next.inquiry_offer.md)     |         |
| post_id     | uuid |         | false    | [next.marketing_attribution](next.marketing_attribution.md) [next.marketing_inquiry](next.marketing_inquiry.md)                                                                                           | [next.ad](next.ad.md) [next.post](next.post.md) |         |

## Viewpoints

| Name                                              | Definition                                                                  |
| ------------------------------------------------- | --------------------------------------------------------------------------- |
| [Marketing review](viewpoint-marketing-review.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                              | Type        | Definition                                                                           |
| --------------------------------- | ----------- | ------------------------------------------------------------------------------------ |
| tracked_link_ad_promotes_post     | FOREIGN KEY | FOREIGN KEY (ad_id, post_id) REFERENCES ad(id, post_id)                              |
| tracked_link_code_check           | CHECK       | CHECK ((code ~ '^[a-z0-9]{7}$'::text))                                               |
| tracked_link_code_not_null        | n           | NOT NULL code                                                                        |
| tracked_link_code_offer           | UNIQUE      | UNIQUE (code, offer)                                                                 |
| tracked_link_code_post_id_key     | UNIQUE      | UNIQUE (code, post_id)                                                               |
| tracked_link_destination_check    | CHECK       | CHECK ((destination ~ '^https://[^[:space:]]+$'::text))                              |
| tracked_link_destination_not_null | n           | NOT NULL destination                                                                 |
| tracked_link_offer_fkey           | FOREIGN KEY | FOREIGN KEY (offer) REFERENCES inquiry_offer(slug)                                   |
| tracked_link_offer_page           | CHECK       | CHECK (((offer IS NULL) OR (destination ~ (('^https://[^/[:space:]]+/inquire/'::text |     | code) |     | '$'::text)))) |
| tracked_link_one_per_ad           | UNIQUE      | UNIQUE (ad_id)                                                                       |
| tracked_link_pkey                 | PRIMARY KEY | PRIMARY KEY (code)                                                                   |
| tracked_link_post_id_fkey         | FOREIGN KEY | FOREIGN KEY (post_id) REFERENCES post(id)                                            |
| tracked_link_post_id_not_null     | n           | NOT NULL post_id                                                                     |

## Indexes

| Name                          | Definition                                                                                         |
| ----------------------------- | -------------------------------------------------------------------------------------------------- |
| tracked_link_code_offer       | CREATE UNIQUE INDEX tracked_link_code_offer ON next.tracked_link USING btree (code, offer)         |
| tracked_link_code_post_id_key | CREATE UNIQUE INDEX tracked_link_code_post_id_key ON next.tracked_link USING btree (code, post_id) |
| tracked_link_one_per_ad       | CREATE UNIQUE INDEX tracked_link_one_per_ad ON next.tracked_link USING btree (ad_id)               |
| tracked_link_pkey             | CREATE UNIQUE INDEX tracked_link_pkey ON next.tracked_link USING btree (code)                      |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
