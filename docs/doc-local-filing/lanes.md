# Build sequence

The coordinator owns integration after approval. Use one builder at a time in this batch because the App card, Doc Link authorization, and request schemas are shared.

| Order | Work                                                                       | Dependency and handoff                                                                                                    |
| ----- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| 1     | Take the #1885 template card at its landed or coordinator-pinned revision. | Gives the answered Word and Excel card, protected download, and Deal-only receipt on the App.                             |
| 2     | Build #1888 local-only filing and its proofs.                              | Delivers a common adapter, exact preview, configured root, claim authorization, and local receipt.                        |
| 3     | Build #1894 combined filing on the result of #1888 and #1885.              | One writer owns shared files. Reuse the local adapter and Deal-only persistence.                                          |
| 4     | Integrate and reconcile the base.                                          | Verify the pinned prerequisites and all slice proofs. Gate 2 trace approval and Gate 3 review follow the Time-Warp gates. |

The workflow graph in #1868 and ongoing monorepo deployment work have separate ownership. The drawing branch adds only this directory.
