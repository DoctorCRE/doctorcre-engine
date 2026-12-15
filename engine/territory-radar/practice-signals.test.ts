import assert from "node:assert/strict";
import { test } from "node:test";
import { nextTransaction } from "../next-connection.ts";
import {
	weeklyFixture as f,
	openingBatch,
	opportunityDatabase,
} from "../opportunities/fixture.ts";
import { saveRadarBatch } from "./ingest.ts";

test("only distinctive local names link, including unreviewed practices and current companies", async (t) => {
	const db = await opportunityDatabase(t);
	await db.db.query(`
		set engine.user_id = '${f.avery}';
		insert into candidate (source, source_key, source_row, name, qualification)
		select 'example', name, '{"county":"Escambia","city":"Pensacola","state":"FL"}', name, 'Example'
		from unnest(array['Dental','Clinic','Bay','Care','Emerald Coast Dental','Examplecare','Little Finch','Example Health']) name;
		insert into candidate (source, source_key, source_row, name, qualification, status, reason)
		values ('example','held','{}','Example Suppressed','Example','suppressed','Held');
		update party set city = 'Dothan' where id = '${f.seaside}';
		insert into party_company (person_id, company_id, ended_on) values
			('${f.harbor}', '${f.sound}', null), ('${f.harbor}', '${f.seaside}', null), ('${f.harbor}', '${f.pine}', '2025-01-01');
		insert into market (id,name) values ('00000000-0000-4000-8000-000000000088','Escambia');
		insert into market_county (market_id, county_fips) values ('00000000-0000-4000-8000-000000000088','12033');
	`);
	const local = {
		corridor: "pensacola",
		jurisdiction: "Escambia County",
		market_id: null,
	} as const;
	const title = "Little Finch opens a new medical clinic";
	const batch = openingBatch(
		{ ...local, title },
		{ ...local, title: "Examplecare expands its medical practice" },
		{
			title: "Sound Harbor Orthodontics relocates its dental office",
			category: "office",
		},
		{ title: "Pine Bluff Pediatrics opens a clinic" },
		{ title: "Seaside Smiles opens a clinic" },
		{
			...local,
			title: "Bay Clinic and Emerald Coast Dental open a healthcare office",
		},
		{ ...local, title: "Example Healthcare opens a clinic" },
		{ ...local, title: "Example Suppressed opens a clinic" },
		{ ...local, title, corridor: "dothan", jurisdiction: "Houston County" },
		{ ...local, title, corridor: "tallahassee", jurisdiction: "Leon County" },
		{ ...local, title, jurisdiction: "Bay County" },
		{ ...local, title, location_text: "Okaloosa" },
		{ ...local, title, location_text: "Tallahassee" },
		{ ...local, title, jurisdiction: "Leon County" },
		{ ...local, title, market_id: "00000000-0000-4000-8000-000000000081" },
		{ ...local, title, confidence: "rumor" },
		{ ...local, title, stage: "withdrawn" },
		{ ...local, title, relevance: 0 },
		{ ...local, title: "Little Finch clinic announces holiday hours" },
		{
			...local,
			title: "Little Finch opens a restaurant",
			category: "restaurant",
		},
		{ ...local, title: "Little Finch clinic sponsors an open house" },
		{
			...local,
			title: "Little Finch clinic opens registration for a fundraiser",
		},
		{ ...local, title: "Little Finch opens a clinic in Dothan" },
		{
			...local,
			title: "Little Finch opens a medical office",
			summary: "Application withdrawn",
		},
		{
			title: "Bayou Family Eye Care opens a clinic",
			corridor: "okaloosa",
			market_id: null,
			jurisdiction: "Okaloosa County",
		},
	);
	await nextTransaction(db.connectionString, "save", (tx) =>
		saveRadarBatch(tx, batch, "b".repeat(64)),
	);
	const { rows } = await db.db.query(`
		select c.source_key, s.summary from candidate_signal s join candidate c on c.id=s.candidate_id
		where s.source_id='territory-radar' order by s.source_url`);
	assert.deepEqual(rows, [
		{ source_key: "Little Finch", summary: title },
		{
			source_key: "Examplecare",
			summary: "Examplecare expands its medical practice",
		},
		{
			source_key: "harbor",
			summary: "Sound Harbor Orthodontics relocates its dental office",
		},
	]);
});
