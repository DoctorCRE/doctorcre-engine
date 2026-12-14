import assert from "node:assert/strict";
import { test } from "node:test";
import { naturalCase, plainBody, withoutEmphasis } from "./outreach-text.ts";

test("all-caps license-list values read in natural title case", () => {
	const cases = [
		["SARAH", "Sarah"],
		["PENSACOLA", "Pensacola"],
		["FORT WALTON BEACH", "Fort Walton Beach"],
		["GULF SHORES", "Gulf Shores"],
		["O'CONNOR", "O'Connor"],
		["JEAN-LUC", "Jean-Luc"],
		["ST. PETERSBURG", "St. Petersburg"],
		["SMITH'S FAMILY DENTAL", "Smith's Family Dental"],
		["THE SMILE CENTER OF PENSACOLA", "The Smile Center of Pensacola"],
		["DOE, APRN, FNP-C", "Doe, APRN, FNP-C"],
		["BAY DENTAL DDS LLC", "Bay Dental DDS LLC"],
		["GULF COAST FAMILY MEDICINE, PA-C", "Gulf Coast Family Medicine, PA-C"],
		["JOHN SMITH III", "John Smith III"],
		["MOBILE, AL", "Mobile, AL"],
	] as const;
	for (const [raw, natural] of cases) assert.equal(naturalCase(raw), natural);
});

test("mixed-case values and fallbacks keep their spelling", () => {
	for (const value of [
		"McDonald",
		"DeSantis",
		"iCare Dental",
		"LaGrange",
		"there",
		"your practice",
		"your area",
		"2026",
	])
		assert.equal(naturalCase(value), value);
});

test("markdown emphasis becomes plain text without touching arithmetic or paths", () => {
	assert.equal(
		withoutEmphasis(
			"*Confidential*\n\nWe are **only** your advocate (*always*).",
		),
		"Confidential\n\nWe are only your advocate (always).",
	);
	for (const literal of [
		"2*3*4",
		"a * b * c",
		"example.test/a*b*.pdf",
		"a *b*c",
		"files/*.pdf and */tmp/*",
	])
		assert.equal(withoutEmphasis(literal), literal);
});

const optOut =
	"If you prefer no further emails, reply and I will close the loop.";

test("the hardcoded sign-off gives way to the partner's Outlook signature", () => {
	assert.equal(
		plainBody(
			`*Confidential*\n\nAvery,\n\nGlad to talk.\n\nBest regards,\nExample Partner\n\n${optOut}`,
			"Example Partner",
		),
		`Confidential\n\nAvery,\n\nGlad to talk.\n\n${optOut}`,
	);
	assert.equal(
		plainBody(
			"Avery,\n\nGlad to talk.\n\n\nBest,\nExample Partner\n",
			"Example Partner",
		),
		"Avery,\n\nGlad to talk.",
	);
	assert.equal(
		plainBody(`Avery,\n\nGlad to talk.\n\nBest regards,\n\n\n${optOut}`, ""),
		`Avery,\n\nGlad to talk.\n\n${optOut}`,
	);
});

test("a body without the partner's sign-off stays as written", () => {
	for (const body of [
		`Avery,\n\nGlad to talk.\n\n${optOut}`,
		"Avery,\n\nGlad to talk.\n\nBest,\nExample Colleague",
		"Avery,\n\nBest of luck with the build-out.\nExample Partner",
	])
		assert.equal(plainBody(body, "Example Partner"), body);
});
