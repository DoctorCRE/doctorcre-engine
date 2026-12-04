# next.deal_state

Board, detail and attention share this view. A previous system could record the deal’s phase without recording the move. That establishes a board position and leaves the entry date unknown.

The board reads phase events alongside current state so it can show history and automatic move receipts from the same phase scan.

[Deals](viewpoint-deals.md), [Executable definition](../../../schema/add-deal-state-and-step-evidence.sql).
