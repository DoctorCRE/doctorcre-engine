# Verification

## Drawing checks

Use the [pinned source inventory](current-state.md#source-inventory) and its three [negative controls](current-state.md#recorded-results). These checks establish the starting contracts and verify that the inventory rejects a false or incomplete projection.

The five source charts are `views/*.mmd`. Foreman rendered them with `@mermaid-js/mermaid-cli@11.4.2`, `layout: "elk"`, and `htmlLabels: false`, using the Foreman Mermaid config and `render.mjs`. The checker reported `SVG overlap check passed for 5 diagrams.` The saved SVGs were also checked for label overlaps, connectors through obstacles, and connector-to-connector crossings. Each count was zero.

The SVGs have titles and intrinsic dimensions. Mermaid's graphics-document role and `!important` declarations were stripped. The standalone [drawing](index.html) uses sibling SVGs and local controls. The standalone render passed at 1280 px and 390 px. All diagrams loaded, and zoom, keyboard pan, and Fit worked with zero JavaScript errors or network requests.

Scoped Biome 2.6.8 CI exited successfully with zero errors. The generated Mermaid CSS reports 125 descending-specificity warnings. This worktree had no dependencies installed. The check used the same repo-installed binary from the primary checkout and the worktree's `biome.json`. The scoped privacy grep found no partner names, real record details, credentials, or local home paths.

## Synthetic cases for the build

Use made-up Word and Excel fixtures, an Engine test database, an in-memory bucket, and temporary Mac test directories. Run the same local contract through the normal Claude and Codex adapters. Check publication counts and contents at the destination, Deal document counts, and returned receipts.

| Case                               | Required observations                                                                                                                                                                                                                                                                                                                                                               |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1. Local approval and exact bytes | Configure a synthetic root. Prepare `Northside Lease LOI.docx` and compare the downloaded bytes with the staged bytes. Before approval and after denial, every local write counter is zero. A fresh approved action publishes once under the selected path, with the exact bytes and one durable receipt. Replay across Mac restart reports the same receipt.                       |
| S2. Path changes and approvals     | Try traversal before normalization, an outside absolute path, an escaping symlink, unconfigured or unwritable root, a missing parent, and an existing target without replacement consent. Each is refused. Substitute the target or a path component between preview and commit. A checked path still cannot permit that write. A rejected write leaves the original target intact. |
| S3. Claim and grant checks         | Exercise first decision after expiry, claim supersession, replay of a committed decision, link mismatch, approval by another partner, revocation before dispatch, and a source digest mismatch. Each yields zero local publication. A current, authorized action with matching bytes publishes once.                                                                                |
| S4. Combined success               | For both Word and Excel, an answered BK-15 proposal shows both targets and the exact file. One partner confirmation commits the Deal document. Only then does the Mac publish the verified copy. The Deal and local receipts name the same SHA-256. Exact replay preserves both counts at one.                                                                                      |
| S5. Deal failure and lost response | Refuse the Deal before commit and assert zero local authorization and zero writes. Separately lose the response after Deal commit. Recover the receipt using the original save key. One Deal document exists and a local write can run only after that receipt is found.                                                                                                            |
| S6. Partial local failure          | After Deal success, simulate an offline Mac, rejected path, changed root, and local write failure. The original Deal link remains. The card identifies the local reason and exposes Download and safe local retry. Bring back the Mac and verify retry never calls Deal filing.                                                                                                     |
| S7. Local response loss            | Lose acknowledgement after local publish and restart the Mac process. Find durable evidence of the original publication and report the receipt without another write. In a separate case remove that evidence before reconciliation. Keep the outcome pending and offer Download until evidence resolves it.                                                                        |
| S8. Single-destination choices     | With no usable Mac, confirm **Save to Deal**. With a document outside a Deal, confirm **Save to Local Folder**. Each executes just the chosen leg. A local-only template must show its actual file and the selected Mac target.                                                                                                                                                     |

## Response projection after integration

Check the authenticated browser and Mac entry points for the following assertions.

- Pending reviews include the exact protected content source, filename, format, destination mode, and resolved display path for local choices. A combined review also contains the Deal target. Refuse approval when the review cannot provide the bound bytes.
- A denied, revoked, expired or superseded action has zero write authorization. Exact decision replay reads the saved result without redispatch. An idempotency key reused with changed inputs gets `409 key_reuse`.
- Combined dispatch cannot be authorized without the committed Deal result. Confirming both once produces one Deal document and one local operation. Deal refusal leaves the local leg blocked.
- A pending or failed local result carries a reason. The Deal result and document ID remain stable. Download and retry use the approved bytes. A different local destination requires a new review and evidence the old write did not land.
- After a successful local write, a lost response, duplicate click or restarted runner returns the existing result. If the original write's status is unknown, the system cannot authorize a repeat.
