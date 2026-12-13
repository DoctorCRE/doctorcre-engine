import { html, raw } from "hono/html";
import type { HtmlEscapedString } from "hono/utils/html";
import { randomToken } from "../../client-portal/session.ts";
import { failureKind } from "../../failure.ts";
import type { LivePublishEnv } from "../../live/publish.ts";
import { nextTransaction } from "../../next-connection.ts";
import type { PushConfigBindings } from "../../phone-push/web-push.ts";
import { isTrackedLinkBot } from "../links.ts";
import { clearedForm, issueForm } from "./form-cookie.ts";
import {
	briefOptInValue,
	heardAboutMaxLength,
	type InquiryField,
	isChecklist,
	leaseTimings,
	practiceTypes,
	smsConsentVersion,
} from "./input.ts";
import type { Waiter } from "./submit.ts";

export type InquiryBindings = PushConfigBindings &
	LivePublishEnv & {
		MARKETING_INQUIRY_ORIGIN: string;
		INQUIRY_TURNSTILE_SITE_KEY: string;
		INQUIRY_TURNSTILE_SECRET: string;
		INQUIRY_FORM_SECRET: string;
		INQUIRY_SUBMIT_LIMIT: Pick<RateLimit, "limit">;
		MARKETING_INQUIRY_DISCLOSURE?: string | undefined;
		MARKETING_INQUIRY_BROKERAGE?: string | undefined;
		MARKETING_BROKERAGE_URL?: string | undefined;
		MARKETING_BROKERAGE_AREAS?: string | undefined;
		MARKETING_INQUIRY_ADVISOR?: string | undefined;
		MARKETING_INQUIRY_CONTACT?: string | undefined;
		MARKETING_ADVISOR_NOTE?: string | undefined;
		MARKETING_ADVISOR_PHOTO_URL?: string | undefined;
		MARKETING_OG_IMAGE_URL?: string | undefined;
		MARKETING_HUB_LINKS?: string | undefined;
		MARKETING_HUB_PARTNER_LINKS?: string | undefined;
		MARKETING_HUB_INTRO?: string | undefined;
		MARKETING_HUB_PARTNER_NOTE?: string | undefined;
		MARKETING_CHECKLIST_URL?: string | undefined;
		MARKETING_CHECKLIST_PREVIEW_URL?: string | undefined;
		MARKETING_PRECALL_URL?: string | undefined;
		DATABASE?: { connectionString: string } | undefined;
		DATABASE_WRITER?: { connectionString: string } | undefined;
		POST_MEDIA?: R2Bucket | undefined;
	};

export type InquiryOffer = { slug: string; label: string; ask: string };
type Markup = HtmlEscapedString | Promise<HtmlEscapedString>;

export type FieldTexts = Partial<Record<InquiryField, string>>;

export type FormView = {
	code: string;
	offer?: InquiryOffer;
	checklist?: boolean;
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
	hubDescription: "Explore lease and site resources for healthcare practices.",
	formDescription: "Ask about a lease or site for your healthcare practice.",
	checklistAsk:
		"Enter your name and email to download the three-page pre-signing checklist immediately.",
	consent: "By sending this you agree to be contacted about your request.",
	smsConsent:
		"I agree to receive text messages about this inquiry at the phone number I provide. Reply STOP to opt out. (optional)",
	briefConsent: "Send me the quarterly healthcare corridor brief (optional)",
};

const styles = `*{box-sizing:border-box}
body{margin:0;background:#f7f5f0;color:#1d2a33;font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:30rem;margin:0 auto;padding:24px 16px 40px}
h1{font-size:1.375rem;line-height:1.25;margin:0 0 8px}
header{margin:0 0 24px}
header:has(.advisor-photo){display:grid;grid-template-columns:56px minmax(0,1fr);gap:12px;align-items:start}
.brokerage{margin:0;font-size:1.5rem;line-height:1.25;font-weight:700}
.advisor,.advisor-note,.advisor-contact{margin:4px 0 0;color:#4a5963;font-size:.9375rem;overflow-wrap:anywhere}
.advisor-photo{border-radius:50%;object-fit:cover}
.hub-card{display:block;min-height:44px;margin:0 0 12px;padding:16px;border:1px solid #8a969e;border-radius:8px;background:#fff;color:inherit;text-decoration:none}
.hub-card:focus-visible,.primary:focus-visible,.optional-fields summary:focus-visible{outline:3px solid #163868;outline-offset:2px}
.hub-card h2{margin:0 0 4px;color:#163868;font-size:1.125rem;line-height:1.3}
.hub-card p{margin:0}
.hub-intro{margin:0 0 24px;color:#4a5963}
.hub-partners{border-inline-start:3px solid #163868;padding:8px 16px;margin:24px 0;background:#fff}
.hub-partners h2{margin:0 0 4px;color:#163868;font-size:1rem;line-height:1.35}
.hub-partners p{margin:0 0 4px}
.partner-links{display:flex;flex-wrap:wrap;gap:4px 16px}
.partner-links a{display:inline-flex;align-items:center;min-height:44px;color:#163868}
.ask{margin:0 0 8px}
.next{margin:0 0 24px;color:#4a5963;font-size:.9375rem}
.checklist-preview{max-width:220px;margin:0 0 20px;padding:8px;border:1px solid #c6cdd1;border-radius:8px;background:#fff;box-shadow:0 2px 6px #1d2a3314}
.checklist-preview img{display:block;width:100%;height:auto;aspect-ratio:17/22;object-fit:contain}
.checklist-preview figcaption{margin:8px 0 0;color:#4a5963;font-size:.875rem}
.optional-fields{margin:0 0 16px;padding:0 12px;border:1px solid #8a969e;border-radius:8px}
.optional-fields summary{min-height:44px;padding:10px 0;color:#163868;font-weight:600;cursor:pointer}
.optional-fields[open] summary{margin-bottom:8px}
.field{margin:0 0 16px}
label{display:block;font-weight:600;margin:0 0 4px}
input,select,textarea{width:100%;min-height:44px;padding:10px 12px;font:inherit;font-size:16px;border:1px solid #8a969e;border-radius:8px;background:#fff;color:inherit}
textarea{min-height:96px;resize:vertical}
[aria-invalid=true]{border-color:#b3261e}
.hint{margin:-8px 0 16px;color:#4a5963;font-size:.9375rem}
.check-consent{display:flex;align-items:center;gap:12px;min-height:44px;font-size:.9375rem;font-weight:400;cursor:pointer}
.check-consent input{flex:none;width:20px;min-height:20px;margin:0;padding:0}
.error{margin:4px 0 0;color:#b3261e;font-size:.9375rem}
.summary{border:2px solid #b3261e;border-radius:8px;padding:12px 16px;margin:0 0 24px;background:#fff}
.summary:focus{outline:3px solid #163868;outline-offset:2px}
.summary p,.summary ul{margin:0}
.summary ul{padding-left:20px}
.trap{position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden}
.cf-turnstile{margin:0 0 16px;min-height:65px}
.primary{display:grid;place-items:center;width:100%;min-height:48px;padding:10px 12px;border:0;border-radius:8px;background:#163868;color:#fff;font:inherit;font-weight:700;cursor:pointer;text-decoration:none;text-align:center}
.consent{margin:12px 0 0;color:#4a5963;font-size:.875rem}
.consent a,footer a,.privacy-request a,.thanks-next a,.thanks-precall a{color:#163868}
.privacy-notice p{margin:0 0 16px}
.disclosure{margin:0 0 12px;color:#4a5963;font-size:1rem;font-weight:600}`;

function securityHeaders(
	styleNonce = randomToken(16),
	imageOrigins: string[] = [],
) {
	return new Headers({
		"Cache-Control": "no-store",
		"Referrer-Policy": "no-referrer",
		"X-Content-Type-Options": "nosniff",
		"Content-Security-Policy": `default-src 'none'; script-src https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; style-src 'nonce-${styleNonce}';${imageOrigins.length ? ` img-src ${imageOrigins.join(" ")};` : ""} form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
	});
}

const configured = (value: string | undefined) => value?.trim() || undefined;

function httpsUrl(value: string | undefined) {
	const url = value?.trim();
	if (!url || !/^https:\/\//i.test(url)) return;
	const parsed = URL.parse(url);
	// The host must also be safe to use as an image source in CSP.
	if (
		parsed?.protocol === "https:" &&
		!parsed.username &&
		!parsed.password &&
		/^[a-z0-9_.:[\]-]+$/i.test(parsed.host)
	)
		return parsed;
}

function pageBranding(env: InquiryBindings) {
	const brokerage = configured(env.MARKETING_INQUIRY_BROKERAGE);
	const brokerageUrl = httpsUrl(env.MARKETING_BROKERAGE_URL);
	const areas = (env.MARKETING_BROKERAGE_AREAS ?? "")
		.split(",")
		.map((area) => area.trim())
		.filter(Boolean);
	const advisor = brokerage
		? configured(env.MARKETING_INQUIRY_ADVISOR)
		: undefined;
	return {
		brokerage,
		brokerageUrl,
		areas,
		origin: httpsUrl(env.MARKETING_INQUIRY_ORIGIN)?.origin,
		advisor,
		note: advisor ? configured(env.MARKETING_ADVISOR_NOTE) : undefined,
		photo: advisor ? httpsUrl(env.MARKETING_ADVISOR_PHOTO_URL) : undefined,
		contact: brokerage ? configured(env.MARKETING_INQUIRY_CONTACT) : undefined,
		ogImage: httpsUrl(env.MARKETING_OG_IMAGE_URL),
	};
}

type Branding = ReturnType<typeof pageBranding>;

// An advisor is never named without the brokerage, which must be the largest text on the page.
function brokerageHeader({
	brokerage,
	advisor,
	note,
	photo,
	contact,
}: Branding) {
	if (!brokerage) return "";
	const identity = html`<p class="brokerage">${brokerage}</p>${advisor ? html`<p class="advisor">${advisor}</p>` : ""}${note ? html`<p class="advisor-note">${note}</p>` : ""}${contact ? html`<p class="advisor-contact" id="advisor-contact">${contact}</p>` : ""}`;
	return html`<header>${advisor && photo ? html`<img class="advisor-photo" src="${photo.href}" alt="${advisor}" width="56" height="56" loading="eager"><div>${identity}</div>` : identity}</header>`;
}

const privacyLink = html`<a href="/privacy">Privacy notice</a>`;

function disclosureFooter(env: InquiryBindings, link?: Markup) {
	const disclosure = configured(env.MARKETING_INQUIRY_DISCLOSURE);
	if (!disclosure && !link) return "";
	return html`<footer>${disclosure ? html`<p class="disclosure">${disclosure}</p>` : ""}${link ?? ""}</footer>`;
}

type PublicHead = {
	branding: Branding;
	description: string;
	hub?: true;
	checklistPreview?: URL | undefined;
};

function documentHead(title: string, head: PublicHead | undefined) {
	if (!head) return html`<title>${title}</title>`;
	const {
		branding: { brokerage, brokerageUrl, areas, origin, ogImage },
		description,
		hub,
	} = head;
	const brandedTitle = brokerage
		? `${brokerage} · ${hub ? "Healthcare Real Estate Resource Hub" : title}`
		: title;
	const brokerageOrigin = brokerageUrl?.origin ?? origin;
	const structured = brokerage
		? JSON.stringify({
				"@context": "https://schema.org",
				"@type": "RealEstateAgent",
				name: brokerage,
				description,
				url: brokerageUrl?.href ?? origin,
				"@id": brokerageOrigin ? `${brokerageOrigin}/#brokerage` : undefined,
				areaServed: areas.length ? areas : undefined,
			}).replaceAll("<", "\\u003c")
		: undefined;
	// Script elements treat their contents as raw text, including JSON-LD.
	return html`<title>${brandedTitle}</title><meta name="description" content="${description}"><meta property="og:title" content="${brandedTitle}"><meta property="og:description" content="${description}"><meta property="og:type" content="website">${ogImage ? html`<meta property="og:image" content="${ogImage.href}">` : ""}${structured ? html`<script type="application/ld+json">${raw(structured)}</script>` : ""}`;
}

async function page(
	status: number,
	title: string,
	body: Markup,
	{ cookie, head }: { cookie?: string | undefined; head?: PublicHead } = {},
) {
	const styleNonce = randomToken(16);
	const document =
		await html`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${documentHead(title, head)}<style nonce="${styleNonce}">${raw(styles)}</style></head><body><main>${body}</main></body></html>`;
	const imageOrigins = [
		head?.branding.photo?.origin,
		head?.checklistPreview?.origin,
	].filter((origin) => origin !== undefined);
	const headers = securityHeaders(styleNonce, [...new Set(imageOrigins)]);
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
		(name === "email" || name === "phone") && !view.checklist
			? "contact-hint"
			: "",
	].filter(Boolean);
	const described = html`${error ? html` aria-invalid="true"` : ""}${descriptions.length ? html` aria-describedby="${descriptions.join(" ")}"` : ""}`;
	const value = view.values?.[name] ?? "";
	if (name === "sms_opt_in" || name === "brief_opt_in") {
		const checkedValue =
			name === "sms_opt_in" ? smsConsentVersion : briefOptInValue;
		return html`<input id="${name}" name="${name}" type="checkbox" value="${checkedValue}"${value === checkedValue ? " checked" : ""}${described}>`;
	}
	if (name === "note")
		return html`<textarea id="note" name="note" maxlength="2000"${described}>${value}</textarea>`;
	if (name === "timing" || name === "practice_type")
		return html`<select id="${name}" name="${name}"${described}><option value="">Choose one</option>${Object.entries(
			name === "timing" ? leaseTimings : practiceTypes,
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
	return html`<div class="field">${name === "sms_opt_in" || name === "brief_opt_in" ? html`<label class="check-consent" for="${name}">${input}<span>${label}</span></label>` : html`<label for="${name}">${label}</label>${input}`}${error ? html`<p class="error" id="${name}-error">${error}</p>` : ""}</div>`;
}

function offerAsk(offer: InquiryOffer, hasDownload: boolean) {
	return hasDownload && isChecklist(offer.slug)
		? pageText.checklistAsk
		: offer.ask;
}

const optionalPracticeFields = [
	"practice_type",
	"city",
	"timing",
	"heard_about",
] as const;

const reviewCopy = new Map([
	[
		"lease_timeline_audit",
		{
			action: "Request timeline audit",
			prep: "Have your lease end date and renewal notice date handy.",
		},
	],
	[
		"lease_math_review",
		{
			action: "Request lease math review",
			prep: "Have your current lease and latest rent statement handy.",
		},
	],
	[
		"own_vs_lease_model",
		{
			action: "Request own-vs.-lease model",
			prep: "Have your current rent and space needs handy.",
		},
	],
	[
		"site_benchmark",
		{
			action: "Request site benchmark",
			prep: "Have your practice address, square footage and current rent handy.",
		},
	],
	[
		"fl_rent_tax",
		{
			action: "Request rent tax check",
			prep: "Have your latest rent and common area maintenance invoices handy.",
		},
	],
]);

const fallbackReviewCopy = {
	action: "Send request",
	prep: "Have any lease or site details relevant to your request handy.",
};

const reviewCopyFor = (slug: string | undefined) =>
	reviewCopy.get(slug ?? "") ?? fallbackReviewCopy;

function formBody(
	view: FormView & { checklist: boolean },
	nonce: string,
	env: InquiryBindings,
	{
		branding,
		description,
		checklistPreview,
		download,
	}: PublicHead & {
		download: boolean;
	},
) {
	const { checklist } = view;
	const disclosure = configured(env.MARKETING_INQUIRY_DISCLOSURE);
	const emailLabel = checklist ? "Email (required)" : "Email (optional)";
	const { action, prep } = reviewCopyFor(view.offer?.slug);
	const next = checklist
		? html`<strong>What happens next</strong> · ${download ? "Download the checklist after submitting. An advisor will follow up by email." : "An advisor responds within one business day. No third-party lists."}`
		: prep;
	const privacy = checklist
		? "We use your details to answer your inquiry and send the brief if you opt in."
		: "Used only to answer your inquiry.";
	const preview = checklistPreview
		? html`<figure class="checklist-preview"><img src="${checklistPreview.href}" alt="Preview of the three-page checklist" width="220" height="285" loading="eager"><figcaption>Page 1 of the three-page checklist — instant PDF download after submitting.</figcaption></figure>`
		: "";
	const optionalFields = checklist
		? (["phone", ...optionalPracticeFields] as const)
		: (["practice_name", ...optionalPracticeFields, "note"] as const);
	const openOptional = optionalFields.some(
		(name) => view.values?.[name] || view.errors?.[name],
	);
	const phone = field(
		"phone",
		"Phone (optional)",
		view,
		html` type="tel" autocomplete="tel" inputmode="tel"`,
	);
	const practiceDetails = html`${checklist ? phone : field("practice_name", "Practice name (optional)", view, html` type="text" autocomplete="organization" maxlength="120"`)}
${field("practice_type", "Practice type (optional)", view)}
${field("city", "City (optional)", view, html` type="text" autocomplete="address-level2" maxlength="80"`)}
${field("timing", "When does your lease end? (optional)", view)}
${checklist ? "" : field("note", "Anything we should know? (optional)", view)}
${field("heard_about", "Where did you first see or hear about us? (optional)", view, html` type="text" maxlength="${heardAboutMaxLength}"`)}`;
	return html`${brokerageHeader(branding)}${view.offer ? html`<h1>${view.offer.label}</h1><p class="ask">${description}</p><p class="next">${next}</p>` : html`<h1>Send your request</h1>`}${summary(view)}${preview}<form method="post" action="/inquire/${view.code}" novalidate>
${field("name", "Your name (required)", view, html` type="text" autocomplete="name" maxlength="120" required`)}
${field("email", emailLabel, view, html` type="email" autocomplete="email" inputmode="email" maxlength="254"${checklist ? " required" : ""}`)}
${checklist ? "" : html`${phone}<p id="contact-hint" class="hint">Enter either your email or phone number.</p>`}
<details class="optional-fields"${openOptional ? " open" : ""}><summary>Add practice details (optional)</summary>${practiceDetails}</details>
${checklist ? field("brief_opt_in", pageText.briefConsent, view) : field("sms_opt_in", pageText.smsConsent, view)}
<input type="hidden" name="nonce" value="${nonce}">${view.offer || checklist ? html`\n<input type="hidden" name="offer" value="${view.offer?.slug ?? "lease_checklist"}">` : ""}
<div class="trap" aria-hidden="true"><label for="website">Website</label><input id="website" name="website" type="text" tabindex="-1" autocomplete="off"></div>
<div class="cf-turnstile" data-sitekey="${env.INQUIRY_TURNSTILE_SITE_KEY}" data-action="marketing_inquiry" data-cdata="${nonce}"></div>
${disclosure ? html`<p class="disclosure">${disclosure}</p>` : ""}
<button class="primary" type="submit">${checklist ? "Get the checklist" : action}</button>
<p class="consent">${pageText.consent} ${privacy} ${privacyLink}</p>
</form><script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>`;
}

// A refused submit keeps the prospect's form and its cookie, so a retry saves once.
export async function refillForm(
	env: InquiryBindings,
	view: FormView,
	nonce: string,
	status: number,
	cookie?: string,
) {
	const checklist = Boolean(view.checklist || isChecklist(view.offer?.slug));
	const download = checklist && Boolean(httpsUrl(env.MARKETING_CHECKLIST_URL));
	const head = {
		branding: pageBranding(env),
		checklistPreview: checklist
			? httpsUrl(env.MARKETING_CHECKLIST_PREVIEW_URL)
			: undefined,
		description: view.offer
			? offerAsk(view.offer, download)
			: pageText.formDescription,
	};
	const response = await page(
		status,
		view.offer?.label ?? "Send your request",
		formBody({ ...view, checklist }, nonce, env, { ...head, download }),
		{ cookie, head },
	);
	// Native form submissions need the browser to send Origin for the same-origin check.
	response.headers.set("Referrer-Policy", "same-origin");
	return response;
}

export async function freshForm(
	env: InquiryBindings,
	view: FormView,
	status: number,
) {
	const { form, cookie } = await issueForm(
		env.INQUIRY_FORM_SECRET,
		view.code,
		view.offer,
	);
	return refillForm(env, view, form.nonce, status, cookie);
}

function readOffer(connectionString: string, code: string) {
	return nextTransaction(connectionString, "read", (db) =>
		db
			.selectFrom("tracked_link as l")
			.innerJoin("inquiry_offer as o", "o.slug", "l.offer")
			.select(["o.slug", "o.label", "o.ask"])
			.where("l.code", "=", code)
			.where("o.active", "=", true)
			.executeTakeFirst(),
	);
}

function recordPageView(
	env: InquiryBindings,
	request: Request,
	ctx: Waiter,
	link_code: string | null,
) {
	if (request.method !== "GET") return;
	const writer = env.DATABASE_WRITER;
	if (!writer) return;
	const is_bot = isTrackedLinkBot(request.headers.get("User-Agent"));
	ctx.waitUntil(
		nextTransaction(writer.connectionString, "save", (db) =>
			db
				.insertInto("inquiry_page_view")
				.values({ link_code, is_bot })
				.execute(),
		).catch((error) => {
			console.warn("Marketing inquiry view not saved:", failureKind(error));
		}),
	);
}

export async function showForm(
	env: InquiryBindings,
	code: string,
	request: Request,
	ctx: Waiter,
) {
	if (!env.DATABASE) return plainPage(503, pageText.unavailableNow);
	const offer = await readOffer(env.DATABASE.connectionString, code);
	if (!offer) return plainPage(404, pageText.notAvailable);
	const response = await freshForm(env, { code, offer }, 200);
	recordPageView(env, request, ctx, code);
	return response;
}

export async function showThanks(env: InquiryBindings, code: string) {
	if (!env.DATABASE) return plainPage(503, pageText.unavailableNow);
	const { connectionString } = env.DATABASE;
	const offer = await readOffer(connectionString, code);
	if (!offer) return plainPage(404, pageText.notAvailable);
	const checklist = isChecklist(offer.slug);
	const download = checklist && httpsUrl(env.MARKETING_CHECKLIST_URL);
	const timelineCode = checklist
		? await readTimelineCode(connectionString, env.MARKETING_HUB_LINKS)
		: undefined;
	const bridge = timelineCode
		? html`<p class="thanks-next">If your lease ends in the next 18 months, <a href="/inquire/${timelineCode}">request a Lease timeline audit</a>. Have your lease end date and renewal notice date handy.</p>`
		: "";
	const precall = httpsUrl(env.MARKETING_PRECALL_URL);
	const branding = pageBranding(env);
	const next = download
		? html`<a class="primary" href="${download.href}" target="_blank" rel="noopener noreferrer">Download the checklist (PDF)</a><p>Your advisor will also follow up by email.</p>`
		: html`<p>${pageText.thanks}</p>`;
	const prep = checklist ? "" : html`<p>${reviewCopyFor(offer.slug).prep}</p>`;
	return page(
		200,
		offer.label,
		html`${brokerageHeader(branding)}<h1>${offer.label}</h1>${next}${prep}${bridge}${precall ? html`<p class="thanks-precall">Preparing for a call? <a href="${precall.href}" target="_blank" rel="noopener noreferrer">Read Before your 15-minute call (PDF)</a>.</p>` : ""}${disclosureFooter(env)}`,
		{ head: { branding, description: offerAsk(offer, Boolean(download)) } },
	);
}

export function showPrivacy(env: InquiryBindings) {
	const title = "Privacy & Inquiry Data Notice";
	const branding = pageBranding(env);
	const request = branding.contact
		? html`To request deletion or opt out of the quarterly brief, <a href="#advisor-contact">contact your advisor</a>.`
		: "Use the contact details in your inquiry correspondence to request deletion or opt out of the quarterly brief.";
	return page(
		200,
		title,
		html`${brokerageHeader(branding)}<article class="privacy-notice"><h1>${title}</h1><p>We use the details you submit only to answer your request and send the quarterly brief if you opt in.</p><p>We never sell your inquiry details or share them with third-party lists. This site uses no ad tracking pixels.</p><p class="privacy-request">${request}</p></article>${disclosureFooter(env)}`,
		{
			head: {
				branding,
				description:
					"How we use inquiry details and how to request deletion or opt out.",
			},
		},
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
			.select(["l.code", "o.slug", "o.label", "o.ask"])
			.where("l.code", "in", codes)
			.where("o.active", "=", true)
			.limit(codes.length)
			.execute(),
	);
}

async function readTimelineCode(
	connectionString: string,
	links: string | undefined,
) {
	const codes = hubCodes(links);
	if (!codes.length) return;
	const offers = await readHubOffers(connectionString, codes);
	return codes.find((code) =>
		offers.some(
			(offer) => offer.code === code && offer.slug === "lease_timeline_audit",
		),
	);
}

function partnerCallout(
	offers: readonly (InquiryOffer & { code: string })[],
	note: string | undefined,
	contact: string | undefined,
) {
	const reviews = new Map<string, string>();
	for (const { slug, code } of offers) {
		if (
			(slug === "lease_math_review" || slug === "site_benchmark") &&
			!reviews.has(slug)
		)
			reviews.set(slug, code);
	}
	const intro =
		note ??
		(reviews.size
			? "Request a client-ready lease math review or site benchmark."
			: "Use the offer cards above to request a client-ready review.");
	return html`<section class="hub-partners" aria-labelledby="hub-partners"><h2 id="hub-partners">For healthcare CPAs, attorneys, lenders &amp; practice advisors</h2><p>${intro}</p>${reviews.size || contact ? html`<div class="partner-links">${Array.from(reviews, ([slug, code]) => html`<a href="/inquire/${code}">${slug === "lease_math_review" ? "Request a lease math review" : "Request a site benchmark"}</a>`)}${contact ? html`<a href="#advisor-contact">Contact the advisor</a>` : ""}</div>` : ""}</section>`;
}

export async function showHub(
	env: InquiryBindings,
	request: Request,
	ctx: Waiter,
) {
	const codes = hubCodes(env.MARKETING_HUB_LINKS);
	if (!codes.length) return plainPage(404, pageText.notAvailable);
	if (!env.DATABASE) return plainPage(503, pageText.unavailableNow);
	const partnerCodes = hubCodes(env.MARKETING_HUB_PARTNER_LINKS);
	const offers = await readHubOffers(env.DATABASE.connectionString, [
		...new Set([...codes, ...partnerCodes]),
	]);
	const offersByCode = new Map(offers.map((offer) => [offer.code, offer]));
	const orderedOffers = (codes: string[]) =>
		codes.flatMap((code) => offersByCode.get(code) ?? []);
	const cards = orderedOffers(codes);
	if (!cards.length) return plainPage(404, pageText.notAvailable);
	const partnerOffers = [...orderedOffers(partnerCodes), ...cards];
	const intro = configured(env.MARKETING_HUB_INTRO);
	const branding = pageBranding(env);
	const hasDownload = Boolean(httpsUrl(env.MARKETING_CHECKLIST_URL));
	const response = await page(
		200,
		pageText.hub,
		html`${brokerageHeader(branding)}<h1>${pageText.hub}</h1>${intro ? html`<p class="hub-intro">${intro}</p>` : ""}${cards.map(
			(card) =>
				html`<a class="hub-card" href="/inquire/${card.code}"><h2>${card.label}</h2><p>${offerAsk(card, hasDownload)}</p></a>`,
		)}${partnerCallout(partnerOffers, configured(env.MARKETING_HUB_PARTNER_NOTE), branding.contact)}${disclosureFooter(env, privacyLink)}`,
		{
			head: {
				branding,
				description: intro ?? pageText.hubDescription,
				hub: true,
			},
		},
	);
	recordPageView(env, request, ctx, null);
	return response;
}
