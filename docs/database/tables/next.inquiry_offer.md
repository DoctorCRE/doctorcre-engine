# next.inquiry_offer

## Columns

| Name   | Type    | Default | Nullable | Children                                  | Parents | Comment |
| ------ | ------- | ------- | -------- | ----------------------------------------- | ------- | ------- |
| slug   | text    |         | false    | [next.tracked_link](next.tracked_link.md) |         |         |
| label  | text    |         | false    |                                           |         |         |
| ask    | text    |         | false    |                                           |         |         |
| active | boolean | true    | false    |                                           |         |         |

## Viewpoints

| Name                                              | Definition                                                                  |
| ------------------------------------------------- | --------------------------------------------------------------------------- |
| [Marketing review](viewpoint-marketing-review.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                    | Type        | Definition         |
| ----------------------- | ----------- | ------------------ |
| inquiry_offer_pkey      | PRIMARY KEY | PRIMARY KEY (slug) |
| inquiry_offer_label_key | UNIQUE      | UNIQUE (label)     |
