# Decisions

Rulings this drawing carries. Earlier marketing rulings stay in [the Phase 1 decisions](../marketing-engine/decisions.md) and [the system decision log](../decisions.md).

| # | Ruling | Source | Drawing ref |
| --- | --- | --- | --- |
| 1 | Marketing opens in **Mine**; **All partners** is a read-only snapshot; the choice travels in `?partner=`. | Live at the pin (#2132), kept | MU-1 |
| 2 | Build on the live per-partner foundation with zero new database migrations; prefer Engine reads and App work. | Batch brief #2134 | All |
| 3 | No partner name is written in App code; every label comes from the Engine's partner list, for any number of partners. | Batch brief #2134 | MU-4 |
| 4 | A partner's LinkedIn sync notice reaches only that partner's **Mine**; **All partners** names every partner's sync state. | Batch brief #2134 | MU-3 |
| 5 | Template previews are served with `default-src 'none'; style-src 'unsafe-inline'; img-src data:` and `nosniff`, and drawn only in `<iframe sandbox="">`. | Batch brief #2134 | MU-11, MU-12 |
| 6 | A partner's voice guide is shown only to that partner and only in **Mine**. | Batch brief #2134; knowledge row security | MU-13, MU-14 |
| 7 | Scorecard averages always show the real idea and template names. | Batch brief #2134 | MU-13, MU-14 |
| 8 | The screen keeps holding no marketing rule; rest dates and freshness are read from the Engine and shown, never enforced, by the App. | Phase 1 screen brief, kept | MU-10, MU-12 |
| 9 | Queue defaults to **Calendar**; **List** stays as the fast triage view. | Designer, this drawing | MU-5 |
| 10 | Q1–Q4 follow the recommendations in [questions](questions.md) unless the owner overrules them at approval. | Designer, this drawing | MU-3, MU-4, MU-10, MU-14 |
| 11 | In **Mine** (MU-2), all three status-strip cells (Awaiting your approval, Next auto-publish, Posting coverage) include shared company accounts visible in **Mine** (everything where `can_review` is true — self plus shared company accounts) so the top status strip matches the **Mine** queue below; `teamSnapshot` (MU-4) still breaks out self, partners, and companies on separate rows. | Owner ruling on #2134 (`issuecomment-7419036682`) | MU-2, MU-4 |
