import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { readReleasedAttention } from "./attention-sweeps.ts";
import { nextPartnerRead } from "./next-connection.ts";
import { isArguments } from "./save-door.ts";
import { doorTest } from "./test-door.ts";

const { db, setup, cleanup, request, readerUrl } = doorTest();
const id = (n: number) =>
	`00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const partner = id(1);
const quietDeal = id(2);
const paidDeal = id(3);
const owedDeal = id(4);
const shortDeal = id(5);
const peer = id(6);
const assistant = id(7);
const answeredDeal = id(8);
const unpricedDeal = id(9);
const closedDeal = id(10);
const laterQuietDeal = id(23);
const invoicedDeal = id(24);
const firstAsk = id(11);
const laterAsk = id(12);
const answered = id(13);
const partnerReply = id(14);
const earlierNote = id(15);
const open = id(16);
const nudge = id(17);
const forward = id(18);
const forwardedAsk = id(19);
const colleagueForward = id(20);
const handedAsk = id(21);
const handoff = id(22);
const work = (n: number) => id(100 + n);
const answeredStep = id(31);
const openStep = id(32);
const paidStep = id(33);
const rentStep = id(34);
const olderDocStep = id(35);
const docStep = id(36);
const ownStep = id(37);
const rentInvoiceStep = id(38);
const rentAndCommissionStep = id(39);
const commissionAgreementStep = id(40);
const answeredDraft = id(41);
const openDraft = id(42);
const forwardedDraft = id(43);
const handedDraft = id(44);
const backdatedDeal = id(51);
const sameDayDeal = id(52);
const backdatedInvoiceDeal = id(53);
const laterInvoicedDeal = id(54);
const closedAfterInvoiceDeal = id(55);
const importedDeal = id(56);
const laterImportedDeal = id(57);
const siblingAsk = id(60);
const siblingReply = id(61);
const siblingDraft = id(62);
const otherDealAsk = id(63);
const otherDealReply = id(64);
const otherDealDraft = id(65);

const replyAsks = [
	"Reply to Casey about the tour",
	"Follow up with Casey on the email",
	"Reply to Casey attaching the signed LOI",
	"Deliver the executed LOI",
];
const settledPayments = [
	"Commission payment",
	"Check commission payment",
	"Check on the payout.",
	"Check if commission invoice was paid",
	"Check whether the commission payments were received",
	"Confirm the final commission payout arrived",
	"Confirm if the commission split payment has been paid in full",
	"Verify payout received",
	"Verify whether our outstanding commission check arrived",
	"Follow up on commission payment",
	"Collect the outstanding commission",
	"Track the commission status",
	"Invoice the full commission payment",
	"Await your broker payout",
	"Wait for the remaining deal commission payment!",
	...[
		"paid",
		"paid in full",
		"received",
		"arrived",
		"collected",
		"settled",
		"owed",
		"outstanding",
		"invoiced",
	].map((state) => `Confirm the split payment is ${state}`),
	"Confirm the payout status",
	"Confirm the $1,000.50 commission has been collected",
	"Check if the commission is paid",
	"Check if the commission is paid in full",
	"Check if the commission was received",
	"Check if the commission split arrived",
	"Example Clinic (North): Check commission payment",
	"example clinic (north) - verify commission receipt",
	"Confirm commission payment for Example Clinic (North)",
	"Check the payout on Example Clinic (North)",
	"Confirm the Example Clinic (North) commission payment",
	"Verify Example Clinic (North)'s payout was received",
];
const otherPayments = [
	"Confirm the commission payment; reconcile the referral fee",
	"Confirm the commission payment, reconcile the referral fee",
	"Confirm the commission payment and the parking invoice",
	"Confirm the commission payment. Call the landlord",
	"Reconcile the referral fee: confirm the commission payment",
	"Example Clinic (North): confirm the commission payment; reconcile the referral fee",
	"Confirm commission payment for Example Office",
	"Check the commission agreement and pay the legal invoice",
	"Check the commission payment against the rent",
	"Confirm the commission split",
	"Send the commission payment receipt",
	"Pay the rent invoice",
	"Confirm the deposit was received",
];
const titled = (titles: string[], first: number) =>
	titles.map((what, index) => ({ id: id(first + index), what }));
const docAsks = titled(replyAsks, 200);
const payments = titled([...settledPayments, ...otherPayments], 300);

before(async () => {
	await setup();
	// A save stamps its own time, so the recorded times below need the stamp off.
	await db.query("alter table deal_phase_change disable trigger stamp_change");
	const move = (
		deal: string,
		phase: string,
		happened: string,
		recorded = happened,
	) => `
		insert into deal_phase_change (deal_id, happened_at, phase, changed_at, changed_by_user_id)
			values ('${deal}', '${happened}', '${phase}', '${recorded}', '${partner}');`;
	const nextStep = (
		{ id, what }: { id: string; what: string },
		job: string,
		deal: string,
	) => `
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, what, owner_party_id, created_at)
			values ('${id}', 'next_step', '${id}', 'email', 'Any update?', '${job}', '${deal}', '${what.replaceAll("'", "''")}', '${partner}', '2026-12-20T08:00Z');`;
	const mail = (
		activity: string,
		day: string,
		thread: string,
		sender: string,
		to = "partner@example.test",
		{ subject = "Example LOI", cc }: { subject?: string; cc?: string } = {},
	) => `
		insert into activity (id, kind, happened_at) values ('${activity}', 'email', '${day}');
		insert into email (activity_id, message_id, conversation_id, sender, subject, body)
			values ('${activity}', '<${activity}@example.test>', '${thread}', '${sender}', '${subject}', 'Any update?');
		insert into email_recipient (activity_id, position, address, kind) values ('${activity}', 0, '${to}', 'to')
			${cc ? `, ('${activity}', 1, '${cc}', 'cc')` : ""};
		insert into email_mailbox (activity_id, user_id) values ('${activity}', '${partner}');`;
	const paymentThreads = [
		paidStep,
		rentStep,
		rentInvoiceStep,
		rentAndCommissionStep,
		commissionAgreementStep,
		...payments.map((p) => p.id),
	];
	const answeredThreads = [ownStep, ...docAsks.map((p) => p.id)].map(
		(activity, n) => {
			const reply = id(500 + n);
			return (
				mail(activity, "2026-09-01T15:00Z", activity, "broker@example.test") +
				mail(
					reply,
					"2026-09-02T15:00Z",
					activity,
					"partner@example.test",
					"broker@example.test",
				) +
				`
			insert into activity_about(activity_id,deal_id) values ('${activity}','${answeredDeal}'),('${reply}','${answeredDeal}');`
			);
		},
	);
	const docWork = (
		n: number,
		kind: string,
		recordKind: string,
		record: string,
		title: string,
		created: string,
	) => `
		insert into doc_event (id, occurrence_key, kind, owner_user_id, record_kind, record_id, source_version)
			values ('${work(n)}', 'example:${n}', '${kind}', '${partner}', '${recordKind}', '${record}', '1');
		insert into doc_work (id, event_id, owner_user_id, state, run_ceiling_seconds, spend_ceiling_cents,
			title, why_now, finished_at, created_at)
			values ('${work(n)}', '${work(n)}', '${partner}', 'ready', 60, 0, '${title}', 'Example reason', '${created}', '${created}');`;
	await db.query(`
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${partner}', 'person', 'Example Partner'), ('${peer}', 'person', 'Other Partner');
		insert into app_user (id, slug, is_account_partner) values ('${partner}', 'partner_a', true), ('${peer}', 'partner_b', true);
		insert into commission_tier (user_id, from_deal, partner_user_id, closing_share) values ('${partner}', 1, '${peer}', 0.5);
		insert into party (id, kind, name) values ('${assistant}', 'person', 'Example Assistant');
		insert into app_user (id, slug) values ('${assistant}', 'assistant');
		insert into party_email (party_id, address, label) values
			('${partner}', 'partner@example.test', 'work'), ('${assistant}', 'assistant@example.test', 'work');
		insert into deal (id, name, owner_user_id) values
			('${quietDeal}', 'Example Warehouse', '${partner}'),
			('${paidDeal}', 'Example Clinic (North)', '${partner}'),
			('${owedDeal}', 'Example Office', '${partner}'),
			('${shortDeal}', 'Example Lab', '${partner}'),
			('${answeredDeal}', 'Example Garage', '${partner}'),
			('${unpricedDeal}', 'Example Studio', '${partner}'),
			('${closedDeal}', 'Example Shop', '${partner}'),
			('${laterQuietDeal}', 'Example Mill', '${partner}'),
			('${invoicedDeal}', 'Example Loft', '${partner}'),
			('${backdatedDeal}', 'Example Bakery', '${partner}'),
			('${sameDayDeal}', 'Example Salon', '${partner}'),
			('${backdatedInvoiceDeal}', 'Example Depot', '${partner}'),
			('${laterInvoicedDeal}', 'Example Barn', '${partner}'),
			('${closedAfterInvoiceDeal}', 'Example Annex', '${partner}'),
			('${importedDeal}', 'Example Tower', '${partner}'),
			('${laterImportedDeal}', 'Example Plaza', '${partner}');
		insert into phase (slug, label) values ('loi', 'LOI'), ('closed', 'Closed'), ('invoiced', 'Invoiced');
		${move(closedDeal, "closed", "2026-12-18T15:00Z")}
		${move(laterQuietDeal, "closed", "2026-12-18T15:00Z")}
		${move(laterQuietDeal, "invoiced", "2026-12-22T15:00Z")}
		${move(backdatedDeal, "closed", "2026-11-02T15:00Z")}
		${move(backdatedDeal, "loi", "2026-11-10T15:00Z")}
		${move(backdatedDeal, "closed", "2026-12-18T06:00Z", "2026-12-22T15:00Z")}
		${move(sameDayDeal, "closed", "2026-12-18T15:00Z")}
		${move(closedAfterInvoiceDeal, "invoiced", "2026-12-10T15:00Z")}
		${move(closedAfterInvoiceDeal, "closed", "2026-12-18T15:00Z")}
		${[importedDeal, laterImportedDeal].map((deal) => move(deal, "loi", "2026-12-18T15:00Z")).join("")}
		insert into imported_deal_board (deal_id, phase, phase_at, outcome, closed_on) values
			('${importedDeal}', 'invoiced', '2026-12-18T15:00Z', 'won', '2026-12-18'),
			('${laterImportedDeal}', 'invoiced', '2026-12-18T15:00Z', 'won', '2026-12-18');
		insert into commission (deal_id, gross) values ('${paidDeal}', 1000), ('${owedDeal}', 1000), ('${shortDeal}', 1000), ('${unpricedDeal}', null), ('${invoicedDeal}', 1000), ('${backdatedInvoiceDeal}', 1000), ('${laterInvoicedDeal}', 1000);
		insert into commission_payment (deal_id, amount, invoiced_on, received_on) values
			('${paidDeal}', 600, '2026-11-01', '2026-11-20'), ('${paidDeal}', 400, '2026-11-01', '2026-12-09'),
			('${owedDeal}', 600, '2026-11-01', '2026-11-20'), ('${owedDeal}', 400, '2026-11-01', null),
			('${shortDeal}', 600, '2026-11-01', '2026-11-20'),
			('${unpricedDeal}', 600, '2026-11-01', '2026-11-20'),
			('${invoicedDeal}', 1000, '2026-11-01', null),
			('${backdatedInvoiceDeal}', 1000, '2026-12-18', null),
			('${laterInvoicedDeal}', 1000, '2026-12-18', null);
		update deal_invoice set recorded_at = case deal_id when '${backdatedInvoiceDeal}' then '2026-12-22T15:00Z'
			else (invoiced_on + time '15:00') at time zone 'UTC' end;
		${mail(firstAsk, "2026-08-25T15:00Z", "loi-thread", "broker@example.test")}
		${mail(laterAsk, "2026-08-26T15:00Z", "loi-thread", "broker@example.test")}
		${mail(answered, "2026-09-01T15:00Z", "answered-thread", "broker@example.test")}
		${mail(partnerReply, "2026-09-02T15:00Z", "answered-thread", "partner@example.test", "broker@example.test")}
		${mail(earlierNote, "2026-09-30T15:00Z", "open-thread", "partner@example.test")}
		${mail(open, "2026-10-01T15:00Z", "open-thread", "broker@example.test")}
		${mail(nudge, "2026-10-02T15:00Z", "open-thread", "assistant@example.test", "broker@example.test")}
		${mail(forward, "2026-10-03T15:00Z", "open-thread", "partner@example.test", "colleague@example.test")}
		${mail(forwardedAsk, "2026-10-04T15:00Z", "forwarded-thread", "broker@example.test")}
		${mail(colleagueForward, "2026-10-05T15:00Z", "forwarded-thread", "partner@example.test", "broker@example.test", { subject: "FW: Example LOI" })}
		${mail(handedAsk, "2026-10-04T15:00Z", "handed-thread", "broker@example.test")}
		${mail(handoff, "2026-10-05T15:00Z", "handed-thread", "partner@example.test", "colleague@example.test", { subject: "RE: Example LOI", cc: "broker@example.test" })}
		insert into activity_about (activity_id, deal_id)
			select id, case when id in ('${answered}', '${partnerReply}') then '${answeredDeal}'::uuid else '${quietDeal}'::uuid end
			from activity where kind = 'email';
		${mail(siblingAsk, "2026-10-06T15:00Z", "tour-thread", "broker@example.test")}
		${mail(siblingReply, "2026-10-07T15:00Z", "new-times-thread", "partner@example.test", "broker@example.test", { subject: "Updated tour times" })}
		${mail(otherDealAsk, "2026-10-06T15:00Z", "survey-thread", "broker@example.test")}
		${mail(otherDealReply, "2026-10-07T15:00Z", "parking-thread", "partner@example.test", "broker@example.test", { subject: "Parking count" })}
		insert into activity_about (activity_id, deal_id) values
			('${siblingAsk}', '${owedDeal}'), ('${siblingReply}', '${owedDeal}'),
			('${otherDealAsk}', '${shortDeal}'), ('${otherDealReply}', '${unpricedDeal}');
		${docWork(1, "deal_quiet", "deal", quietDeal, "Follow up with the client on the warehouse", "2026-12-17T08:00Z")}
		${docWork(2, "deal_quiet", "deal", quietDeal, "Example Warehouse: follow up with the client", "2026-12-18T08:00Z")}
		${docWork(3, "deal_quiet", "deal", quietDeal, "Follow up with the client on the warehouse listing", "2026-12-19T08:00Z")}
		${docWork(4, "deal_no_next_step", "deal", quietDeal, "No next step after the listing email", "2026-12-17T08:00Z")}
		${docWork(5, "email_unanswered", "activity", firstAsk, "Reply to the broker on the LOI", "2026-12-17T08:00Z")}
		${docWork(6, "email_unanswered", "activity", laterAsk, "Unanswered LOI email from the broker", "2026-12-18T08:00Z")}
		${docWork(7, "email_unanswered", "activity", answered, "Reply to the broker on the answered thread", "2026-12-17T08:00Z")}
		${docWork(8, "email_unanswered", "activity", open, "Reply to the broker on the open thread", "2026-12-17T08:00Z")}
		${docWork(9, "deal_quiet", "deal", paidDeal, "Confirm the $400 split payment arrived", "2026-12-20T08:00Z")}
		${docWork(10, "deal_no_next_step", "deal", paidDeal, "Confirm the rent start for Jan 1", "2026-12-20T08:00Z")}
		${docWork(11, "deal_quiet", "deal", owedDeal, "Confirm the $400 commission payment arrived", "2026-12-20T08:00Z")}
		${docWork(12, "deal_quiet", "deal", shortDeal, "Ask about the rest of the commission", "2026-12-20T08:00Z")}
		${docWork(13, "deal_quiet", "deal", unpricedDeal, "Confirm the commission payment arrived", "2026-12-20T08:00Z")}
		${docWork(14, "deal_note_added", "deal", paidDeal, "Send the rent invoice", "2026-12-20T08:00Z")}
		${docWork(15, "deal_quiet", "deal", closedDeal, "Follow up with the landlord", "2026-12-17T08:00Z")}
		${docWork(16, "deal_note_added", "deal", closedDeal, "Send the closing gift", "2026-12-17T08:00Z")}
		${docWork(17, "deal_quiet", "deal", laterQuietDeal, "Ask the tenant about the move", "2026-12-20T08:00Z")}
		${docWork(18, "deal_quiet", "deal", invoicedDeal, "Follow up with the landlord", "2026-10-20T08:00Z")}
		${docWork(19, "deal_note_added", "deal", paidDeal, "Confirm the security deposit was received", "2026-12-20T08:00Z")}
		${docWork(20, "deal_quiet", "deal", backdatedDeal, "Follow up with the landlord", "2026-12-20T08:00Z")}
		${docWork(21, "deal_quiet", "deal", sameDayDeal, "Ask the tenant about the move", "2026-12-18T20:00Z")}
		${docWork(22, "deal_quiet", "deal", backdatedInvoiceDeal, "Follow up with the landlord", "2026-12-20T08:00Z")}
		${docWork(23, "deal_quiet", "deal", laterInvoicedDeal, "Ask the tenant about the move", "2026-12-18T20:00Z")}
		${docWork(24, "deal_quiet", "deal", closedAfterInvoiceDeal, "Follow up with the landlord", "2026-12-15T08:00Z")}
		${docWork(25, "deal_quiet", "deal", importedDeal, "Follow up with the landlord", "2026-12-18T20:00Z")}
		${docWork(26, "deal_quiet", "deal", laterImportedDeal, "Ask the tenant about the move", "2026-12-20T08:00Z")}
		${docWork(27, "email_unanswered", "activity", siblingAsk, "Reply to the broker about tour times", "2026-12-17T08:00Z")}
		${docWork(28, "email_unanswered", "activity", otherDealAsk, "Reply to the broker about the survey", "2026-12-17T08:00Z")}
		${[...paymentThreads, openStep].map((activity) => mail(activity, "2026-10-01T15:00Z", activity, "broker@example.test")).join("")}
		insert into activity_about (activity_id, deal_id) values ('${openStep}', '${quietDeal}'),
			${paymentThreads.map((activity) => `('${activity}','${paidDeal}')`).join(",")};
		${answeredThreads.join("")}
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, what, owner_party_id, created_at)
			values ('${ownStep}', 'next_step', '${ownStep}', 'email', 'Any update?', 'old_system', '${answeredDeal}', 'Follow up with Casey on the LOI', '${partner}', '2026-09-01T16:00Z'),
				('${openStep}', 'next_step', '${openStep}', 'email', 'Any update?', 'old_system', '${quietDeal}', 'Answer the broker on the open thread', '${partner}', '2026-10-01T16:00Z'),
				('${paidStep}', 'next_step', '${paidStep}', 'email', 'Any update?', 'old_system', '${paidDeal}', 'Confirm the $400 commission split was received', '${partner}', '2026-12-20T08:00Z'),
				('${rentStep}', 'next_step', '${rentStep}', 'email', 'Any update?', 'old_system', '${paidDeal}', 'Confirm the rent start for Jan 1', '${partner}', '2026-12-20T08:00Z'),
				('${rentInvoiceStep}', 'next_step', '${rentInvoiceStep}', 'email', 'Any update?', 'old_system', '${paidDeal}', 'Send the rent invoice', '${partner}', '2026-12-20T08:00Z'),
				('${rentAndCommissionStep}', 'next_step', '${rentAndCommissionStep}', 'email', 'Any update?', 'old_system', '${paidDeal}', 'Confirm the rent invoice and the commission payment', '${partner}', '2026-12-20T08:00Z'),
				('${commissionAgreementStep}', 'next_step', '${commissionAgreementStep}', 'email', 'Any update?', 'old_system', '${paidDeal}', 'Send the commission agreement', '${partner}', '2026-12-20T08:00Z');
		${payments.map((step) => nextStep(step, "old_system", paidDeal)).join("")}
		set local engine.job = 'doc_work';
		${docAsks.map((step) => nextStep(step, "doc_work", answeredDeal)).join("")}
		insert into proposal (id, kind, activity_id, activity_kind, evidence, proposed_by_job, deal_id, what, owner_party_id, created_at)
			values ('${answeredStep}', 'next_step', '${answered}', 'email', 'Any update?', 'doc_work', '${answeredDeal}', 'Answer the broker', '${partner}', '2026-09-01T16:00Z'),
				('${olderDocStep}', 'next_step', '${open}', 'email', 'Any update?', 'doc_work', '${quietDeal}', 'Follow up with the client', '${partner}', '2026-12-17T08:00Z'),
				('${docStep}', 'next_step', '${open}', 'email', 'Any update?', 'doc_work', '${quietDeal}', 'Example Warehouse: follow up with the client', '${partner}', '2026-12-18T08:00Z');
		set local engine.job = 'old_system';
		insert into reply_draft (id, email_activity_id, owner_user_id, proposed_by_job, subject, body, evidence, created_at)
			values ('${answeredDraft}', '${answered}', '${partner}', 'old_system', 'Re: Example LOI', 'Thanks.', 'Any update?', '2026-12-20T08:00Z'),
				('${openDraft}', '${open}', '${partner}', 'old_system', 'Re: Example LOI', 'Thanks.', 'Any update?', '2026-12-20T08:00Z'),
				('${forwardedDraft}', '${forwardedAsk}', '${partner}', 'old_system', 'Re: Example LOI', 'Thanks.', 'Any update?', '2026-12-20T08:00Z'),
				('${handedDraft}', '${handedAsk}', '${partner}', 'old_system', 'Re: Example LOI', 'Thanks.', 'Any update?', '2026-12-20T08:00Z'),
				('${siblingDraft}', '${siblingAsk}', '${partner}', 'old_system', 'Re: Example LOI', 'Thanks.', 'Any update?', '2026-12-20T08:00Z'),
				('${otherDealDraft}', '${otherDealAsk}', '${partner}', 'old_system', 'Re: Example LOI', 'Thanks.', 'Any update?', '2026-12-20T08:00Z');
	`);
});
after(cleanup);

async function read(path: string) {
	const response = await request({ user: "partner_a" }, path, {
		method: "GET",
	});
	assert.equal(response.status, 200, await response.clone().text());
	const body: unknown = await response.json();
	assert.ok(isArguments(body));
	return body;
}

function ids(items: unknown) {
	assert.ok(Array.isArray(items));
	return items.filter(isArguments);
}

const standing = [
	3, 4, 6, 8, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 26, 28,
].map(work);

test("Doc work shows only the newest copy per record or thread and drops answered threads, paid commission prompts and a quiet follow-up from before its deal's close was recorded", async () => {
	const ready = ids((await read("doc/work/ready")).items).map(
		(item) => item.id,
	);
	assert.deepEqual(ready.sort(), [...standing].sort());
	const ranked = ids((await read("doc/work/ranked")).items)
		.filter((row) => row.kind === "doc_work")
		.map((row) => (row.record as { ref: { id: string } }).ref.id);
	assert.deepEqual(ranked.sort(), [...standing].sort());
});

async function homeDecisions() {
	const { inbox } = await read(
		"home/inbox?view=dashboard&contract=home-inbox.v6",
	);
	assert.ok(isArguments(inbox));
	return ids(inbox.items).flatMap((card) => [
		...(typeof card.reply_draft_id === "string" ? [card.reply_draft_id] : []),
		...ids(card.suggestions ?? []).map(({ id }) => id),
	]);
}

const shownTitles = (shown: unknown[], steps: { id: string; what: string }[]) =>
	steps.filter(({ id }) => shown.includes(id)).map(({ what }) => what);

test("a reply to the asker leaves every suggested next step on the thread", async () => {
	assert.deepEqual(shownTitles(await homeDecisions(), docAsks), replyAsks);
});

test("a paid commission settles only prompts that ask about nothing but its own payment", async () => {
	assert.deepEqual(shownTitles(await homeDecisions(), payments), otherPayments);
});

test("Home leaves out drafts a later partner reply answered, on that thread or a sibling one about the deal, paid commission prompts and repeated Doc follow-ups", async () => {
	const listed = new Set<unknown>(
		[...docAsks, ...payments].map(({ id }) => id),
	);
	const shown = (await homeDecisions()).filter((id) => !listed.has(id));
	assert.deepEqual(
		shown.sort(),
		[
			ownStep,
			answeredStep,
			openStep,
			rentStep,
			rentInvoiceStep,
			rentAndCommissionStep,
			commissionAgreementStep,
			docStep,
			openDraft,
			forwardedDraft,
			handedDraft,
			otherDealDraft,
		].sort(),
	);
});

async function releasedSources() {
	const released = await nextPartnerRead(readerUrl, "partner_a", (tx, user) =>
		readReleasedAttention(tx, user ?? "", "2026-12-24T15:00:00Z"),
	);
	return released.map(({ source_id }) => source_id);
}

test("the attention badge leaves out answered drafts and the older copy of a repeated Doc follow-up", async () => {
	const sources = await releasedSources();
	for (const gone of [answeredDraft, siblingDraft, olderDocStep])
		assert.equal(sources.includes(gone), false, gone);
	for (const kept of [
		answeredStep,
		openStep,
		docStep,
		openDraft,
		forwardedDraft,
		otherDealDraft,
	])
		assert.equal(sources.includes(kept), true, kept);
});

test("snoozing the shown copy of a repeated Doc follow-up does not release the older copy", async () => {
	await db.query(`
		set local engine.user_id = '${partner}';
		insert into home_mark (user_id, proposal_id, disposition, snoozed_until)
			values ('${partner}', '${docStep}', 'snoozed', '2027-01-04T15:00Z');
	`);
	const sources = await releasedSources();
	for (const held of [olderDocStep, docStep])
		assert.equal(sources.includes(held), false, held);
});

test("a newer copy decided by the partner still replaces the older ready copy", async () => {
	await db.query(`
		set local engine.job = 'old_system';
		update doc_work set state = 'rejected', reject_reason = 'not_needed', decided_at = now(),
			decided_by_user_id = '${partner}' where id = '${work(3)}';
	`);
	const ready = ids((await read("doc/work/ready")).items).map(
		(item) => item.id,
	);
	assert.equal(ready.includes(work(2)), false);
	assert.equal(ready.includes(work(1)), false);
});
