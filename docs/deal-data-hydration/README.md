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
| [Questions](questions.md)         | Pending owner decisions and the Gate 1 runner choice.                                                           |
| [Decisions](decisions.md)         | Governing decisions and rules from the existing system.                                                         |
| [Glossary](glossary.md)           | Deal, workflow and reconciliation terms.                                                                        |
| [Verification](verification.md)   | Synthetic walkthrough and paired readback assertions.                                                           |

## Gate 1 Proof

| Field                      | State                                                                                                   |
| -------------------------- | ------------------------------------------------------------------------------------------------------- |
| Drawing branch             | `2030-deal-data-hydration-gate1`                                                                        |
| `approved_drawing_sha`     | PENDING OWNER APPROVAL                                                                                  |
| `human_approval_ref`       | PENDING OWNER APPROVAL                                                                                  |
| `projection_passed`        | Yes. 36 of 36 pinned source probes passed.                                                              |
| `negative_controls_3_of_3` | Yes. Inverted expectation, missing fence and dropped row each produced the expected failure and exit 1. |
| `keep_or_drop_approved`    | PENDING OWNER APPROVAL                                                                                  |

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

Gate 1 covers the drawing and pinned source inventory. Behavioral verification and production-copy rehearsal belong to the subsequent build. The coordinator records owner approval of the committed drawing, the keep-or-drop table and runner choice before dispatch.
