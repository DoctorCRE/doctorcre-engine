import { failureKind } from "../../failure.ts";
import {
	type InquiryBindings,
	pageText,
	plainPage,
	showForm,
	showThanks,
} from "./page.ts";
import { submitInquiry } from "./submit.ts";

const inquiryPath = /^\/inquire\/([a-z0-9]{7})(\/thanks)?$/;

function answer(
	request: Request,
	env: InquiryBindings,
	code: string,
	thanks: boolean,
	siteverify?: typeof fetch,
) {
	if (request.method === "POST" && !thanks)
		return submitInquiry(request, env, code, siteverify);
	if (request.method !== "GET" && request.method !== "HEAD")
		return plainPage(404, pageText.notAvailable);
	return thanks ? showThanks(env, code) : showForm(env, code);
}

// Reached only through the go host's service binding; the Engine's own hostname has no inquiry route.
export async function routeInquiry(
	request: Request,
	env: InquiryBindings,
	siteverify?: typeof fetch,
) {
	const url = new URL(request.url);
	const [, code, thanks] = inquiryPath.exec(url.pathname) ?? [];
	if (!code || url.origin !== env.MARKETING_INQUIRY_ORIGIN)
		return plainPage(404, pageText.notAvailable);
	try {
		const response = await answer(request, env, code, !!thanks, siteverify);
		return request.method === "HEAD" ? new Response(null, response) : response;
	} catch (error) {
		console.warn("Marketing inquiry page failed:", failureKind(error));
		return plainPage(503, pageText.unavailableNow);
	}
}
