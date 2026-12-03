# Real data and workflow progress on active deals

Time-Warp 1 covers [#2030](https://github.com/DoctorCRE/doctorcre-engine/issues/2030). The pinned base is `a2e581a36055f8785d79030b76e4b2372a37b8b8` from `origin/main`.

- Reconcile workflow decisions, dated ordinary actions, links, files, lease terms, deadlines, payment facts, space needs and tours for scoped Local and National deals.
- Preserve partner decisions and edits. Rehearse the exact evidence, candidate changes and unresolved cases before the production decision.
- Check the existing Deal Detail, National Accounts, Leases, Invoices, Tours and Home projections with the same saved records.

| Page                              | Contents                                                                                                        |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| [Standalone drawing](index.html)  | Five interactive diagrams with pan, zoom and Fit. The Mermaid sources and rendered SVGs are in [views](views/). |
| [Flows](flows.md)                 | Scope, evidence, stored fields, refusals, writes and read contracts.                                            |
| [Current state](current-state.md) | Keep-or-drop table, mounted routes and pinned source probe runner.                                              |
| [Slices](slices.md)               | Proposed batch units and their acceptance checks.                                                               |
| [Lanes](lanes.md)                 | Exclusive file ownership and integration order.                                                                 |
| [Questions](questions.md)         | Questions presented for Gate 1 approval.                                                                        |
| [Decisions](decisions.md)         | Governing decisions and rules from the existing system.                                                         |
| [Glossary](glossary.md)           | Deal, workflow and reconciliation terms.                                                                        |
| [Verification](verification.md)   | Synthetic walkthrough and paired readback assertions.                                                           |

## Gate 1 Proof

| Field                      | State                                                                                                           |
| -------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Drawing branch             | `2030-deal-data-hydration-gate1`                                                                                |
| `approved_drawing_sha`     | `08e3aec934d69ad33da0674fbface37138cb6144`                                                                      |
| `human_approval_ref`       | [Owner approval, 2026-12-03](https://github.com/DoctorCRE/doctorcre-engine/issues/2030#issuecomment-7385647168) |
| `projection_passed`        | Yes. 36 of 36 pinned source probes passed.                                                                      |
| `negative_controls_3_of_3` | Yes. Inverted expectation, missing fence and dropped row each produced the expected failure and exit 1.         |
| `keep_or_drop_approved`    | Yes, 2026-12-03.                                                                                                |
| Execution runner           | Option B, Coordinator lanes.                                                                                    |

```text
PASS a2e581a36055f8785d79030b76e4b2372a37b8b8: 36/36 source probes
inverted (exit 1)
FAIL WF-BASE: expected present, found absent
missing-fence (exit 1)
FAIL probe fence: expected one closed text fence
dropped-row (exit 1)
FAIL ordered probe IDs
```

The five diagrams were rendered with `@mermaid-js/mermaid-cli@11.4.2` using ELK, SVG text labels and linear connectors. Foreman's renderer reported `SVG overlap check passed for 5 diagrams.` The finished SVGs independently passed the geometry check.

| Diagram               | Overlaps | Connector crossings of nodes or labels | Crossings between connectors |
| --------------------- | -------: | -------------------------------------: | ---------------------------: |
| Overview              |        0 |                                      0 |                            0 |
| Workflow and plan     |        0 |                                      0 |                            0 |
| Dated next steps      |        0 |                                      0 |                            0 |
| Linked records        |        0 |                                      0 |                            0 |
| Rehearsal and release |        0 |                                      0 |                            0 |

- The standalone page loaded each local SVG and passed navigation, keyboard and pointer pan, zoom and Fit checks at 390 px and 1280 px in light and dark modes.
- Biome 2.6.8 `ci docs/deal-data-hydration` exited 0 with zero errors. Its advisory SVG specificity warnings are from generated Mermaid CSS. The run used the installed binary from another checkout.
- The repository's private-name corpus scan, contact and credential pattern checks, and a review of the packet found zero private names, contact details, addresses, live IDs, deal titles, vendor names or secrets. All examples are synthetic.

Gate 1 covers the drawing and pinned source inventory. Behavioral verification and production-copy rehearsal belong to the subsequent build. The owner approved the committed drawing, the keep-or-drop table and the Coordinator lanes on 2026-12-03.

## Run the importer

Use the checked build from the repository root. Put the reviewed JSON manifest, diff, authorization and committed outcome in restricted storage. The manifest names the read-only evidence export in `sourceSnapshot`, the Next endpoint and database as `host:port/database` in `destination`, the Central day in `businessDate`, the reviewed Next UUIDs in `deals` and the exact typed source evidence in `facts`. The runner pins the manifest bytes and Git revision. An unresolved vacancy needs review of the exact business slot before an insert.

Set `DEAL_HYDRATION_DATABASE_URL` to a direct PostgreSQL connection for the authorized migration login. The run holds its advisory lock on one session. To verify filed objects, supply read-only R2 credentials and the mapped bucket via `R2_ACCOUNT_ID`, `R2_BUCKET`, `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`. The runner reads the object and verifies the hash, size and media type. Its report and outcome files are created with owner-only permissions. The shell output contains counts and the report digest.

```sh
node scripts/deal-data-hydration.ts preview MANIFEST REPORT
node scripts/deal-data-hydration.ts apply MANIFEST REPORT OUTCOME AUTHORIZATION
```

The authorization contains `reportDigest`, the approval reference in `approval` and `environment` of `rehearsal` or `production`. Production also requires `restorePoint` and `quietWindow` references under Q06. Inspect the private committed outcome before resuming writers. Run the same approved diff again to recover a committed transaction whose report was interrupted. Use fresh review for any stale or refused deal.
