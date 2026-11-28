# Follow a client to a deal and its knowledge

This example is made up. A dentist is a client with a lease deal at one property in the fictional Pinehaven metro. The lines show how to find related records; the column named on each line belongs to the table named in that label. Some links are optional, so an actual record may not have every branch shown.

```mermaid
flowchart TD
    P["Dentist: person (party)"] -->|"party_role.party_id"| R["Client role (party_role)"]
    R -->|"client_vertical.party_id, role"| V["Practice record (client_vertical)"]
    R -->|"deal_party.party_id, client_role"| DP["Client on deal (deal_party)"]
    DP -->|"deal_party.deal_id"| D["Lease deal (deal)"]
    D -->|"deal_property.deal_id"| DP2["Deal property (deal_property)"]
    DP2 -->|"deal_property.property_id"| B["Property"]
    D -->|"deal.market_id"| M["Pinehaven market (market)"]
    B -->|"property.county_fips = market_county.county_fips"| MC["Market county (market_county)"]
    MC -->|"market_county.market_id"| M
    M -->|"deal.market_id"| OD["Other deals in market"]
    OD -->|"deal_party.deal_id"| OP["Deal participants (deal_party)"]
    OP -->|"deal_party.party_id"| PARTY["Listing agents and other parties"]
    M -->|"market_county.market_id"| ALLC["All counties in market"]
    ALLC -->|"market_county.county_fips = property.county_fips"| MP["Properties in market"]
    MP -->|"offer.property_id"| OF["Offer round and rent"]
    M -.->|"knowledge_scope.market_id"| MS["Market observation scope"]
    D -.->|"deal.market_id, market_city"| TOWN["Town in the market (market_city)"]
    DP2 -.->|"property_market_city.property_id"| TC["Verified property town"]
    TC -.->|"property_market_city.market_id, city"| TOWN
    TOWN -.->|"knowledge_scope.market_id, market_city"| TS["Town observation scope"]
    TS -.->|"knowledge_scope.item_id, version"| OBS
    MS -.->|"knowledge_scope.item_id, version"| OBS["Current approved observation revision"]
    OBS -.->|"knowledge_revision.item_id"| OI["Knowledge item: kind = market_observation"]
    DP2 -->|"lease.deal_id, property_id"| L["Lease"]
    D -->|"document.deal_id"| DOC["Document"]
    D -->|"activity_about.deal_id"| AA["Activity link (activity_about)"]
    AA -->|"activity_about.activity_id"| A["Activity"]
    V -.->|"client_vertical.practice_type = knowledge_scope.practice_type"| S["Applicable scope (knowledge_scope)"]
    R -.->|"party_role.practice_stage = knowledge_scope.practice_stage"| S
    D -.->|"deal.kind = knowledge_scope.deal_kind"| S
    D -.->|"deal.kind = workflow.deal_kind"| W["Deal workflow"]
    W -.->|"workflow.id = knowledge_revision.item_id"| WR["Current approved workflow revision"]
    WR -.->|"playbook_step.workflow_id, version = knowledge_revision.item_id, version"| PS["Ordered step (playbook_step)"]
    PS -.->|"playbook_step.todo_key = todo.key"| T["To-do (todo)"]
    D -.->|"deal_todo_progress.deal_id"| PR["Deal progress (deal_todo_progress)"]
    T -.->|"deal_todo_progress.todo_key"| PR
    S -.->|"knowledge_scope.item_id, version"| KR["Current approved playbook or guidance revision"]
    KR -.->|"knowledge_revision.item_id"| KI["Knowledge item"]
    KR -.->|"knowledge_source.item_id, version"| KS["Source (knowledge_source)"]
    KS -.->|"knowledge_source.deal_id"| CD["Cited deal"]
    KS -.->|"knowledge_source.document_id"| CDoc["Cited document"]
    KS -.->|"knowledge_source.activity_id"| CA["Cited activity"]
```

The example property’s county matches a county of the same market named by the deal. A deal can name its market before a property is chosen. Market rents come from offer rounds at properties in that market, whether or not those deals name the market. The participant role identifies the part each party played; not every deal has a listing agent.

For each item, live reads choose the highest approved or retirement version effective on the business day. A retirement or expired term contributes no live guidance; an older revision does not return. Drafts, proposals and superseded revisions do not supply the steps or guidance shown. The dentist’s practice type and lease deal can match approved guidance when all selectors on its scope match. Sources can cite records from another deal.

Solid lines are built. Dotted lines are proposals in the [knowledge drawing](../knowledge/tables.md) and [connection inventory](connections.md). A matching value is a selection, not a direct foreign key between the two records. Workflow selection also considers renewal and fallback rules. A scope can have several selectors; all named selectors on a row must match. General guidance can have no scope. Missing traits do not match named selectors. See [what people and jobs read](../knowledge/reads.md#open-the-deal-workflow).

| Hop                                                                                                                                 | Status and source                                                                                                                                                                                               |
| ----------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Person to client role and practice record                                                                                           | Built. [People](tables/viewpoint-people.md) and [clients](tables/viewpoint-clients.md).                                                                                                                         |
| Client role to deal through deal party                                                                                              | Built. [Deals](tables/viewpoint-deals.md).                                                                                                                                                                      |
| Deal to property, lease, document and activity                                                                                      | Built. [Property](tables/viewpoint-property.md), [leases](tables/viewpoint-leases.md), [deals](tables/viewpoint-deals.md) and [activity](tables/viewpoint-activity.md).                                         |
| Deal to market; property to market by county                                                                                        | Built. [Markets and territories](../new-database.md#markets-and-territories) and [territory view](../../schema/next.sql).                                                                                       |
| Market to other deals and their participants                                                                                        | Built. [Deals](tables/viewpoint-deals.md).                                                                                                                                                                      |
| Property in market to offer rounds and their rents                                                                                  | Built. [Rents and expenses](../new-database.md#markets-and-territories) and [offer](tables/next.offer.md).                                                                                                      |
| Market to scoped market observations                                                                                                | Drawn in #1520, not built yet. [Practice traits and knowledge](../knowledge/tables.md#practice-traits-and-knowledge).                                                                                           |
| Practice counts by vertical and demographic measures; knowledge scoped to a town inside a market; an everything-about-a-market read | Proposed in the [connection inventory](connections.md).                                                                                                                                                         |
| Practice type, practice stage and deal kind to scope; deal kind to workflow                                                         | Drawn in #1520, not built yet. [Practice traits and knowledge](../knowledge/tables.md#practice-traits-and-knowledge) and [workflows](../knowledge/tables.md#workflows-and-progress).                            |
| Workflow to steps and to-dos; deal and to-do to progress                                                                            | Drawn in #1520, not built yet. [Workflows and progress](../knowledge/tables.md#workflows-and-progress). Today's checklist already uses deal evidence, but these tables are proposed.                            |
| Scope to revision and item; revision to sources and cited records                                                                   | Drawn in #1520, not built yet. [Practice traits and knowledge](../knowledge/tables.md#practice-traits-and-knowledge). A source cites exactly one locator or record, so the three source lines are alternatives. |
