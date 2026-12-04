# Questions

None blocks dispatch. Each row carries the designer's recommendation, which the drawing already follows. The owner can overrule any row before approval.

| ID | Drawing ref | Current behavior | Example | Options | Costs | Recommendation | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Q1 | MU-3 | A LinkedIn sync row can have no owner (rows from before per-partner sync, or an unassigned office run). At the pin the App could show it to anyone. | A `needs_sign_in` row with no owner from 2026-11-20 sits beside Partner A's current `ok` row. | (a) Show it only in **All partners** as "Office Mac sync (no partner)". (b) Show it in everyone's **Mine**. (c) Hide it. | (b) brings back the cross-partner notice this batch removes. (c) hides a real stopped sync. | (a) | Drawn as (a) |
| Q2 | MU-4 | The App reads partners from the Engine and names none, but the database marks account partners from a fixed slug list. | A third partner signs in and sees **Mine** but is not listed as an account partner. | (a) Leave the list for this batch and file a separate issue for a partner table. (b) Change the database here. | (b) adds a migration to a no-migration batch. | (a) | Drawn as (a) |
| Q3 | MU-14 | Proposed lessons are decided in Scorecard. | The same lesson would appear in Scorecard and Brain & voice. | (a) Move them to Brain & voice only. (b) Show in both. | (b) duplicates an action on one screen. | (a) | Drawn as (a) |
| Q4 | MU-10 | Retired templates still have history. | A template retired last month. | (a) Gallery shows only active templates. (b) Add a Retired filter. | (b) adds a filter nobody asked for. | (a) | Drawn as (a) |
