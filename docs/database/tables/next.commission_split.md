# next.commission_split

## Description

<details>
<summary><strong>Table Definition</strong></summary>

```sql
CREATE VIEW commission_split AS (
 WITH closed AS (
         SELECT commission_closed_deal.deal_id,
            commission_closed_deal.owner_user_id,
            commission_closed_deal.gross,
            commission_closed_deal.number,
            COALESCE(sum(commission_closed_deal.gross) OVER (PARTITION BY commission_closed_deal.owner_user_id ORDER BY commission_closed_deal.number ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), (0)::numeric) AS prior_volume
           FROM commission_closed_deal
        ), volume AS (
         SELECT closed.owner_user_id,
            count(*) AS closed_count,
            sum(closed.gross) AS total
           FROM closed
          GROUP BY closed.owner_user_id
        ), rates AS (
         SELECT m.deal_id,
            d.owner_user_id,
            ladder.partner_user_id,
            b.brokerage_party_id,
            COALESCE(m.closing_share, ladder.closing_share) AS closing_share,
                CASE
                    WHEN (b.brokerage_party_id IS NULL) THEN (1)::numeric
                    ELSE COALESCE(m.agent_share, b.agent_share)
                END AS agent_share,
            COALESCE(( SELECT sum(commission_share.share) AS sum
                   FROM commission_share
                  WHERE (commission_share.deal_id = m.deal_id)), (0)::numeric) AS outside
           FROM (((((commission m
             JOIN deal d ON ((d.id = m.deal_id)))
             LEFT JOIN closed ON ((closed.deal_id = m.deal_id)))
             LEFT JOIN volume v ON ((v.owner_user_id = d.owner_user_id)))
             JOIN LATERAL ( SELECT commission_tier.partner_user_id,
                    commission_tier.closing_share
                   FROM commission_tier
                  WHERE ((commission_tier.user_id = d.owner_user_id) AND (commission_tier.from_deal <= COALESCE(closed.number, (v.closed_count + 1), (1)::bigint)))
                  ORDER BY commission_tier.from_deal DESC
                 LIMIT 1) ladder ON (true))
             LEFT JOIN LATERAL ( SELECT brokerage_split_tier.brokerage_party_id,
                    brokerage_split_tier.agent_share
                   FROM brokerage_split_tier
                  WHERE ((brokerage_split_tier.user_id = d.owner_user_id) AND (brokerage_split_tier.from_volume <= COALESCE(closed.prior_volume, v.total, (0)::numeric)))
                  ORDER BY brokerage_split_tier.from_volume DESC
                 LIMIT 1) b ON (true))
        ), users AS (
         SELECT rates.deal_id,
            rates.owner_user_id,
            rates.partner_user_id,
            rates.brokerage_party_id,
            rates.closing_share,
            rates.agent_share,
            rates.outside,
                CASE
                    WHEN (rates.outside <= rates.closing_share) THEN (rates.closing_share - rates.outside)
                    ELSE NULL::numeric
                END AS remainder,
                CASE
                    WHEN (rates.outside <= rates.closing_share) THEN ((1)::numeric - rates.closing_share)
                    ELSE NULL::numeric
                END AS partner_share
           FROM rates
        ), parts AS (
         SELECT s.deal_id,
            s.party_id,
            s.kind,
            s.share,
            0 AS part,
            s.id
           FROM (commission_share s
             JOIN users u ON ((u.deal_id = s.deal_id)))
        UNION ALL
         SELECT users.deal_id,
            users.owner_user_id,
            'closing_user'::text,
            (users.remainder * users.agent_share),
            1,
            NULL::uuid
           FROM users
        UNION ALL
         SELECT users.deal_id,
            users.partner_user_id,
            'partner'::text,
            users.partner_share,
            2,
            NULL::uuid
           FROM users
        UNION ALL
         SELECT users.deal_id,
            users.brokerage_party_id,
            'closing_brokerage'::text,
            (users.remainder * ((1)::numeric - users.agent_share)),
            3,
            NULL::uuid
           FROM users
          WHERE (users.brokerage_party_id IS NOT NULL)
        ), running AS (
         SELECT p.deal_id,
            p.party_id,
            p.kind,
            p.share,
            p.part,
            p.id,
            COALESCE(m.gross, m.expected) AS basis,
            sum(p.share) OVER (PARTITION BY p.deal_id ORDER BY p.part, p.id) AS cumulative
           FROM (parts p
             JOIN commission m USING (deal_id))
        )
 SELECT deal_id,
    party_id,
    kind,
    share,
    (round((basis * cumulative), 2) - round((basis * (cumulative - share)), 2)) AS amount
   FROM running
)
```

</details>

## Columns

| Name     | Type    | Default | Nullable | Children | Parents | Comment |
| -------- | ------- | ------- | -------- | -------- | ------- | ------- |
| amount   | numeric |         | true     |          |         |         |
| deal_id  | uuid    |         | true     |          |         |         |
| kind     | text    |         | true     |          |         |         |
| party_id | uuid    |         | true     |          |         |         |
| share    | numeric |         | true     |          |         |         |

## Referenced Tables

| Name                                                          | Columns | Comment | Type       |
| ------------------------------------------------------------- | ------- | ------- | ---------- |
| [next.commission_closed_deal](next.commission_closed_deal.md) | 4       |         | VIEW       |
| [next.commission_share](next.commission_share.md)             | 10      |         | BASE TABLE |
| [next.commission](next.commission.md)                         | 10      |         | BASE TABLE |
| [next.deal](next.deal.md)                                     | 20      |         | BASE TABLE |
| [volume](volume.md)                                           | 0       |         |            |
| [LATERAL](LATERAL.md)                                         | 0       |         |            |
| [next.commission_tier](next.commission_tier.md)               | 8       |         | BASE TABLE |
| [next.brokerage_split_tier](next.brokerage_split_tier.md)     | 10      |         | BASE TABLE |
| [rates](rates.md)                                             | 0       |         |            |
| [users](users.md)                                             | 0       |         |            |
| [parts](parts.md)                                             | 0       |         |            |
| [running](running.md)                                         | 0       |         |            |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
