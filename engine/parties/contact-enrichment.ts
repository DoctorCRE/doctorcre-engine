import { Hono } from "hono";
import { sql, type Transaction } from "kysely";
import { z } from "zod";
import { Refusal, refuse } from "../answer.ts";
import type { JsonObject } from "../database.d.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import { isStoredText, isUuid } from "../request-shape.ts";
import { SaveRefusal } from "../save.ts";
import { lock, lockAddress, phoneNumber } from "./contact.ts";

const uuid = z.string().refine(isUuid).toLowerCase();
const contactText = z.string().trim().refine(isStoredText);
const enrichment = z
	.strictObject({
		idempotency_key: uuid,
		activity_id: uuid,
		email: contactText.toLowerCase().optional(),
		phone: contactText.optional(),
		email_label: z.enum(["work", "personal"]).default("work"),
		phone_label: z.enum(["work", "mobile", "home"]).default("work"),
	})
	.refine(({ email, phone }) => email !== undefined || phone !== undefined);

function parseEnrichment(party_id: string, body: JsonObject) {
	const parsed = enrichment.safeParse(body);
	if (!parsed.success)
		return new Refusal(400, "invalid_field_value", {
			fields: parsed.error.issues.flatMap((issue) => issue.path.map(String)),
		});
	const { phone: typedPhone, ...request } = parsed.data;
	const phone = typedPhone === undefined ? null : phoneNumber(typedPhone);
	if (phone === undefined)
		return new Refusal(400, "invalid_field_value", { fields: ["phone"] });
	return { ...request, party_id, phone };
}

type Enrichment = Exclude<ReturnType<typeof parseEnrichment>, Refusal>;
type Status = "added" | "already_present" | "unchanged";
type ContactState = {
	valid: boolean;
	internal: boolean;
	other_party: boolean;
	already_present: boolean;
	has_primary: boolean;
};

function rejectContact(
	error:
		| "party_not_on_activity"
		| "internal_or_automated_address"
		| "contact_not_in_email"
		| "contact_belongs_to_other_party",
) {
	const status = error === "contact_belongs_to_other_party" ? 409 : 422;
	throw new SaveRefusal(new Refusal(status, "invalid_field_value", { error }));
}

async function sourceMail(
	tx: Transaction<DB>,
	{ activity_id, party_id, email }: Enrichment,
) {
	const {
		rows: [source],
	} = await sql<{
		body: string;
		header_matches: boolean | null;
		associated: boolean;
	}>`
		select e.body, (e.sender = ${email ?? null} or exists (
			select from email_recipient r where r.activity_id = e.activity_id and r.address = ${email ?? null}
		)) as header_matches, exists (
			select from activity_about a where a.activity_id = e.activity_id and (
				a.party_id = ${party_id} or exists (
					select from deal_party dp where dp.deal_id = a.deal_id and (
						dp.party_id = ${party_id} or exists (
							select from party_company pc where pc.ended_on is null and (
								(pc.person_id = ${party_id} and pc.company_id = dp.party_id)
								or (pc.company_id = ${party_id} and pc.person_id = dp.party_id)
							)
						)
					)
				)
			)
		) as associated
		from email e where e.activity_id = ${activity_id} limit 1
	`.execute(tx);
	if (!source) throw new SaveRefusal(new Refusal(404, "not_found"));
	if (!source.associated) rejectContact("party_not_on_activity");
	return source;
}

const automatedSender =
	/^(?:no-reply|noreply|do-not-reply|donotreply|postmaster|mailer-daemon|bounce)(?:[+._-]|@)/;
const bodyAddress =
	/(?<![a-z0-9.!#$%&'*+/=?^_`{|}~-])[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/g;

async function enrichEmail(
	tx: Transaction<DB>,
	{ party_id, email, email_label }: Enrichment,
	{ body, header_matches }: Awaited<ReturnType<typeof sourceMail>>,
): Promise<Status> {
	if (!email) return "unchanged";
	const {
		rows: [address],
	} = await sql<ContactState>`
		select pg_input_is_valid(${email}, 'email_address') as valid,
			exists (select from party_email pe join app_user u on u.id = pe.party_id
				where pe.label = 'work' and split_part(pe.address, '@', 2) = split_part(${email}, '@', 2)) as internal,
			exists (select from party_email where address = ${email} and party_id <> ${party_id}) as other_party,
			exists (select from party_email where address = ${email} and party_id = ${party_id}) as already_present,
			exists (select from party_email where party_id = ${party_id} and is_primary) as has_primary
		limit 1
	`.execute(tx);
	if (!address?.valid)
		throw new SaveRefusal(
			new Refusal(400, "invalid_field_value", { fields: ["email"] }),
		);
	if (address.internal || automatedSender.test(email))
		rejectContact("internal_or_automated_address");
	if (
		!header_matches &&
		!body.toLowerCase().match(bodyAddress)?.includes(email)
	)
		rejectContact("contact_not_in_email");
	if (address.other_party) rejectContact("contact_belongs_to_other_party");
	if (address.already_present) return "already_present";
	await tx
		.insertInto("party_email")
		.values({
			party_id,
			address: email,
			label: email_label,
			is_primary: !address.has_primary,
			changed_at: sql<string>`now()`,
		})
		.execute();
	return "added";
}

function phoneInBody(body: string, number: string) {
	const digits = number.slice(1);
	// Consume whole digit groups so a reference number cannot ground a shorter phone.
	return (body.match(/[0-9](?:[ \t\u00a0().-]*[0-9])*/g) ?? []).some(
		(group) => {
			const found = group.replace(/[^0-9]/g, "");
			return (
				found === digits ||
				(number.startsWith("+1") && found === digits.slice(1))
			);
		},
	);
}

async function enrichPhone(
	tx: Transaction<DB>,
	{ party_id, phone, phone_label }: Enrichment,
	body: string,
): Promise<Status> {
	if (!phone) return "unchanged";
	const { number, extension } = phone;
	await lock(tx, `phone:${number}`);
	const {
		rows: [contact],
	} = await sql<ContactState>`
		select pg_input_is_valid(${number}, 'phone_number') as valid,
			exists (select from party_phone p join app_user u on u.id = p.party_id
				where p.number = ${number}) as internal,
			exists (select from party_phone where number = ${number} and party_id <> ${party_id}) as other_party,
			exists (select from party_phone where number = ${number} and party_id = ${party_id}
				and extension is not distinct from ${extension}) as already_present,
			exists (select from party_phone where party_id = ${party_id} and is_primary) as has_primary
		limit 1
	`.execute(tx);
	if (!contact?.valid)
		throw new SaveRefusal(
			new Refusal(400, "invalid_field_value", { fields: ["phone"] }),
		);
	if (contact.internal) rejectContact("internal_or_automated_address");
	if (!phoneInBody(body, number)) rejectContact("contact_not_in_email");
	if (contact.other_party) rejectContact("contact_belongs_to_other_party");
	if (contact.already_present) return "already_present";
	await tx
		.insertInto("party_phone")
		.values({
			party_id,
			number,
			extension,
			label: phone_label,
			is_primary: !contact.has_primary,
			changed_at: sql<string>`now()`,
		})
		.execute();
	return "added";
}

async function saveEnrichment(tx: Transaction<DB>, request: Enrichment) {
	const { party_id, email, phone } = request;
	// Lead promotion and partner edits take the address before the party row.
	if (email) await lockAddress(tx, email);
	const party = await tx
		.selectFrom("party")
		.select("id")
		.where("id", "=", party_id)
		.forNoKeyUpdate()
		.executeTakeFirst();
	if (!party) throw new SaveRefusal(new Refusal(404, "not_found"));
	const source = await sourceMail(tx, request);
	const email_status = await enrichEmail(tx, request, source);
	const phone_status = await enrichPhone(tx, request, source.body);
	return { party_id, email_status, phone_status, email: email ?? null, phone };
}

export const contactEnrichment = new Hono<NextSaveEnv>().post(
	"/parties/:party/contact-enrichment",
	async (c): Promise<Response> => {
		const stamp = c.get("stamp");
		if (stamp?.job !== "mail_capture" || !stamp.for_user)
			return refuse(c, new Refusal(403, "unknown_job"));
		const party = c.req.param("party");
		if (!isUuid(party)) return refuse(c, new Refusal(404, "not_found"));
		// The same email can be routed independently from two mailboxes.
		c.set("stamp", { job: "mail_capture" });
		return answerNextSave(
			c,
			"enrich-party-contact",
			(body) => parseEnrichment(party.toLowerCase(), body),
			saveEnrichment,
		);
	},
);
