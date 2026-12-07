import { html, raw } from "hono/html";
import type { HtmlEscapedString } from "hono/utils/html";
import { randomToken } from "../../client-portal/session.ts";
import { nextTransaction } from "../../next-connection.ts";
import { clearedForm, issueForm } from "./form-cookie.ts";
import { type InquiryField, leaseTimings } from "./input.ts";

export type InquiryBindings = {
	MARKETING_INQUIRY_ORIGIN: string;
	INQUIRY_TURNSTILE_SITE_KEY: string;
	INQUIRY_TURNSTILE_SECRET: string;
	INQUIRY_FORM_SECRET: string;
	INQUIRY_SUBMIT_LIMIT: Pick<RateLimit, "limit">;
	MARKETING_INQUIRY_DISCLOSURE?: string | undefined;
	DATABASE?: { connectionString: string } | undefined;
	DATABASE_WRITER?: { connectionString: string } | undefined;
};

type Offer = { label: string; ask: string };
type Markup = HtmlEscapedString | Promise<HtmlEscapedString>;

export type FieldTexts = Partial<Record<InquiryField, string>>;

export type FormView = {
	code: string;
	offer?: Offer;
	values?: FieldTexts;
	errors?: FieldTexts;
	notice?: string;
};

export const pageText = {
	notAvailable: "This page isn't available.",
	unavailableNow: "This page isn't available right now.",
	wrongPlace: "This form can't be sent from here.",
	tooMany: "Too many tries. Wait a minute and send again.",
	expired: "This form expired. Send it again.",
	notPerson: "We couldn't confirm you're a person. Try again.",
	notSaved: "We couldn't save this. Try again in a few minutes.",
	fixFields: "Check the fields marked below and send again.",
	thanks: "Thanks. Your advisor will be in touch.",
	consent: "By sending this you agree to be contacted about your request.",
};

const styles = `*{box-sizing:border-box}
body{margin:0;background:#f7f5f0;color:#1d2a33;font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:30rem;margin:0 auto;padding:24px 16px 40px}
h1{font-size:1.5rem;line-height:1.25;margin:0 0 8px}
.ask{margin:0 0 24px}
.field{margin:0 0 16px}
label{display:block;font-weight:600;margin:0 0 4px}
input,select,textarea{width:100%;min-height:44px;padding:10px 12px;font:inherit;font-size:16px;border:1px solid #8a969e;border-radius:8px;background:#fff;color:inherit}
textarea{min-height:96px;resize:vertical}
[aria-invalid=true]{border-color:#b3261e}
.hint{margin:-8px 0 16px;color:#4a5963;font-size:.9375rem}
.error{margin:4px 0 0;color:#b3261e;font-size:.9375rem}
.summary{border:2px solid #b3261e;border-radius:8px;padding:12px 16px;margin:0 0 24px;background:#fff}
.summary:focus{outline:3px solid #0f4c5c;outline-offset:2px}
.summary p,.summary ul{margin:0}
.summary ul{padding-left:20px}
.trap{position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden}
.cf-turnstile{margin:0 0 16px;min-height:65px}
button{width:100%;min-height:48px;border:0;border-radius:8px;background:#0f4c5c;color:#fff;font:inherit;font-weight:700;cursor:pointer}
.consent{margin:12px 0 0;color:#4a5963;font-size:.875rem}
.disclosure{margin:32px 0 0;padding:16px 0 0;border-top:1px solid #d6d1c6;color:#4a5963;font-size:.8125rem}`;

function securityHeaders(styleNonce = randomToken(16)) {
	return new Headers({
		"Cache-Control": "no-store",
		"Referrer-Policy": "no-referrer",
		"X-Content-Type-Options": "nosniff",
		"Content-Security-Policy": `default-src 'none'; script-src https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; style-src 'nonce-${styleNonce}'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
	});
}

type PageExtras = { disclosure?: string | undefined; cookie?: string };

// The licensed brokerage's required line; DoctorCRE itself is not a brokerage.
const disclosureOf = (env: InquiryBindings) =>
	env.MARKETING_INQUIRY_DISCLOSURE?.trim() || undefined;

async function page(
	status: number,
	title: string,
	body: Markup,
	{ disclosure, cookie }: PageExtras = {},
) {
	const styleNonce = randomToken(16);
	const footer = disclosure
		? html`<footer class="disclosure">${disclosure}</footer>`
		: "";
	const document =
		await html`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><style nonce="${styleNonce}">${raw(styles)}</style></head><body><main>${body}${footer}</main></body></html>`;
	const headers = securityHeaders(styleNonce);
	headers.set("Content-Type", "text/html; charset=utf-8");
	if (cookie) headers.append("Set-Cookie", cookie);
	return new Response(document.toString(), { status, headers });
}

export const plainPage = (status: number, message: string) =>
	page(status, message, html`<h1>${message}</h1>`);

export function thanksRedirect(code: string) {
	const headers = securityHeaders();
	headers.set("Location", `/inquire/${code}/thanks`);
	headers.append("Set-Cookie", clearedForm);
	return new Response(null, { status: 303, headers });
}

function summary({ notice, errors = {} }: FormView) {
	const messages = Object.values(errors);
	if (!notice && !messages.length) return "";
	return html`<div class="summary" role="alert" tabindex="-1" autofocus>${notice ? html`<p>${notice}</p>` : ""}${messages.length ? html`<ul>${messages.map((message) => html`<li>${message}</li>`)}</ul>` : ""}</div>`;
}

function control(name: InquiryField, view: FormView, attributes: Markup) {
	const error = view.errors?.[name];
	const described = error
		? html` aria-invalid="true" aria-describedby="${name}-error"`
		: "";
	const value = view.values?.[name] ?? "";
	if (name === "note")
		return html`<textarea id="note" name="note" maxlength="2000"${described}>${value}</textarea>`;
	if (name === "timing")
		return html`<select id="timing" name="timing"${described}><option value="">Choose one</option>${Object.entries(
			leaseTimings,
		).map(
			([slug, label]) =>
				html`<option value="${slug}"${slug === value ? " selected" : ""}>${label}</option>`,
		)}</select>`;
	return html`<input id="${name}" name="${name}" value="${value}"${attributes}${described}>`;
}

function field(
	name: InquiryField,
	label: string,
	view: FormView,
	attributes: Markup = html``,
) {
	const error = view.errors?.[name];
	return html`<div class="field"><label for="${name}">${label}</label>${control(name, view, attributes)}${error ? html`<p class="error" id="${name}-error">${error}</p>` : ""}</div>`;
}

function formBody(view: FormView, nonce: string, siteKey: string) {
	return html`${view.offer ? html`<h1>${view.offer.label}</h1><p class="ask">${view.offer.ask}</p>` : html`<h1>Send your request</h1>`}${summary(view)}<form method="post" action="/inquire/${view.code}" novalidate>
${field("name", "Your name", view, html` type="text" autocomplete="name" maxlength="120" required`)}
${field("email", "Email", view, html` type="email" autocomplete="email" inputmode="email" maxlength="254"`)}
${field("phone", "Phone", view, html` type="tel" autocomplete="tel" inputmode="tel"`)}
<p class="hint">Email or phone — whichever you prefer.</p>
${field("practice_name", "Practice name", view, html` type="text" autocomplete="organization" maxlength="120"`)}
${field("city", "City", view, html` type="text" autocomplete="address-level2" maxlength="80"`)}
${field("timing", "When does your lease end?", view)}
${field("note", "Anything we should know?", view)}
<input type="hidden" name="nonce" value="${nonce}">
<div class="trap" aria-hidden="true"><label for="website">Website</label><input id="website" name="website" type="text" tabindex="-1" autocomplete="off"></div>
<div class="cf-turnstile" data-sitekey="${siteKey}" data-action="marketing_inquiry" data-cdata="${nonce}"></div>
<button type="submit">Send</button>
<p class="consent">${pageText.consent}</p>
</form><script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>`;
}

// A refused submit keeps the prospect's form and its cookie, so a retry saves once.
export const refillForm = (
	env: InquiryBindings,
	view: FormView,
	nonce: string,
	status: number,
) =>
	page(
		status,
		view.offer?.label ?? "Send your request",
		formBody(view, nonce, env.INQUIRY_TURNSTILE_SITE_KEY),
		{ disclosure: disclosureOf(env) },
	);

export async function freshForm(
	env: InquiryBindings,
	view: FormView,
	status: number,
) {
	const { form, cookie } = await issueForm(env.INQUIRY_FORM_SECRET, view.code);
	return page(
		status,
		view.offer?.label ?? "Send your request",
		formBody(view, form.nonce, env.INQUIRY_TURNSTILE_SITE_KEY),
		{ disclosure: disclosureOf(env), cookie },
	);
}

function readOffer(connectionString: string, code: string) {
	return nextTransaction(connectionString, "read", (db) =>
		db
			.selectFrom("tracked_link as l")
			.innerJoin("inquiry_offer as o", "o.slug", "l.offer")
			.select(["o.label", "o.ask"])
			.where("l.code", "=", code)
			.where("o.active", "=", true)
			.executeTakeFirst(),
	);
}

export async function showForm(env: InquiryBindings, code: string) {
	if (!env.DATABASE) return plainPage(503, pageText.unavailableNow);
	const offer = await readOffer(env.DATABASE.connectionString, code);
	if (!offer) return plainPage(404, pageText.notAvailable);
	return freshForm(env, { code, offer }, 200);
}

export async function showThanks(env: InquiryBindings, code: string) {
	if (!env.DATABASE) return plainPage(503, pageText.unavailableNow);
	const offer = await readOffer(env.DATABASE.connectionString, code);
	if (!offer) return plainPage(404, pageText.notAvailable);
	return page(
		200,
		offer.label,
		html`<h1>${offer.label}</h1><p>${pageText.thanks}</p>`,
		{ disclosure: disclosureOf(env) },
	);
}
