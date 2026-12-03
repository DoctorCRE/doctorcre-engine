# Ask Doc metrics and reply explanations

Time-Warp B covers [#1889](https://github.com/DoctorCRE/doctorcre-engine/issues/1889), S8 and O4, and [#1890](https://github.com/DoctorCRE/doctorcre-engine/issues/1890), S9 and O5. The pinned base is `550a25b0bb20008539379ac2fc59d28b24c3a2bc` from `origin/main`.

- Doc uses published definitions for approved brokerage counts and fixed deal paths. Earlier citations open the exact publication and revision used, subject to current access.
- **Why Doc acted** travels with the private reply draft proposal and its confirmation. The Engine resolves evidence and access on each read. The App displays the permitted fields. The reply review controls submission.

[Ontology delivery](../ontology/delivery.md#build-slices) · [Doc harness slices](../doc-harness/slices.md#proposed-slices-for-the-ontology) · [Ask Doc screen](../screens/doc.md)

| Page                              | Contents                                                                                                   |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| [Standalone drawing](index.html)  | Owner-facing diagrams with pan, zoom, and Fit. Each SVG sits beside its Mermaid source in [views](views/). |
| [Flows](flows.md)                 | Numbered behavior, stored evidence, access boundaries, and refusals.                                       |
| [Current state](current-state.md) | Keep-or-drop table, mounted entry points, and executable base probes.                                      |
| [Slices](slices.md)               | Issue scope, build ownership, dependencies, and acceptance.                                                |
| [Lanes](lanes.md)                 | Build order and shared file ownership.                                                                     |
| [Questions](questions.md)         | Slice approvals and joint release decision.                                                                |
| [Decisions](decisions.md)         | Prior owner rulings.                                                                                       |
| [Glossary](glossary.md)           | Domain terms.                                                                                              |
| [Verification](verification.md)   | Six paired cases, synthetic walkthrough, and response assertions.                                          |

## Gate 1 Proof

| Field                      | State                                                                                                                                                                                   |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Drawing revision           | `bb02c72875f28f76a6cd9e0fffe8ca66a2ad7481` on `1889-ontology-reasoning-gate1`.                                                                                                          |
| `approved_drawing_sha`     | `bb02c72875f28f76a6cd9e0fffe8ca66a2ad7481`.                                                                                                                                             |
| `human_approval_ref`       | Owner approval dated 2026-12-02, recorded on [#1889](https://github.com/DoctorCRE/doctorcre-engine/issues/1889) and [#1890](https://github.com/DoctorCRE/doctorcre-engine/issues/1890). |
| `projection_passed`        | Yes. All 25 source anchors matched the pinned base.                                                                                                                                     |
| `negative_controls_3_of_3` | Yes. Inverted expectation, missing fence, and dropped row all failed with the expected error and exit 1.                                                                                |
| `keep_or_drop_approved`    | Approved on 2026-12-02 with the drawing.                                                                                                                                                |
| Joint first release        | S8/O4 and S9/O5 each approved on 2026-12-02, including their joint first release under Q15.                                                                                             |

```text
PASS 550a25b0bb20008539379ac2fc59d28b24c3a2bc: 25/25 source probes
inverted (exit 1)
FAIL S8-METRIC: expected present, found absent
missing-fence (exit 1)
FAIL probe fence: expected one closed text fence
dropped-row (exit 1)
FAIL ordered probe IDs
```

- Rendered five diagrams with `@mermaid-js/mermaid-cli@11.4.2`, `layout: "elk"` and `htmlLabels: false`. Foreman's `docs/graph/blueprint/render.mjs` passed for all five. It checks label overlaps and connectors against nodes and labels. The rendered linear connector paths also had zero crossings between connectors.
- The SVGs have descriptive titles. The standalone drawing uses local SVGs, inline controls, and labeled toolbars and canvases.
- Biome 2.6.8 `ci docs/doc-ontology-reasoning` passed with zero errors. The local run used the installed 2.6.8 binary from another checkout because this worktree has no `node_modules`.
- Privacy grep and review found no live names, records, contact details, or secrets. The packet references only synthetic business examples.
- Gate 1 verifies the drawing and the pinned source projection. The behavioral assertions and paired runs are acceptance checks for the later product build.

Gate 1 approval applies to the exact drawing and its keep-or-drop table. Gate 2 requires an independent checker to settle the expected trace before the integrated run.
