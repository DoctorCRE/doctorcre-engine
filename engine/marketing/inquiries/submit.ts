import type { z } from "zod";
import { keyedDigest, readForm } from "../../client-portal/session.ts";
import { verifyTurnstile } from "../../client-portal/turnstile.ts";
import { type InquiryForm, nonceShape, openForm } from "./form-cookie.ts";
import { type InquiryField, inquiryInput } from "./input.ts";
import {
	type FieldTexts,
	freshForm,
	type InquiryBindings,
	pageText,
	plainPage,
	refillForm,
	thanksRedirect,
} from "./page.ts";
import { recordInquiry } from "./record.ts";

const fields = [
	"name",
	"email",
	"phone",
	"practice_name",
	"city",
	"timing",
	"note",
] as const satisfies readonly InquiryField[];
const controls = new Set(["nonce", "website", "cf-turnstile-response"]);

type Posted = {
	code: string;
	ip: string;
	form: FormData | undefined;
	values: FieldTexts;
};

function typedValues(form: FormData | undefined): FieldTexts {
	const values: FieldTexts = {};
	for (const name of fields) {
		const value = form?.get(name);
		if (typeof value === "string") values[name] = value;
	}
	return values;
}

function fieldErrors(error: z.ZodError) {
	const errors: FieldTexts = {};
	for (const issue of error.issues) {
		const name = fields.find((field) => field === issue.path[0]);
		if (name) errors[name] ??= issue.message;
	}
	return errors;
}

async function isLimited(env: InquiryBindings, ip: string) {
	const key = await keyedDigest(env.INQUIRY_FORM_SECRET, "ip", ip);
	return !(await env.INQUIRY_SUBMIT_LIMIT.limit({ key })).success;
}

// The cookie has not been opened yet, so the page reuses the posted nonce.
function limited(env: InquiryBindings, posted: Posted) {
	const nonce = posted.form?.get("nonce");
	return refillForm(
		env,
		{ code: posted.code, values: posted.values, notice: pageText.tooMany },
		typeof nonce === "string" && nonceShape.test(nonce) ? nonce : "",
		429,
	);
}

async function isPerson(
	env: InquiryBindings,
	posted: Posted,
	sealed: InquiryForm,
	siteverify?: typeof fetch,
) {
	const token = posted.form?.get("cf-turnstile-response");
	if (typeof token !== "string" || !token || token.length > 2048) return false;
	return verifyTurnstile(
		{
			secret: env.INQUIRY_TURNSTILE_SECRET,
			token,
			ip: posted.ip,
			hostname: new URL(env.MARKETING_INQUIRY_ORIGIN).hostname,
			nonce: sealed.nonce,
			action: "marketing_inquiry",
		},
		siteverify,
	);
}

function formFields(form: FormData) {
	return Object.fromEntries(
		[...form.entries()].filter(([name]) => !controls.has(name)),
	);
}

async function save(env: InquiryBindings, posted: Posted, sealed: InquiryForm) {
	const view = { code: posted.code, values: posted.values };
	const parsed = inquiryInput.safeParse(
		formFields(posted.form ?? new FormData()),
	);
	if (!parsed.success)
		return refillForm(
			env,
			{
				...view,
				notice: pageText.fixFields,
				errors: fieldErrors(parsed.error),
			},
			sealed.nonce,
			400,
		);
	const writer = env.DATABASE_WRITER;
	const outcome = writer
		? await recordInquiry(writer.connectionString, {
				...parsed.data,
				submission_id: sealed.submission_id,
				code: posted.code,
			})
		: "failed";
	if (outcome === "gone") return plainPage(404, pageText.notAvailable);
	if (outcome === "failed")
		return refillForm(
			env,
			{ ...view, notice: pageText.notSaved },
			sealed.nonce,
			503,
		);
	return thanksRedirect(posted.code);
}

// The gates run cheapest first and all finish before the database is touched.
export async function submitInquiry(
	request: Request,
	env: InquiryBindings,
	code: string,
	siteverify?: typeof fetch,
) {
	if (request.headers.get("origin") !== env.MARKETING_INQUIRY_ORIGIN)
		return plainPage(403, pageText.wrongPlace);
	const ip = request.headers.get("cf-connecting-ip") ?? "";
	const form = await readForm(request);
	const posted: Posted = { code, ip, form, values: typedValues(form) };
	if (await isLimited(env, ip)) return limited(env, posted);
	const sealed = await openForm(request, env.INQUIRY_FORM_SECRET);
	const view = { code, values: posted.values };
	if (!sealed || sealed.code !== code || sealed.nonce !== form?.get("nonce"))
		return freshForm(env, { ...view, notice: pageText.expired }, 422);
	if (!(await isPerson(env, posted, sealed, siteverify)))
		return freshForm(env, { ...view, notice: pageText.notPerson }, 422);
	if (form?.get("website")) return thanksRedirect(code);
	return save(env, posted, sealed);
}
