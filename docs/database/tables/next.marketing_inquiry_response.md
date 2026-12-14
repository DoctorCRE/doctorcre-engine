# next.marketing_inquiry_response

## Columns

| Name           | Type                     | Default           | Nullable | Extra Definition             | Children                                                              | Parents                                                                                                                   | Comment |
| -------------- | ------------------------ | ----------------- | -------- | ---------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------- |
| action         | text                     |                   | false    |                              |                                                                       |                                                                                                                           |         |
| detail         | text                     |                   | true     |                              |                                                                       |                                                                                                                           |         |
| first_revision | integer                  |                   | true     | GENERATED ALWAYS AS 1 STORED |                                                                       | [next.marketing_inquiry_response](next.marketing_inquiry_response.md)                                                     |         |
| inquiry_id     | uuid                     |                   | false    |                              | [next.marketing_inquiry_response](next.marketing_inquiry_response.md) | [next.marketing_inquiry](next.marketing_inquiry.md) [next.marketing_inquiry_response](next.marketing_inquiry_response.md) |         |
| recorded_at    | timestamp with time zone | clock_timestamp() | false    |                              |                                                                       |                                                                                                                           |         |
| responder_id   | uuid                     |                   | false    |                              | [next.marketing_inquiry_response](next.marketing_inquiry_response.md) | [next.app_user](next.app_user.md) [next.marketing_inquiry_response](next.marketing_inquiry_response.md)                   |         |
| revision       | integer                  |                   | false    |                              | [next.marketing_inquiry_response](next.marketing_inquiry_response.md) |                                                                                                                           |         |

## Viewpoints

| Name                                              | Definition                                                                  |
| ------------------------------------------------- | --------------------------------------------------------------------------- |
| [Marketing review](viewpoint-marketing-review.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                                            | Type        | Definition                                                                                                                                                                                                       |
| --------------------------------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| marketing_inquiry_response_action_check                         | CHECK       | CHECK ((action = ANY (ARRAY['claim'::text, 'zone'::text, 'email'::text, 'call'::text, 'text'::text, 'reached'::text, 'replied'::text, 'opt_out'::text, 'prepared'::text, 'reviewed'::text, 'delivered'::text]))) |
| marketing_inquiry_response_action_not_null                      | n           | NOT NULL action                                                                                                                                                                                                  |
| marketing_inquiry_response_check                                | CHECK       | CHECK (((revision = 1) = (action = 'claim'::text)))                                                                                                                                                              |
| marketing_inquiry_response_check1                               | CHECK       | CHECK (((action = ANY (ARRAY['zone'::text, 'prepared'::text, 'delivered'::text])) = (detail IS NOT NULL)))                                                                                                       |
| marketing_inquiry_response_check2                               | CHECK       | CHECK (((action <> 'zone'::text) OR (detail = ANY (ARRAY['America/New_York'::text, 'America/Chicago'::text]))))                                                                                                  |
| marketing_inquiry_response_detail_check                         | CHECK       | CHECK (((detail ~ '\S'::text) AND (length(detail) <= 300)))                                                                                                                                                      |
| marketing_inquiry_response_inquiry_id_fkey                      | FOREIGN KEY | FOREIGN KEY (inquiry_id) REFERENCES marketing_inquiry(id)                                                                                                                                                        |
| marketing_inquiry_response_inquiry_id_not_null                  | n           | NOT NULL inquiry_id                                                                                                                                                                                              |
| marketing_inquiry_response_inquiry_id_responder_id_first_r_fkey | FOREIGN KEY | FOREIGN KEY (inquiry_id, responder_id, first_revision) REFERENCES marketing_inquiry_response(inquiry_id, responder_id, revision)                                                                                 |
| marketing_inquiry_response_inquiry_id_responder_id_revision_key | UNIQUE      | UNIQUE (inquiry_id, responder_id, revision)                                                                                                                                                                      |
| marketing_inquiry_response_pkey                                 | PRIMARY KEY | PRIMARY KEY (inquiry_id, revision)                                                                                                                                                                               |
| marketing_inquiry_response_recorded_at_not_null                 | n           | NOT NULL recorded_at                                                                                                                                                                                             |
| marketing_inquiry_response_responder_id_fkey                    | FOREIGN KEY | FOREIGN KEY (responder_id) REFERENCES app_user(id)                                                                                                                                                               |
| marketing_inquiry_response_responder_id_not_null                | n           | NOT NULL responder_id                                                                                                                                                                                            |
| marketing_inquiry_response_revision_check                       | CHECK       | CHECK ((revision > 0))                                                                                                                                                                                           |
| marketing_inquiry_response_revision_not_null                    | n           | NOT NULL revision                                                                                                                                                                                                |

## Indexes

| Name                                                            | Definition                                                                                                                                                                                                                                            |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| marketing_inquiry_once                                          | CREATE UNIQUE INDEX marketing_inquiry_once ON next.marketing_inquiry_response USING btree (inquiry_id, action) WHERE (action = ANY (ARRAY['reached'::text, 'replied'::text, 'opt_out'::text, 'prepared'::text, 'reviewed'::text, 'delivered'::text])) |
| marketing_inquiry_response_inquiry_id_responder_id_revision_key | CREATE UNIQUE INDEX marketing_inquiry_response_inquiry_id_responder_id_revision_key ON next.marketing_inquiry_response USING btree (inquiry_id, responder_id, revision)                                                                               |
| marketing_inquiry_response_pkey                                 | CREATE UNIQUE INDEX marketing_inquiry_response_pkey ON next.marketing_inquiry_response USING btree (inquiry_id, revision)                                                                                                                             |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
