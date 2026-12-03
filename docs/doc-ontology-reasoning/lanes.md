# Build order and ownership

One builder owns the batch checkout after Gate 1 approval. The active product-build concurrency cap is one. The coordinator reserves specialist verification and review for later gates.

1. Close the Doc-facing O2/O3 gaps and keep the public read doors stable. Finish the exact-revision schema and access contract with existing read parity.
2. Add the S8 claim consumer, validator, durable pins, and exact citation viewer. Land them in the lane before asking S9 to consume the contract.
3. Handoff of the shared Doc files is serialized inside the lane. Add S9 basis validation, confirmation/replay projection, continuity checks, and App disclosure. S8 and S9 both touch the turn response, answer schema, queue, and chat UI.
4. Integrate with one synthetic walkthrough and then one batch review. Gate 2 settles the independent expected trace before the walkthrough. Gate 3 requires review, fixes, an unaided rerun and explicit merge authorization.

[Exact file ownership and proofs](slices.md) · [Release approval](questions.md)
