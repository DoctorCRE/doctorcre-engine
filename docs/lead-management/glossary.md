# Glossary

| Term | Meaning |
| --- | --- |
| **Reservoir** | The ~10,000 unpromoted healthcare providers and practices stored in `next.candidate`. Stays separate from active CRM parties so cadence, search, and the Leads board stay crisp. |
| **Worked Lead** | A promoted prospect holding a `lead` role in `next.party_role` on the five-lane Leads Kanban board (`New`, `Qualified`, `Outreach active`, `Engaged`, `Opportunity`) or in `Nurture`. |
| **Play (Lead Category)** | The brokerage real-estate trigger that defines how we approach a prospect: Lease Renewal (<24 mo), Associate Doctor (breakout window), Startup / Pre-Entity, Additional Location / Expansion, Relocating Doctor (out-of-state to territory), or Practice Transition / Exit. |
| **Vertical** | The clinical specialty nested inside Associate Doctors and filterable across every play: Dental, Medical (MD/DO), APRN/NP, Optometry, Chiropractic, Physical/Occupational Therapy, Behavioral Health, Podiatry, and Veterinary. |
| **Walk-In Cold Call** | In CARR vocabulary, a cold call is an in-person office visit to introduce yourself to front-desk staff and the office manager (often 1–2 visits before meeting the doctor) — never cold-phoning a clinic desk. Lease renewal leads without an email route here automatically. |
| **Claim / Promote** | The human decision that moves a reservoir candidate into `next.party` + `next.party_role` (`role = 'lead'`) with provenance and lease-window estimate preserved. No background job ever auto-promotes. |
| **Email Verification State** | Whether a candidate's email address is safe to send to: `unverified`, `mx_ok` (syntax + live MX + non-disposable + non-role), `verified` (confirmed by external SMTP/API provider), `role_address`, or `invalid`. |
| **Nurture Sequence** | A play-specific, multi-touch plain-text email cadence (typically 3–4 touches over 18–25 days) anchored on a no-cost diagnostic offer (Lease Math Review, Timeline Audit, Own-vs-Lease Model, or Startup Budget). |
| **Batch Approval** | One-tap partner sign-off on a weekly enrollment batch (e.g., 25–50 verified prospects) that schedules staggered sends (5–10/day) through the partner's Outlook mailbox. |
| **Reply Auto-Stop** | Automatic cancellation of all remaining scheduled outreach touches the instant inbound mail intake detects a human reply, opt-out, or bounce/NDR from the recipient. |
| **Speed-to-Lead SOP** | The 5-minute inbound response decision tree, scripts, and legal compliance limits (FL Stat. 501.059 / TCPA) for prospects who actively submit a web inquiry or request a callback. |
| **Kill Switch** | One-click **Pause All Outbound** switch in Leads → Campaigns that immediately halts all pending Outlook outreach dispatches without losing enrollment state. |
