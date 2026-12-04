# Build order and ownership

One builder owns the batch checkout after Gate 1 approval. Shared CSS is the main collision risk, so slices run in this order inside one lane.

1. **SC7 first.** Write the spatial specs against the pin and record which fail. This fixes the expected result before any layout change.
2. **SC1 clean surfaces.** One pass over the shared CSS. Hand over `app-shell.css`, `app.css`, `settings.css` and `status.css` when done.
3. **SC2, then SC3.** Both touch `pipeline.js` and `docs/screens/deals.md`. SC2 hands both to SC3.
4. **SC4, SC5 and SC6** touch disjoint files and may run in any order after SC1.
5. Integrate, run the full App check and regression suite in light and dark at both sizes, then one batch review.

Gate 2 settles the expected screenshots and budget numbers with an independent checker before the integrated run. Gate 3 requires the review, fixes, an unaided rerun and the owner's go-ahead before auto-merge.

[Exact file ownership](slices.md) · [Open owner questions](questions.md)
