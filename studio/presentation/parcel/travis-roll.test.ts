import assert from "node:assert/strict";
import { test } from "node:test";
import {
	extractTravisAppraisalRoll,
	extractTravisTaxRoll,
	verifyTravisAppraisalDictionary,
} from "./travis-roll.ts";

const appraisalHeader = [
	"prop_id",
	"geo_id",
	"tax_year",
	"owner_name",
	"mail_addr",
	"mail_city",
	"care_of",
	"situs_addr",
	"assessed_val",
	"market_val",
	"taxable_val",
	"imp_sqft",
	"land_acres",
	"year_built",
	"land_use_code",
	"land_use_desc",
].join("\t");

test("Travis appraisal extract verifies field dictionary, preserves value basis, and excludes mailing fields", () => {
	const dictionary = verifyTravisAppraisalDictionary(
		appraisalHeader.split("\t"),
	);
	assert.equal(dictionary.ok, true);

	const tsv = [
		appraisalHeader,
		[
			"R-900101",
			"0204010001",
			"2026",
			"Example Medical Holdings LLC",
			"PO Box 99999 Private Mail",
			"Exampletown",
			"Attn: Private Care Of",
			"100 EXAMPLE PKWY",
			"1850000",
			"2100000",
			"1790000",
			"6400",
			"1.25",
			"2014",
			"F1",
			"Commercial Real",
		].join("\t"),
		[
			"R-900102",
			"0204010002",
			"",
			"Example Missing Year Trust",
			"PO Box 88888",
			"Exampletown",
			"",
			"200 EXAMPLE PKWY",
			"950000",
			"1000000",
			"920000",
			"3100",
			"0.5",
			"2008",
			"F1",
			"Commercial Real",
		].join("\t"),
	].join("\n");

	const result = extractTravisAppraisalRoll(tsv, {
		dataset: "tcad-2026-certified",
		rollStatus: "certified",
		sourceYear: 2026,
		asOf: "2026-07-25",
	});

	assert.equal(result.acceptedCount, 1);
	assert.equal(result.skippedCount, 1);

	const record = result.records["R-900101"];
	assert.ok(record);
	assert.equal(record.countyFips, "48453");
	assert.equal(record.accountId, "R-900101");
	assert.equal(record.taxYear, 2026);
	assert.equal(record.rollStatus, "certified");
	assert.equal(record.asOf, "2026-07-25");
	assert.equal(record.ownerOfRecord, "Example Medical Holdings LLC");
	assert.equal(record.assessedValueUsd, 1_850_000);
	assert.equal(record.marketValueUsd, 2_100_000);
	assert.equal(record.taxableValueUsd, 1_790_000);
	assert.equal(record.improvementSqFt, 6400);
	assert.deepEqual(record.landArea, { amount: 1.25, unit: "acre" });
	assert.equal(record.yearBuilt, 2014);
	assert.equal(record.landUseCode, "F1");
	assert.equal(record.landUseDescription, "Commercial Real");

	const serialized = JSON.stringify(result);
	assert.equal(serialized.includes("PO Box 99999"), false);
	assert.equal(serialized.includes("Private Care Of"), false);
	assert.equal(serialized.includes("mail_addr"), false);
	assert.equal(result.records["R-900102"], undefined);
});

test("Travis appraisal dictionary verification fails when required basis columns are missing", () => {
	const check = verifyTravisAppraisalDictionary([
		"prop_id",
		"tax_year",
		"market_val",
	]);
	assert.equal(check.ok, false);
	if (!check.ok) {
		assert.ok(check.missing.includes("assessed_val"));
		assert.ok(check.missing.includes("taxable_val"));
		assert.ok(check.missing.includes("imp_sqft"));
	}
});

test("Travis tax roll extract labels billed, paid, delinquency, and year distinctly without mailing fields", () => {
	const tsv = [
		[
			"account_id",
			"tax_year",
			"billed_amount",
			"paid_amount",
			"delinquent_flag",
			"delinquent_amount",
			"mail_addr",
		].join("\t"),
		["R-900101", "2025", "41250.50", "41250.50", "N", "0", "PO Box 111"].join(
			"\t",
		),
		[
			"R-900103",
			"2025",
			"18400.00",
			"5000.00",
			"Y",
			"13400.00",
			"PO Box 222",
		].join("\t"),
		["R-900104", "", "12000.00", "0", "Y", "12000.00", "PO Box 333"].join("\t"),
	].join("\n");

	const result = extractTravisTaxRoll(tsv, {
		dataset: "travis-tax-2025-roll",
		asOf: "2026-02-01",
	});

	assert.equal(result.acceptedCount, 2);
	assert.equal(result.skippedCount, 1);
	assert.deepEqual(result.records["R-900101"], {
		schemaVersion: 1,
		countyFips: "48453",
		accountId: "R-900101",
		taxYear: 2025,
		billedAmountUsd: 41250.5,
		paidAmountUsd: 41250.5,
		delinquent: false,
		delinquentAmountUsd: 0,
		asOf: "2026-02-01",
		dataset: "travis-tax-2025-roll",
	});
	assert.equal(result.records["R-900103"]?.delinquent, true);
	assert.equal(result.records["R-900103"]?.delinquentAmountUsd, 13400);
	assert.equal(result.records["R-900104"], undefined);
	assert.equal(JSON.stringify(result).includes("PO Box"), false);
});
