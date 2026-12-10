import { failureKind } from "../../failure.ts";
import {
	type InquiryBindings,
	pageText,
	plainPage,
	showForm,
	showHub,
	showPrivacy,
	showThanks,
} from "./page.ts";
import { submitInquiry, type Waiter } from "./submit.ts";

const inquiryPath = /^\/inquire\/([a-z0-9]{7})(\/thanks)?$/;
const assetPath =
	/^\/assets\/([a-z0-9][a-z0-9._-]{0,63}\.(pdf|png|jpe?g|webp))$/;
const corridorPath = /^\/corridors\/([a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?)$/;
const assetTypes = new Map([
	["pdf", "application/pdf"],
	["png", "image/png"],
	["jpg", "image/jpeg"],
	["jpeg", "image/jpeg"],
	["webp", "image/webp"],
]);
const corridorHeaders = {
	"Content-Type": "text/html; charset=utf-8",
	"Content-Security-Policy":
		"default-src 'none'; style-src 'unsafe-inline'; img-src 'self' https:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
};

async function showPublicObject(
	bucket: R2Bucket | undefined,
	name: string,
	head: boolean,
	headers: Record<string, string>,
) {
	if (!bucket) return plainPage(404, pageText.notAvailable);
	const key = `public-inquiry-assets/${name}`;
	const data = head ? null : await bucket.get(key);
	if (!(head ? await bucket.head(key) : data))
		return plainPage(404, pageText.notAvailable);
	return new Response(data?.body ?? null, {
		headers: {
			"Cache-Control": "public, max-age=3600",
			"X-Content-Type-Options": "nosniff",
			"Referrer-Policy": "no-referrer",
			...headers,
		},
	});
}

function answer(
	request: Request,
	env: InquiryBindings,
	ctx: Waiter,
	path: string,
	siteverify?: typeof fetch,
) {
	const head = request.method === "HEAD";
	const reading = request.method === "GET" || head;
	if (path === "/")
		return reading
			? showHub(env, request, ctx)
			: plainPage(404, pageText.notAvailable);
	if (reading && path === "/privacy") return showPrivacy(env);
	const [, name, extension] = assetPath.exec(path) ?? [];
	const type = extension && assetTypes.get(extension);
	if (reading && name && type && !name.includes(".."))
		return showPublicObject(env.POST_MEDIA, name, head, {
			"Content-Type": type,
			"Content-Disposition": "inline",
		});
	const [, slug] = corridorPath.exec(path) ?? [];
	if (reading && slug)
		return showPublicObject(
			env.POST_MEDIA,
			`corridors/${slug}.html`,
			head,
			corridorHeaders,
		);
	const [, code, thanks] = inquiryPath.exec(path) ?? [];
	if (!code) return plainPage(404, pageText.notAvailable);
	if (request.method === "POST" && !thanks)
		return submitInquiry(request, env, ctx, code, siteverify);
	if (!reading) return plainPage(404, pageText.notAvailable);
	return thanks ? showThanks(env, code) : showForm(env, code, request, ctx);
}

// Reached only through the go host's service binding; the Engine's own hostname has no inquiry route.
export async function routeInquiry(
	request: Request,
	env: InquiryBindings,
	ctx: Waiter,
	siteverify?: typeof fetch,
) {
	const url = new URL(request.url);
	let response: Response;
	try {
		response =
			url.origin === env.MARKETING_INQUIRY_ORIGIN
				? await answer(request, env, ctx, url.pathname, siteverify)
				: await plainPage(404, pageText.notAvailable);
	} catch (error) {
		console.warn("Marketing inquiry page failed:", failureKind(error));
		response = await plainPage(503, pageText.unavailableNow);
	}
	return request.method === "HEAD" ? new Response(null, response) : response;
}
