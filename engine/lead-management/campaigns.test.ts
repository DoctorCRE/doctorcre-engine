import assert from "node:assert/strict";
import { test } from "node:test";
import {
	outreachResponse,
	personalize,
	previewFingerprint,
	scheduleStaggeredSends,
} from "./campaigns.ts";

const central = new Intl.DateTimeFormat("sv-SE", {
	timeZone: "America/Chicago",
	year: "numeric",
	month: "2-digit",
	day: "2-digit",
	hour: "2-digit",
	minute: "2-digit",
	hourCycle: "h23",
});
const touches = Array.from({ length: 12 }, (_, index) => ({
	enrollment_id: `example-${index.toString().padStart(2, "0")}`,
	step_order: 1,
	delay_days: 0,
}));

test("schedules deterministic non-round Central time slots through a DST weekend", () => {
	const request = {
		sends: touches,
		dailyCap: 5,
		startAt: new Date("2026-03-06T12:00:00Z"),
	};
	const sends = scheduleStaggeredSends(request);
	assert.deepEqual(sends, scheduleStaggeredSends(request));
	const slots = sends.map((send) =>
		central.format(new Date(send.scheduled_for)),
	);
	const byDay = Map.groupBy(slots, (slot) => slot.slice(0, 10));
	assert.deepEqual(
		[...byDay.entries()].map(([day, slots]) => [day, slots.length]),
		[
			["2026-03-06", 5],
			["2026-03-09", 5],
			["2026-03-10", 2],
		],
	);
	for (const day of byDay.values()) {
		const times = day.map(
			(slot) => Number(slot.slice(11, 13)) * 60 + Number(slot.slice(14, 16)),
		);
		for (const [index, time] of times.entries()) {
			assert.ok(time % 30 !== 0);
			assert.ok((time >= 465 && time <= 675) || (time >= 810 && time <= 1260));
			const previous = times[index - 1];
			if (previous !== undefined && previous < 810 === time < 810) {
				assert.ok(
					time - previous >= 22 && time - previous <= 58,
					`${time} after ${previous}`,
				);
			}
		}
	}
	assert.deepEqual(scheduleStaggeredSends({ ...request, dailyCap: 0 }), []);
});

test("Friday outreach schedules through 8:59 PM Central and resumes Monday morning", () => {
	for (const [startAt, earliest, latest] of [
		["2026-12-19T00:00:00Z", "2026-12-18 18:01", "2026-12-18 20:59"],
		["2026-12-19T02:59:00Z", "2026-12-18 20:59", "2026-12-18 20:59"],
		["2026-12-19T03:00:00Z", "2026-12-21 07:45", "2026-12-21 11:15"],
		["2026-12-19T03:01:00Z", "2026-12-21 07:45", "2026-12-21 11:15"],
		["2026-12-19T05:00:00Z", "2026-12-21 07:45", "2026-12-21 11:15"],
	] as const) {
		const [send] = scheduleStaggeredSends({
			sends: touches.slice(0, 1),
			dailyCap: 5,
			startAt: new Date(startAt),
		});
		assert.ok(send);
		const scheduled = central.format(new Date(send.scheduled_for));
		assert.ok(
			scheduled >= earliest && scheduled <= latest,
			`${startAt} scheduled for ${scheduled}`,
		);
	}
});

test("follow-up delays start on the scheduled day of each first touch", () => {
	const sends = scheduleStaggeredSends({
		sends: [
			...touches.slice(0, 2),
			...touches
				.slice(0, 2)
				.map((touch) => ({ ...touch, step_order: 2, delay_days: 7 })),
		],
		dailyCap: 1,
		startAt: new Date("2026-12-07T12:00:00Z"),
	});
	assert.deepEqual(
		sends.map(({ scheduled_for }) => scheduled_for.slice(0, 10)),
		["2026-12-07", "2026-12-08", "2026-12-14", "2026-12-15"],
	);
});

const inbound = {
	sender: "provider@example.test",
	subject: "Re: Example subject",
	authored: "Can you send the worksheet?",
	happened_at: "2026-12-11T15:00:00Z",
};

test("recognizes delivery failures, opt-out requests, and human replies", () => {
	assert.equal(outreachResponse(inbound)?.kind, "stopped_reply");
	assert.equal(
		outreachResponse({
			...inbound,
			authored: "Please remove me from this list",
		})?.kind,
		"stopped_dnc",
	);
	assert.deepEqual(
		outreachResponse({
			...inbound,
			sender: "mailer-daemon@example.test",
			subject: "Undeliverable: Example",
			authored: "Final-Recipient: rfc822; provider@example.test\n550 5.1.1",
		}),
		{ kind: "stopped_bounce", recipients: ["provider@example.test"] },
	);
});

test("polite refusals stop outreach as opt-outs", () => {
	for (const authored of [
		"No further emails please",
		"No further emails.",
		"No more emails",
		"Please close the loop",
		"Close the loop.",
		"Thanks for reaching out.\nPlease close the loop, thanks!",
		"Please take me off your list",
		"Take me off this list",
		"Kindly take me off of your mailing list.",
		"Remove me from your list",
		"Do not contact me",
		"Do not contact me again",
		"Don't contact me",
		"Do not email me",
		"Don’t email me",
		"Please don't email me",
		"Opt out",
		"Please opt me out",
		"Opt-out",
		"Unsubscribe",
		"Not interested",
		"We're not interested.",
		"Please stop emailing me",
		"Please stop sending these",
		"Stop contacting us.",
		"Thanks, but stop sending me these.",
		"Thanks. Can you opt me out?",
	]) {
		assert.equal(
			outreachResponse({ ...inbound, authored }).kind,
			"stopped_dnc",
			authored,
		);
	}
});

test("interested and neutral replies stay human replies", () => {
	for (const authored of [
		"Yes, let's talk next week",
		"Send me more info",
		"Can we schedule a call?",
		"Happy to close the loop on pricing next Tuesday",
		"Close the loop on pricing next Tuesday?",
		"Let's close the deal",
		"Happy to chat",
		"Is there an opt-out clause in the lease?",
		"Stop by the office Tuesday.",
		"We need no more than 3,000 square feet.",
		"Sounds good.\nIf you prefer no further emails, reply and I will close the loop.",
	]) {
		assert.equal(
			outreachResponse({ ...inbound, authored }).kind,
			"stopped_reply",
			authored,
		);
	}
});

test("delivery reports match the failed recipient even when the copied message names other addresses", () => {
	assert.deepEqual(
		outreachResponse({
			sender: "postmaster@example.test",
			subject: "Undeliverable: Example subject",
			authored:
				"Final-Recipient: rfc822; intended@example.test\nFrom: partner@example.test\nCc: colleague@example.test",
			happened_at: "2026-12-11T10:00:00Z",
		}),
		{ kind: "stopped_bounce", recipients: ["intended@example.test"] },
	);
});

for (const [sender, authored] of [
	[
		"postmaster@outlook.test",
		"Your message to lead@example.test couldn't be delivered.\n-----Original Message-----\nYour message to broker@example.test couldn't be delivered.",
	],
	[
		"microsoftexchange329e71ec88ae4615bbc36ab6ce41109e@example.test",
		"Delivery has failed to these recipients or groups:\nlead@example.test",
	],
	[
		"mailer-daemon@googlemail.test",
		"Your message wasn't delivered to lead@example.test because the address couldn't be found.",
	],
] as const) {
	test(`only the failed recipient in a text notice from ${sender} bounces`, () => {
		assert.deepEqual(outreachResponse({ ...inbound, sender, authored }), {
			kind: "stopped_bounce",
			recipients: ["lead@example.test"],
		});
		assert.deepEqual(
			outreachResponse({
				...inbound,
				subject: "Undeliverable: Example",
				authored,
			}),
			{ kind: "paused", recipients: [inbound.sender] },
		);
	});
}

test("a daemon notice excludes the sender, signatures and delayed deliveries", () => {
	const sender = "postmaster@outlook.test";
	const notice =
		"Delivery has failed to these recipients or groups:\nlead@example.test";
	assert.deepEqual(
		outreachResponse({
			...inbound,
			sender,
			authored: `${notice}\n${sender}\nother@example.test\n\n-- \nbroker@example.test`,
		}),
		{
			kind: "stopped_bounce",
			recipients: ["lead@example.test", "other@example.test"],
		},
	);
	assert.deepEqual(
		outreachResponse({
			...inbound,
			sender,
			authored: `${notice}\n\nFinal-Recipient: rfc822; lead@example.test\nAction: delayed`,
		}),
		{ kind: "paused", recipients: [sender] },
	);
});

test("an enthusiastic Ooo in a human reply stays warm", () => {
	assert.equal(
		outreachResponse({
			...inbound,
			authored: "Ooo, sounds great — call me tomorrow",
		}).kind,
		"stopped_reply",
	);
});

test("automatic and empty replies pause outreach without claiming engagement", () => {
	for (const mail of [
		{ subject: "Away on vacation" },
		{ subject: "Vacation" },
		{ subject: "Automated message: Example" },
		{ subject: "Out of office" },
		{ subject: "Automatic reply: Example" },
		{ subject: "Re: OOO until Monday" },
		{ subject: "Auto-response: Example" },
		{ authored: "Thanks for writing. I’m currently out of the office." },
		{ authored: "I am on vacation until Monday." },
		{ authored: "Thank you for writing. I am currently away from the office." },
		{ authored: "This is an automated response." },
		{ authored: "Auto-Submitted: auto-replied\nThanks!" },
		{ authored: "> Previous message" },
		{ authored: "" },
	]) {
		assert.deepEqual(
			outreachResponse({ ...inbound, ...mail }),
			{
				kind: "paused",
				recipients: [inbound.sender],
			},
			JSON.stringify(mail),
		);
	}
});

test("only the sender's own opt-out stops future contact", () => {
	for (const history of [
		"On Mon, Example wrote:\nTo unsubscribe or stop receiving these emails...\nUnsubscribe",
		"> To unsubscribe or stop receiving these emails...\n> Please remove me",
		"-----Original Message-----\nStop emailing me",
		"On Mon, Dec 7, 2026, Example wrote: Please unsubscribe me",
		"On Mon, Example wrote: Please unsubscribe me",
		"From: example partner <partner@example.test>\nSent: Monday, December 7, 2026\nSubject: Example\nUnsubscribe",
	]) {
		const classify = (text: string) =>
			outreachResponse({ ...inbound, authored: `${text}\n${history}` })?.kind;
		assert.equal(
			classify("Thanks, let's talk Tuesday"),
			"stopped_reply",
			history,
		);
		assert.equal(classify("Please remove me from your list"), "stopped_dnc");
		assert.equal(classify("Stop"), "stopped_dnc");
		assert.equal(
			classify("I get > 10 emails a week. Please remove me."),
			"stopped_dnc",
		);
	}
});

test("a delivery subject alone cannot implicate a signature or forwarded recipient", () => {
	const report = {
		...inbound,
		subject: "Undeliverable: Example",
		authored:
			"Contact broker@example.test\nCc: partner@example.test\n> From: other@example.test",
	};
	assert.deepEqual(outreachResponse(report), {
		kind: "paused",
		recipients: [inbound.sender],
	});
	assert.deepEqual(
		outreachResponse({
			...report,
			sender: "mailer-daemon@example.test",
			authored:
				"Final-Recipient: rfc822; Failed@example.test\nAction: failed\nFinal-Recipient: rfc822; delivered@example.test\nAction: delivered\n\nFinal-Recipient: rfc822; delayed@example.test\nStatus: 4.2.2\n\n" +
				report.authored,
		}),
		{ kind: "stopped_bounce", recipients: ["failed@example.test"] },
	);
});

const seededFooter =
	"\n\nBest regards,\n{{partner_name}}\n\nIf you prefer no further emails, reply and I will close the loop.";
const step = (step_order: number, subject: string, body: string) => ({
	id: `example-step-${step_order}`,
	step_order,
	delay_days: step_order * 7 - 7,
	subject_template: subject,
	body_template: body + seededFooter,
	offer_label: "Example Offer",
});
const licenseRow = {
	name: "SARAH O'CONNOR-SMITH, APRN",
	city: "FORT WALTON BEACH",
	recipient_email: "sarah@example.test",
	estimated_lease_on: null,
	source_row: { practice_name: "GULF COAST FAMILY MEDICINE OF FL, PLLC" },
};

test("license-list prospects get clean plain-text touches", () => {
	const touches = personalize(
		{
			steps: [
				step(
					1,
					"{{city}} market",
					"*Confidential*\n\n{{first_name}} {{last_name}},\n\nWe help {{practice_name}} around {{city}}.",
				),
				step(2, "Re: *{{city}}* market", "{{first_name}},\n\nChecking back."),
			],
		},
		licenseRow,
		"Example Partner",
	);
	const optOut =
		"\n\nIf you prefer no further emails, reply and I will close the loop.";
	assert.deepEqual(touches, [
		{
			step_order: 1,
			delay_days: 0,
			recipient_email: "sarah@example.test",
			subject: "Fort Walton Beach market",
			body: `Confidential\n\nSarah O'Connor-Smith, APRN,\n\nWe help Gulf Coast Family Medicine of FL, PLLC around Fort Walton Beach.${optOut}`,
		},
		{
			step_order: 2,
			delay_days: 7,
			recipient_email: "sarah@example.test",
			subject: "Re: Fort Walton Beach market",
			body: `Sarah,\n\nChecking back.${optOut}`,
		},
	]);
	assert.equal(
		previewFingerprint("example-batch", false, touches),
		previewFingerprint("example-batch", false, [...touches].reverse()),
	);
});

test("mixed-case names and fallback words reach the touch as entered", () => {
	const [touch] = personalize(
		{
			steps: [
				step(
					1,
					"{{city}}",
					"{{first_name}} {{last_name}} at {{practice_name}}",
				),
			],
		},
		{
			...licenseRow,
			name: "Example Person",
			city: "LaGrange",
			source_row: { first_name: "Jean-Luc", last_name: "McDonald" },
		},
		"Example Partner",
	);
	assert.equal(touch?.subject, "LaGrange");
	assert.match(touch?.body ?? "", /^Jean-Luc McDonald at your practice\n\n/);
	const [unnamed] = personalize(
		{ steps: [step(1, "{{city}}", "{{practice_name}} in {{city}}")] },
		{
			...licenseRow,
			city: null,
			source_row: { practice_name: "iCare Dental" },
		},
		"Example Partner",
	);
	assert.equal(unnamed?.subject, "your area");
	assert.match(unnamed?.body ?? "", /^iCare Dental in your area\n\n/);
});

test("a lease date already behind us still reads as current timing", () => {
	const [touch] = personalize(
		{
			steps: [
				step(1, "{{city}}", "Your current lease may wrap up {{lease_timing}}."),
			],
		},
		{ ...licenseRow, estimated_lease_on: "2020-01-01" },
		"Example Partner",
	);
	assert.match(
		touch?.body ?? "",
		/^Your current lease may wrap up soon, if it has not already\.\n\n/,
	);
});
