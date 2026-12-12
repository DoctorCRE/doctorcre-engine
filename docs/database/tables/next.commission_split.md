# next.commission_split

## Description

<details>
<summary><strong>Table Definition</strong></summary>

```sql
CREATE VIEW commission_split AS (
 WITH closed AS (
         SELECT d.id AS deal_id,
            row_number() OVER (PARTITION BY d.owner_user_id ORDER BY COALESCE(((imported.closed_on)::timestamp without time zone AT TIME ZONE 'America/Chicago'::text), closure.happened_at), d.id) AS number
           FROM (((deal d
             LEFT JOIN imported_deal_board imported ON (((imported.deal_id = d.id) AND (imported.phase = 'invoiced'::text) AND (imported.outcome = 'won'::text) AND (imported.closed_on IS NOT NULL) AND (NOT (EXISTS ( SELECT
                   FROM deal_phase_change
                  WHERE ((deal_phase_change.deal_id = d.id) AND (deal_phase_change.phase <> ALL (ARRAY['closed'::text, 'invoiced'::text])) AND (deal_phase_change.happened_at > COALESCE(imported.phase_at, '-infinity'::timestamp with time zone)))))))))
             LEFT JOIN LATERAL ( SELECT deal_phase_change.happened_at
                   FROM deal_phase_change
                  WHERE ((deal_phase_change.deal_id = d.id) AND (deal_phase_change.phase <> 'closed'::text))
                  ORDER BY deal_phase_change.happened_at DESC
                 LIMIT 1) last_nonclosed ON (true))
             LEFT JOIN LATERAL ( SELECT deal_phase_change.happened_at
                   FROM deal_phase_change
                  WHERE ((deal_phase_change.deal_id = d.id) AND (deal_phase_change.phase = 'closed'::text) AND ((last_nonclosed.happened_at IS NULL) OR (deal_phase_change.happened_at > last_nonclosed.happened_at)))
                  ORDER BY deal_phase_change.happened_at
                 LIMIT 1) closure ON (true))
          WHERE ((imported.closed_on IS NOT NULL) OR (closure.happened_at IS NOT NULL))
        ), users AS (
         SELECT m_1.deal_id,
            d.owner_user_id,
            ladder.partner_user_id,
            COALESCE(m_1.closing_share, ( SELECT t.closing_share
                   FROM commission_tier t
                  WHERE ((t.user_id = d.owner_user_id) AND (t.from_deal <= closed.number))
                  ORDER BY t.from_deal DESC
                 LIMIT 1)) AS closing_share,
            ((1)::numeric - COALESCE(( SELECT sum(commission_share.share) AS sum
                   FROM commission_share
                  WHERE (commission_share.deal_id = m_1.deal_id)), (0)::numeric)) AS left_share
           FROM (((commission m_1
             JOIN deal d ON ((d.id = m_1.deal_id)))
             JOIN LATERAL ( SELECT commission_tier.partner_user_id
                   FROM commission_tier
                  WHERE (commission_tier.user_id = d.owner_user_id)
                 LIMIT 1) ladder ON (true))
             LEFT JOIN closed USING (deal_id))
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
            (users.left_share * users.closing_share),
            1,
            NULL::uuid
           FROM users
        UNION ALL
         SELECT users.deal_id,
            users.partner_user_id,
            'partner'::text,
            (users.left_share * ((1)::numeric - users.closing_share)),
            2,
            NULL::uuid
           FROM users
        )
 SELECT p.deal_id,
    p.party_id,
    p.kind,
    p.share,
    (round((m.gross * sum(p.share) OVER running), 2) - round((m.gross * (sum(p.share) OVER running - p.share)), 2)) AS amount
   FROM (parts p
     JOIN commission m USING (deal_id))
  WINDOW running AS (PARTITION BY p.deal_id ORDER BY p.part, p.id)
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

| Name                                                    | Columns | Comment | Type       |
| ------------------------------------------------------- | ------- | ------- | ---------- |
| [next.deal](next.deal.md)                               | 20      |         | BASE TABLE |
| [LATERAL](LATERAL.md)                                   | 0       |         |            |
| [next.imported_deal_board](next.imported_deal_board.md) | 7       |         | BASE TABLE |
| [next.deal_phase_change](next.deal_phase_change.md)     | 12      |         | BASE TABLE |
| [next.commission_tier](next.commission_tier.md)         | 8       |         | BASE TABLE |
| [next.commission_share](next.commission_share.md)       | 10      |         | BASE TABLE |
| [next.commission](next.commission.md)                   | 9       |         | BASE TABLE |
| [users](users.md)                                       | 0       |         |            |
| [parts](parts.md)                                       | 0       |         |            |

---

> Generated by [tbls](https://github.com/k1LoW/tbls)
