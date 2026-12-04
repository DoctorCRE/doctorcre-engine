# Invoices

- **For** both partners, signed in, on a computer or phone.
- **Must** show every tracked invoice or payment installment once. A closed deal with no payments has one row. A recorded invoice date puts that row in Unpaid.

## List and totals

- [ ] The toolbar is one line: search, owner, Clear filters, All ages and the four Outstanding age buckets. Where the line runs out of room beside Today the buckets wrap; on a phone they stay on one line that scrolls sideways. The table sits right under it, fills the rest of the screen and scrolls inside itself under its column names, and the page does not scroll. Rows are 40px for one line and at most 64px for two on a computer. On a phone each row is two lines: the deal and amount, then the owner, date, status and age.
- [ ] The table's heading line counts the visible rows and shows Owed: the recorded amounts on unpaid rows and the unpaid count, with how many lack a recorded amount when the total is partial. If none have an amount, it says “No invoice amounts recorded yet” and gives the unpaid count.
- [ ] All, Unpaid, Awaiting invoice and Paid show their matching rows. Awaiting invoice means waiting for an invoice date; Paid means a recorded payment receipt.
- [ ] Each row shows its deal and owner, the invoice date when known, the commission amount when known, and one status. Unpaid rows show days outstanding. Paid rows show days to payment.
- [ ] Search narrows by deal name. Owner filters the list and totals. The list heading counts visible rows. Clear filters restores the full list.
- [ ] Outstanding groups unpaid invoices by days since invoicing. Each bucket shows its age range, a count badge, the total of recorded amounts when present, and how many amounts are missing when a total is partial. Its full words, such as “2 invoices · 1 without a recorded amount”, are its spoken name and tooltip. A bucket filters the list to its age range. All ages clears that range. The active bucket, All ages included, has an accent border.
- [ ] Refresh, beside the status tabs, reads the latest tracker and shows when it last updated (the time is left out on a phone). A failed refresh explains the problem and keeps the last available snapshot.

## Drawer

- [ ] Opening a row shows its commission amount when known, status, timeline and activity. Details shows the owner and dates when known. Empty values are left out.
- [ ] Open deal goes to the owning deal. Open Doc and Close invoice stay beside the title while the drawer scrolls. Closing returns focus to the row when it is still visible.
- [ ] Mark paid is available on an unpaid payment row. The partner picks a receipt date from the invoice date through today and saves. A confirmed receipt moves it to Paid. An unconfirmed save offers Retry payment for the same request.
