# Lead Management System — Batch 1

Engineering drawing for [#2705](https://github.com/DoctorCRE/doctorcre-engine/issues/2705): modernizing the brokerage's healthcare lead reservoir, weekly provider capture, play-based Leads Hub, dedicated lead profile pages, embedded SOPs, walk-in cold-call routing, and staggered daily email outreach from the partner's CARR Outlook mailbox.

## Scope of Batch 1 (Monday live launch)

1. **Preserve and activate the existing reservoir.** Keep all ~9,938 copied rows in `next.candidate` (including 8,649 with emails and 278 CoStar lease-event rows) separate from the ~407 worked leads in `next.party_role`. A `party` row is still minted only on human promotion/claim.
2. **Wave 1 live capture & verification (`studio/lead-radar/`).** Automate weekly CMS NPPES public provider capture (covering both Florida Panhandle and South Alabama so South Alabama is no longer starved), add a structured CoStar/MLS lease-event CSV importer, and add a pluggable email verification gate (local RFC syntax + DNS MX + disposable/role-address checks out of the box, plus an optional HTTP verification provider adapter via environment key).
3. **Play-based Leads Hub & dedicated Lead Profile page (`app/`).** Expand Leads into a five-tab workspace (**Categories · Board · Campaigns · SOPs · Sources**) without disturbing the existing no-scroll five-lane Kanban board:
   - **Categories** mirrors the Clients tile directory with top-level Play Tiles (**All Prospects · Lease Renewals <24 mo · Associate Doctors → nested Vertical Sub-Tiles · Startups & Pre-Entity · Additional Location & Expansion · Relocating Doctors · Practice Transitions & Exits**).
   - **Walk-In Cold-Call Routing:** Lease renewal candidates without email automatically enter the Walk-In queue (in-person office visits to meet front-desk staff and office managers) rather than cold phone calling.
   - **Dedicated Lead Profile (`/leads/:id`):** Full touch history, outreach/walk-in log, bio, contact & email verification status, sourcing provenance, and nearby Territory Radar signals.
   - **Embedded SOPs:** Interactive 5-Minute Inbound Speed-to-Lead decision tree, offer scripts, compliance rules, and Walk-In cold-call playbook visible right inside Leads.
4. **Play-specific nurture campaigns & staggered Outlook outreach (`engine/` + `studio/mail/`).** Editable multi-touch plain-text sequences per play, one-tap weekly batch approval, randomized 5–10 emails/day business-hours staggering via the existing Studio AppleScript Outlook outbox (`studio/mail/outbox.py`), mandatory `POST /jobs/mail-contact-policy` do-not-contact check, global **Pause All Outbound** kill switch, and automatic sequence halt on reply or bounce detected by `outlook-intake`.

## Out of scope for Batch 1 (Batch 2 follow-up)

- Automated quarterly CMS PECOS + Florida DOH licensure adapters and multi-signal corroboration engine.
- Ask Doc read tool over the 10k reservoir.
- Wave 2 sources (FL DBPR veterinary, Alabama licensing boards, FL Sunbiz SFTP, county tax rolls, DSO earn-out dating).
- Secondary outreach domains (only needed if volume scales above ~15–20 cold emails/day per partner mailbox).

## Drawing map

- [Owner blueprint](index.html) — plain-language visual overview and decisions.
- [Flows](flows.md) — steps `LM-1`..`LM-18`, wire shapes, saved fields, and access boundaries.
- [Current state](current-state.md) — keep-or-drop inventory and base probes at `03265a063dda169bee6dfad46c1052c5a6550c01`.
- [Decisions](decisions.md) — settled product and engineering rulings.
- [Questions](questions.md) — open rulings with recommended answers.
- [Glossary](glossary.md) — brokerage and system terms.
- [Verification](verification.md) — synthetic replay scenario and acceptance checks.
- [Build plan](plan.json) — three non-overlapping build lanes (`engine-core`, `studio-collectors`, `app-hub`).
