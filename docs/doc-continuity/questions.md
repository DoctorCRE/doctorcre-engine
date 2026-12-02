# Owner decisions

The owner approved all recommended defaults Q1–Q5 on 2026-12-02 06:36 CST.

## Q1. Return to a Mac after backup

Use fresh history on every provider change. Backup does not write either Mac cursor.

## Q2. ProviderThread row for backup

Keep ProviderThread rows only for native Mac sessions. Attribute backup answers through `doc_turn.answered_by`.

## Q3. Native session expiry and eviction metadata

Expire a native pointer 24 hours after its last accepted completion. Renew the expiry only on another accepted reusable completion. Delete the pointer immediately on access loss. Local native-file retention or deletion is a separate decision if required.

## Q4. Revocation after claim dispatch

Apply claim-time visibility checks and existing lease-scoped tool checks. This approval does not add authorization checks at release, progress, or completion.

## Q5. Working-state schema and retention priority

Use deterministic ID-backed hypotheses and facts from existing structured evidence. Preserve the active entity and pending decision keys first, then the newest verified refs, and drop oldest optional entries. Do not use free-form extraction or an extra model call.

## Gate 2 resolutions

The owner approved 2A-G1 and 2A-G2 at 2026-12-02 07:04 CST.

- **2A-G1. Working state and freshness.** Keep closed version 1 JSON with all four arrays. Derive refs and choices from structured evidence and compare pins under live access. Preserve the active entity and pending decisions first, then the newest verified refs. Refuse a mandatory core over 2,048 UTF-8 bytes. The field shapes, ordering, and per-kind markers are in [the working-state contract](flows.md#2a-g1-working-state-and-freshness).
- **2A-G2. ProviderThread invalidation.** Delete the row on access loss, uncertainty, TTL expiry, boundary or Link mismatch, and failed native startup. A successful fresh accepted run creates or replaces the row. Live rows keep SQL-null `stale_reason`. Backup turns and provider switches preserve eligible unselected Mac rows.
