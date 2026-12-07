# next.marketing_inquiry_seen

## Columns

| Name            | Type                     | Default | Nullable | Children | Parents                                             | Comment |
| --------------- | ------------------------ | ------- | -------- | -------- | --------------------------------------------------- | ------- |
| inquiry_id      | uuid                     |         | false    |          | [next.marketing_inquiry](next.marketing_inquiry.md) |         |
| seen_by_user_id | uuid                     |         | false    |          | [next.app_user](next.app_user.md)                   |         |
| seen_at         | timestamp with time zone | now()   | false    |          |                                                     |         |

## Viewpoints

| Name                                              | Definition                                                                  |
| ------------------------------------------------- | --------------------------------------------------------------------------- |
| [Marketing review](viewpoint-marketing-review.md) | Tables in this area and their foreign keys, including links to other areas. |

## Constraints

| Name                                     | Type        | Definition                                                |
| ---------------------------------------- | ----------- | --------------------------------------------------------- |
| marketing_inquiry_seen_pkey              | PRIMARY KEY | PRIMARY KEY (inquiry_id)                                  |
| marketing_inquiry_seen_inquiry_id_fkey   | FOREIGN KEY | FOREIGN KEY (inquiry_id) REFERENCES marketing_inquiry(id) |
| marketing_inquiry_seen_seen_by_user_fkey | FOREIGN KEY | FOREIGN KEY (seen_by_user_id) REFERENCES app_user(id)     |
