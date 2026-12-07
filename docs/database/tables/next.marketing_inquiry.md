# next.marketing_inquiry

## Columns

| Name          | Type                     | Default | Nullable | Children                                                      | Parents                                   | Comment |
| ------------- | ------------------------ | ------- | -------- | ------------------------------------------------------------- | ----------------------------------------- | ------- |
| id            | uuid                     |         | false    | [next.marketing_inquiry_seen](next.marketing_inquiry_seen.md) |                                           |         |
| received_at   | timestamp with time zone | now()   | false    |                                                               |                                           |         |
| link_code     | text                     |         | false    |                                                               | [next.tracked_link](next.tracked_link.md) |         |
| post_id       | uuid                     |         | false    |                                                               | [next.tracked_link](next.tracked_link.md) |         |
| offer         | text                     |         | false    |                                                               | [next.tracked_link](next.tracked_link.md) |         |
| name          | text                     |         | false    |                                                               |                                           |         |
| email         | email_address            |         | true     |                                                               |                                           |         |
| phone         | phone_number             |         | true     |                                                               |                                           |         |
| practice_name | text                     |         | true     |                                                               |                                           |         |
| city          | text                     |         | true     |                                                               |                                           |         |
| timing        | text                     |         | true     |                                                               |                                           |         |
| note          | text                     |         | true     |                                                               |                                           |         |
| outcome       | text                     |         | false    |                                                               |                                           |         |
| party_id      | uuid                     |         | true     |                                                               | [next.party](next.party.md)               |         |

## Viewpoints

| Name                                              | Definition                                                                  |
| ------------------------------------------------- | --------------------------------------------------------------------------- |
| [Marketing review](viewpoint-marketing-review.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                  | Type        | Definition                                                              |
| ------------------------------------- | ----------- | ----------------------------------------------------------------------- |
| marketing_inquiry_pkey                | PRIMARY KEY | PRIMARY KEY (id)                                                        |
| marketing_inquiry_link_for_post       | FOREIGN KEY | FOREIGN KEY (link_code, post_id) REFERENCES tracked_link(code, post_id) |
| marketing_inquiry_link_for_offer      | FOREIGN KEY | FOREIGN KEY (link_code, offer) REFERENCES tracked_link(code, offer)     |
| marketing_inquiry_party_id_fkey       | FOREIGN KEY | FOREIGN KEY (party_id) REFERENCES party(id)                             |
| marketing_inquiry_reachable           | CHECK       | CHECK ((num_nonnulls(email, phone) >= 1))                               |
| marketing_inquiry_outcome_names_party | CHECK       | CHECK (((outcome = 'needs_review'::text) = (party_id IS NULL)))         |
