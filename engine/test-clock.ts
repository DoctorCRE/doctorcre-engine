import type pg from "pg";

// 8 PM Central on January 15 is already January 16 in UTC, where engine
// sessions run.
export const centralEvening = {
	at: "2026-01-16T02:00:00Z",
	day: "2026-01-15",
	dayBefore: "2026-01-14",
} as const;

// Pins now() for one throwaway test database; current_date keeps the real clock.
export const freezeAtCentralEvening = (db: Pick<pg.ClientBase, "query">) =>
	db.query(`create or replace function pg_catalog.now() returns timestamptz
		language sql stable as $$ select timestamptz '${centralEvening.at}' $$`);
