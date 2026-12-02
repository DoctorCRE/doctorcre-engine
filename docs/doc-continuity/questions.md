# Owner decisions still open

These decisions affect the checked drawing. The coordinator records the owner's ruling and updates the drawing before dispatching an affected slice.

## Q1. Return to a Mac after backup

**MC-5, MC-12. Open.** At the pin both runners receive fresh history. Suppose Claude answers turn 1, backup answers turn 2, and Claude claims turn 3. The Batch 2A brief describes provider switches as fresh. R2 describes a compatible Mac session resuming from turn 1 with turn 2 as its delta.

Choose fresh on every provider change, or allow a backup-only gap when the prior Mac pointer still passes all checks. Fresh follows the brief and is easier to predict. Delta after backup avoids retransmitting the branch window. The drawing recommends fresh on every provider change unless the owner approves the backup-only exception. In either case the backup does not write the Mac cursor.

## Q2. ProviderThread row for backup

**MC-2, MC-12. Open.** The brief lists `backup_anthropic` in ProviderThread. R2 uses Anthropic Messages without a native ID or resume operation. For a conversation first answered by backup, a metadata-only row can record its last accepted turn with null native ID and Link hash. Alternatively, use `doc_turn.answered_by` for attribution and keep ProviderThread rows only for native sessions. The former follows the per-provider table shape and adds redundant provenance. Prefer the latter unless backup metadata has a consumer. Neither option permits backup resume.

## Q3. Native session expiry and eviction metadata

**MC-2, MC-3, MC-10. Open.** The pin starts Mac chat runs without persistence. Expiry is required in the target, but the brief and R2 give no Mac TTL duration or renewal rule. For example, if a partner returns the next morning, a fixed expiry from creation and a sliding inactivity expiry can select different modes. Choose the duration, which successful event starts or extends it, and whether `stale_reason` survives non-security invalidation. Prefer a sliding expiry renewed only after accepted completion. On access loss, remove the pointer immediately as directed by R2. Local native-file retention or deletion needs a separate decision if required.

## Q4. Revocation after claim dispatch

**MC-3, MC-9, MC-10. Open.** The brief requires live checks at claim time. A mailbox can be revoked after the Mac receives a warm claim and before the answer is streamed or saved. Requirement A is a claim-time guarantee and existing lease-scoped tool checks. Requirement B also rechecks authorization at release, progress, and completion, with a defined refusal and client behavior. Rechecks reduce exposure in that window and add reads on the streaming path. They cannot retract bytes already sent. The drawing specifies A per the brief. If the owner expects protection past dispatch, settle B's checks, timing, and refusal before building.

## Q5. Working-state schema and retention priority

**MC-4, MC-9, MC-10. Open.** The brief names four groups. R2 specifies eight recent entities, an active deal, six knowledge pins, and template draft state. It does not define how to capture hypotheses or verified facts as structured fields. For example, a draft can carry several unresolved slots alongside six knowledge pins when the 2 KiB cap is reached.

Confirm the strict group shapes, exact source identities and revision markers, the value allowlist for machine-readable choices, and which items to omit at the byte cap. Prefer ID-backed hypotheses and facts from existing structured evidence. Preserve the active entity and pending decision keys first, then keep newest verified refs and drop oldest optional entries. Free-form extraction or an extra model call would change R2's deterministic contract. This answer also fixes the exact freshness comparison for each allowed source kind.
