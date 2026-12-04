# Research attention model

Attention and finding kind are independent. Filtering current evidence does not validate the underlying research. Zero matches preserve the lead's existing guidance, and evidence from a different lead or an obsolete session stays out of the current panel.

The model starts with recorded research for one authorized lead. It allows two lead IDs and two session epochs, with an independent choice of attention and finding kind. Read observations track the requests added by each event, so work already pending is outside that count. Missing research, network ordering, loading screens, producer correctness and individual evidence values are outside the abstraction.

Regenerate in a scratch directory with the [adjacent chart](../research-attention.mmd), the refined [TLA+ model](ResearchAttention.tla) and its [configuration](ResearchAttention.cfg). Keep the refined model alongside the chart when generating from Mermaid.
