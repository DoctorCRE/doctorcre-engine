# Spatial craft, screen consolidation and clean surfaces

Time-Warp 2 covers [#2031](https://github.com/DoctorCRE/doctorcre-engine/issues/2031). The pinned base is `a2e581a36055f8785d79030b76e4b2372a37b8b8` from `origin/main`.

- Status reads as a word or small mark instead of a colored edge. Each shared element has one style, and every corner uses a radius token.
- Every list and board starts its records near the top and fits one computer screen. Empty areas take one line. Desktop above-the-fold data moves from a 20% average toward the 50% Clients table benchmark, with 0px horizontal overflow on desktop and phone.
- Knowledge holds the workflow playbook, Settings holds app status, empty Tours and Documents fold into the deal Overview, and retired Tours and Calls entries leave navigation while every bookmark still lands.

[Design principles](../design-principles.md) · [Deals screen](../screens/deals.md) · [Home screen](../screens/home-inbox.md) · [Knowledge screen](../screens/knowledge.md)

| Page                              | Contents                                                                                                   |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| [Standalone drawing](index.html)  | Owner-facing diagrams with pan, zoom, and Fit. Each SVG sits beside its Mermaid source in [views](views/). |
| [Flows](flows.md)                 | Numbered surface, density, consolidation and journey changes with budgets and preserved behavior.          |
| [Current state](current-state.md) | Keep-or-drop table, measured baseline, and executable base probes.                                         |
| [Slices](slices.md)               | Build slices, exclusive file ownership, dependencies, and acceptance.                                      |
| [Lanes](lanes.md)                 | Build order and file handoffs.                                                                             |
| [Questions](questions.md)         | Nine owner decisions with options and recommendations.                                                     |
| [Decisions](decisions.md)         | Prior owner rulings carried forward.                                                                       |
| [Glossary](glossary.md)           | Layout and density terms.                                                                                  |
| [Verification](verification.md)   | Overflow, density, surface, theme, navigation and journey checks for the build.                            |

## Gate 1 Proof

| Field                      | State                                                                                                                       |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Drawing revision           | `f450975396bc9f4bb0f0099cb272ad76d9c6b612` on `2031-app-spatial-craft-gate1`.                                               |
| `approved_drawing_sha`     | `f450975396bc9f4bb0f0099cb272ad76d9c6b612`                                                                                  |
| `human_approval_ref`       | Owner approval on 2026-12-03 in [#2031](https://github.com/DoctorCRE/doctorcre-engine/issues/2031#issuecomment-7385647622). |
| `projection_passed`        | Yes. All 45 source anchors matched the pinned base.                                                                         |
| `negative_controls_3_of_3` | Yes. Inverted expectation, missing fence, and dropped row all failed with the expected error and exit 1.                    |
| `keep_or_drop_approved`    | Yes, 2026-12-03.                                                                                                            |
| Owner questions            | All nine answered with the recommended Option A ([decisions](decisions.md)).                                                |
| Execution runner           | Option B, coordinator lanes.                                                                                                |

```text
PASS a2e581a36055f8785d79030b76e4b2372a37b8b8: 45/45 source probes
inverted (exit 1)
FAIL D1-LEAD-CONVERT: expected present, found absent
missing-fence (exit 1)
FAIL probe fence: expected one closed text fence
dropped-row (exit 1)
FAIL ordered probe IDs
```

- Rendered five diagrams with `@mermaid-js/mermaid-cli@11.4.2`, `layout: "elk"` and `htmlLabels: false`. Foreman's `docs/graph/blueprint/render.mjs` passed for all five with 0 overlaps. It checks label overlaps and connectors against nodes and labels. A separate sampled check of the rendered connector paths found 0 crossings between connectors across 23 connectors.
- The SVGs have descriptive titles, no `role="graphics-document document"` and no `!important`. Their embedded styles keep only rules that match a drawn element. Labels use plain partner words with no file names, selectors or codes. The standalone drawing uses local SVGs, inline controls, labeled toolbars and canvases, and readable light and dark themes.
- Biome 2.6.8 `ci docs/app-spatial-craft` passed with zero errors and zero warnings. The local run used the installed 2.6.8 binary from another checkout because this worktree has no `node_modules`.
- Privacy grep and review found no partner or client names, records, addresses, emails, phone numbers or secrets. The density figures come from a synthetic-fixture audit and every example is made up.
- Gate 1 verifies the drawing and the pinned source projection. The spatial specs and journey checks are acceptance checks for the later product build.

Gate 1 approval applies to the exact drawing, its keep-or-drop table and the answers to the open questions. Gate 2 requires an independent checker to settle the expected budget numbers and screenshots before the integrated run.
