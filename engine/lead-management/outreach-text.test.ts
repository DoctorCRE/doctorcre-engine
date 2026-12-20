import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
	naturalCase,
	OUTREACH_BODY_MAX,
	OUTREACH_SUBJECT_MAX,
	outreachBodySha256,
	plainBody,
	validateOutreachDraft,
	withoutEmphasis,
} from "./outreach-text.ts";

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

test("validateOutreachDraft normalizes clean follow-ups and computes sha256", () => {
	const result = validateOutreachDraft(
		{
			subject: "Re: *Pensacola* dental space",
			body: "Avery,\n\nFollowing up on my note about your *new* Pensacola office. We do not work for landlords.\n\nBest regards,\nExample Partner",
		},
		"Example Partner",
	);
	assert.equal(result.ok, true);
	if (!result.ok) return;
	assert.equal(result.subject, "Re: Pensacola dental space");
	assert.equal(
		result.body,
		"Avery,\n\nFollowing up on my note about your new Pensacola office. We do not work for landlords.",
	);
	assert.equal(
		result.body_sha256,
		createHash("sha256").update(result.body).digest("hex"),
	);
	assert.equal(result.body_sha256, outreachBodySha256(result.body));
});

test("validateOutreachDraft rejects empty, multiline, placeholder, over-length, and brokerage-conflated drafts", () => {
	const invalidCases = [
		{ subject: "   ", body: "Hello there." },
		{ subject: "Quick follow-up", body: "   " },
		{ subject: "Line one\nLine two", body: "Hello there." },
		{ subject: "Quick\0follow-up", body: "Hello there." },
		{ subject: "Quick follow-up", body: "Hello\0there." },
		{ subject: "Re: {{city}} space", body: "Checking back in." },
		{
			subject: "Quick follow-up",
			body: "Hi {{first_name}}, checking back in.",
		},
		{ subject: "Re: [City] space", body: "Checking back in." },
		{
			subject: "Quick follow-up",
			body: "Hi [Practice Name], checking back in.",
		},
		{ subject: "Quick follow-up", body: "Hi <First Name>, checking back in." },
		{ subject: "Quick follow-up", body: "Let us talk TBD next week." },
		{
			subject: "a".repeat(OUTREACH_SUBJECT_MAX + 1),
			body: "Checking back in.",
		},
		{ subject: "Quick follow-up", body: "a".repeat(OUTREACH_BODY_MAX + 1) },
		{
			subject: "Quick follow-up from CARR",
			body: "Checking back in about your Pensacola space.",
		},
		{
			subject: "Quick follow-up",
			body: "Our team at Carr Healthcare Realty can help with your space.",
		},
		{
			subject: "Quick follow-up",
			body: "Visit carr.us for more details on your office search.",
		},
	];
	for (const draft of invalidCases) {
		const res = validateOutreachDraft(draft, "Example Partner");
		assert.equal(res.ok, false, `expected invalid: ${JSON.stringify(draft)}`);
	}
});
