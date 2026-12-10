import type { z } from "zod";
import { keyedDigest, readForm } from "../../client-portal/session.ts";
import { verifyTurnstile } from "../../client-portal/turnstile.ts";
import { wakePhonePush } from "../../doc-skill-push.ts";
import { failureKind } from "../../failure.ts";
import { phonePushConfig } from "../../phone-push/web-push.ts";
import { type InquiryForm, openForm } from "./form-cookie.ts";
import { briefOptInValue, type InquiryField, isChecklist } from "./input.ts";
import {
	type FieldTexts,
	freshForm,
	type InquiryBindings,
	pageText,
	plainPage,
	refillForm,
	thanksRedirect,
} from "./page.ts";
import { type InquiryPush, recordInquiry } from "./record.ts";

export type Waiter = { waitUntil(work: Promise<unknown>): void };

const fields = [
	"name",
	"email",
	"phone",
	"practice_name",
	"practice_type",
	"city",
	"timing",
	"note",
	"heard_about",
	"sms_opt_in",
	"brief_opt_in",
] as const satisfies readonly InquiryField[];
const controls = new Set([
	"nonce",
	"offer",
	"website",
	"cf-turnstile-response",
]);

function postedView(posted: Posted, sealed?: InquiryForm) {
	const offer = sealed?.code === posted.code ? sealed.offer : undefined;
	const postedOffer = posted.form?.get("offer");
	const checklist =
		isChecklist(offer?.slug) ||
		isChecklist(typeof postedOffer === "string" ? postedOffer : undefined) ||
		posted.values.brief_opt_in === briefOptInValue;
	return {
		code: posted.code,
		values: posted.values,
		...(offer ? { offer } : {}),
		...(checklist ? { checklist: true } : {}),
	};
}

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

// Rate-limited requests are rejected before the request body is read.
function limited(env: InquiryBindings, code: string) {
	return refillForm(
		env,
		{ code, values: {}, notice: pageText.tooMany },
		"",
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
			idempotencyKey: sealed.submission_id,
		},
		siteverify,
	);
}

function formFields(form: FormData) {
	return Object.fromEntries(
		[...form.entries()].filter(([name]) => !controls.has(name)),
	);
}

// A partner alert never costs the prospect their inquiry, so a bad push setup only skips it.
async function partnerPush(env: InquiryBindings): Promise<InquiryPush | null> {
	const config = await phonePushConfig(env).catch((error) => {
		console.warn("Inquiry phone push skipped:", failureKind(error));
		return null;
	});
	return config && { ...config, now: new Date() };
}

function wakeAfterCommit(env: InquiryBindings, ctx: Waiter, at: Date) {
	ctx.waitUntil(
		Promise.resolve()
			.then(() => wakePhonePush(env, at.getTime()))
			.catch((error) => {
				console.warn("Inquiry phone push wake failed:", failureKind(error));
			}),
	);
}

async function save(
	env: InquiryBindings,
	ctx: Waiter,
	posted: Posted,
	sealed: InquiryForm,
) {
	const view = postedView(posted, sealed);
	const writer = env.DATABASE_WRITER;
	const push = writer ? await partnerPush(env) : null;
	const outcome = writer
		? await recordInquiry(
				writer.connectionString,
				{
					input: formFields(posted.form ?? new FormData()),
					submission_id: sealed.submission_id,
					code: posted.code,
				},
				push,
			)
		: "failed";
	if (typeof outcome === "object")
		return refillForm(
			env,
			{
				...view,
				offer: outcome.offer,
				notice: pageText.fixFields,
				errors: fieldErrors(outcome.error),
			},
			sealed.nonce,
			400,
		);
	if (outcome === "recorded" && push) wakeAfterCommit(env, ctx, push.now);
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
	ctx: Waiter,
	code: string,
	siteverify?: typeof fetch,
) {
	if (request.headers.get("origin") !== env.MARKETING_INQUIRY_ORIGIN)
		return plainPage(403, pageText.wrongPlace);
	const ip = request.headers.get("cf-connecting-ip") ?? "";
	if (await isLimited(env, ip)) return limited(env, code);
	const form = await readForm(request);
	const posted: Posted = { code, ip, form, values: typedValues(form) };
	const sealed = await openForm(request, env.INQUIRY_FORM_SECRET);
	const view = postedView(posted, sealed);
	if (!sealed || sealed.code !== code || sealed.nonce !== form?.get("nonce"))
		return freshForm(env, { ...view, notice: pageText.expired }, 422);
	if (!(await isPerson(env, posted, sealed, siteverify)))
		return freshForm(env, { ...view, notice: pageText.notPerson }, 422);
	if (form?.get("website")) return thanksRedirect(code);
	return save(env, ctx, posted, sealed);
}
