import { html, raw } from "hono/html";
import type { HtmlEscapedString } from "hono/utils/html";
import { randomToken } from "../../client-portal/session.ts";
import type { LivePublishEnv } from "../../live/publish.ts";
import { nextTransaction } from "../../next-connection.ts";
import type { PushConfigBindings } from "../../phone-push/web-push.ts";
import { clearedForm, issueForm } from "./form-cookie.ts";
import {
	heardAboutMaxLength,
	type InquiryField,
	leaseTimings,
	smsConsentVersion,
} from "./input.ts";

export type InquiryBindings = PushConfigBindings &
	LivePublishEnv & {
		MARKETING_INQUIRY_ORIGIN: string;
		INQUIRY_TURNSTILE_SITE_KEY: string;
		INQUIRY_TURNSTILE_SECRET: string;
		INQUIRY_FORM_SECRET: string;
		INQUIRY_SUBMIT_LIMIT: Pick<RateLimit, "limit">;
		MARKETING_INQUIRY_DISCLOSURE?: string | undefined;
		MARKETING_INQUIRY_BROKERAGE?: string | undefined;
		MARKETING_INQUIRY_ADVISOR?: string | undefined;
		MARKETING_HUB_LINKS?: string | undefined;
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
	hub: "How we can help",
	consent: "By sending this you agree to be contacted about your request.",
	smsConsent:
		"I agree to receive text messages about this inquiry at the phone number I provide. Reply STOP to opt out. (optional)",
};

const styles = `*{box-sizing:border-box}
body{margin:0;background:#f7f5f0;color:#1d2a33;font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:30rem;margin:0 auto;padding:24px 16px 40px}
h1{font-size:1.5rem;line-height:1.25;margin:0 0 8px}
header{margin:0 0 24px}
.brokerage{margin:0;font-size:1.5rem;line-height:1.25;font-weight:700}
.advisor{margin:4px 0 0;color:#4a5963;font-size:.9375rem}
.hub-card{display:block;min-height:44px;margin:0 0 12px;padding:16px;border:1px solid #8a969e;border-radius:8px;background:#fff;color:inherit;text-decoration:none}
.hub-card:focus-visible{outline:3px solid #0f4c5c;outline-offset:2px}
.hub-card h2{margin:0 0 4px;color:#0f4c5c;font-size:1.125rem;line-height:1.3}
.hub-card p{margin:0}
.ask{margin:0 0 24px}
.field{margin:0 0 16px}
label{display:block;font-weight:600;margin:0 0 4px}
input,select,textarea{width:100%;min-height:44px;padding:10px 12px;font:inherit;font-size:16px;border:1px solid #8a969e;border-radius:8px;background:#fff;color:inherit}
textarea{min-height:96px;resize:vertical}
[aria-invalid=true]{border-color:#b3261e}
.hint{margin:-8px 0 16px;color:#4a5963;font-size:.9375rem}
.sms-consent{display:flex;align-items:center;gap:12px;min-height:44px;font-size:.9375rem;font-weight:400;cursor:pointer}
.sms-consent input{flex:none;width:20px;min-height:20px;margin:0;padding:0}
.error{margin:4px 0 0;color:#b3261e;font-size:.9375rem}
.summary{border:2px solid #b3261e;border-radius:8px;padding:12px 16px;margin:0 0 24px;background:#fff}
.summary:focus{outline:3px solid #0f4c5c;outline-offset:2px}
.summary p,.summary ul{margin:0}
.summary ul{padding-left:20px}
.trap{position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden}
.cf-turnstile{margin:0 0 16px;min-height:65px}
button{width:100%;min-height:48px;border:0;border-radius:8px;background:#0f4c5c;color:#fff;font:inherit;font-weight:700;cursor:pointer}
.consent{margin:12px 0 0;color:#4a5963;font-size:.875rem}
.disclosure{margin:0 0 12px;color:#4a5963;font-size:1rem;font-weight:600}`;

function securityHeaders(styleNonce = randomToken(16)) {
	return new Headers({
		"Cache-Control": "no-store",
		"Referrer-Policy": "no-referrer",
		"X-Content-Type-Options": "nosniff",
		"Content-Security-Policy": `default-src 'none'; script-src https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; style-src 'nonce-${styleNonce}'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
	});
}

const configured = (value: string | undefined) => value?.trim() || undefined;

// An advisor is never named without the brokerage, which must be the largest text on the page.
function brokerageHeader(env: InquiryBindings) {
	const brokerage = configured(env.MARKETING_INQUIRY_BROKERAGE);
	if (!brokerage) return "";
	const advisor = configured(env.MARKETING_INQUIRY_ADVISOR);
	return html`<header><p class="brokerage">${brokerage}</p>${advisor ? html`<p class="advisor">${advisor}</p>` : ""}</header>`;
}

function disclosureFooter(env: InquiryBindings) {
	const disclosure = configured(env.MARKETING_INQUIRY_DISCLOSURE);
	return disclosure
		? html`<footer class="disclosure">${disclosure}</footer>`
		: "";
}

async function page(
	status: number,
	title: string,
	body: Markup,
	cookie?: string,
) {
	const styleNonce = randomToken(16);
	const document =
		await html`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><style nonce="${styleNonce}">${raw(styles)}</style></head><body><main>${body}</main></body></html>`;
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
	const descriptions = [
		error ? `${name}-error` : "",
		name === "email" || name === "phone" ? "contact-hint" : "",
	].filter(Boolean);
	const described = html`${error ? html` aria-invalid="true"` : ""}${descriptions.length ? html` aria-describedby="${descriptions.join(" ")}"` : ""}`;
	const value = view.values?.[name] ?? "";
	if (name === "sms_opt_in")
		return html`<input id="sms_opt_in" name="sms_opt_in" type="checkbox" value="${smsConsentVersion}"${value === smsConsentVersion ? " checked" : ""}${described}>`;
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
	const input = control(name, view, attributes);
	return html`<div class="field">${name === "sms_opt_in" ? html`<label class="sms-consent" for="${name}">${input}<span>${label}</span></label>` : html`<label for="${name}">${label}</label>${input}`}${error ? html`<p class="error" id="${name}-error">${error}</p>` : ""}</div>`;
}

function formBody(view: FormView, nonce: string, env: InquiryBindings) {
	const disclosure = configured(env.MARKETING_INQUIRY_DISCLOSURE);
	return html`${brokerageHeader(env)}${view.offer ? html`<h1>${view.offer.label}</h1><p class="ask">${view.offer.ask}</p>` : html`<h1>Send your request</h1>`}${summary(view)}<form method="post" action="/inquire/${view.code}" novalidate>
${field("name", "Your name (required)", view, html` type="text" autocomplete="name" maxlength="120" required`)}
${field("email", "Email (optional)", view, html` type="email" autocomplete="email" inputmode="email" maxlength="254"`)}
${field("phone", "Phone (optional)", view, html` type="tel" autocomplete="tel" inputmode="tel"`)}
<p id="contact-hint" class="hint">Enter at least one contact method.</p>
${field("practice_name", "Practice name (optional)", view, html` type="text" autocomplete="organization" maxlength="120"`)}
${field("city", "City (optional)", view, html` type="text" autocomplete="address-level2" maxlength="80"`)}
${field("timing", "When does your lease end? (optional)", view)}
${field("note", "Anything we should know? (optional)", view)}
${field("heard_about", "Where did you first see or hear about us? (optional)", view, html` type="text" maxlength="${heardAboutMaxLength}"`)}
${field("sms_opt_in", pageText.smsConsent, view)}
<input type="hidden" name="nonce" value="${nonce}">
<div class="trap" aria-hidden="true"><label for="website">Website</label><input id="website" name="website" type="text" tabindex="-1" autocomplete="off"></div>
<div class="cf-turnstile" data-sitekey="${env.INQUIRY_TURNSTILE_SITE_KEY}" data-action="marketing_inquiry" data-cdata="${nonce}"></div>
${disclosure ? html`<p class="disclosure">${disclosure}</p>` : ""}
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
		formBody(view, nonce, env),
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
		formBody(view, form.nonce, env),
		cookie,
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
		html`${brokerageHeader(env)}<h1>${offer.label}</h1><p>${pageText.thanks}</p>${disclosureFooter(env)}`,
	);
}

const hubCode = /^[a-z0-9]{7}$/;
const hubLimit = 12;

function hubCodes(links: string | undefined) {
	const codes = (links ?? "")
		.split(",")
		.map((code) => code.trim())
		.filter((code) => hubCode.test(code));
	return [...new Set(codes)].slice(0, hubLimit);
}

function readHubOffers(connectionString: string, codes: string[]) {
	return nextTransaction(connectionString, "read", (db) =>
		db
			.selectFrom("tracked_link as l")
			.innerJoin("inquiry_offer as o", "o.slug", "l.offer")
			.select(["l.code", "o.label", "o.ask"])
			.where("l.code", "in", codes)
			.where("o.active", "=", true)
			.limit(hubLimit)
			.execute(),
	);
}

export async function showHub(env: InquiryBindings) {
	const codes = hubCodes(env.MARKETING_HUB_LINKS);
	if (!codes.length) return plainPage(404, pageText.notAvailable);
	if (!env.DATABASE) return plainPage(503, pageText.unavailableNow);
	const offers = await readHubOffers(env.DATABASE.connectionString, codes);
	const cards = codes.flatMap((code) =>
		offers.filter((offer) => offer.code === code),
	);
	if (!cards.length) return plainPage(404, pageText.notAvailable);
	return page(
		200,
		pageText.hub,
		html`${brokerageHeader(env)}<h1>${pageText.hub}</h1>${cards.map(
			({ code, label, ask }) =>
				html`<a class="hub-card" href="/inquire/${code}"><h2>${label}</h2><p>${ask}</p></a>`,
		)}${disclosureFooter(env)}`,
	);
}
