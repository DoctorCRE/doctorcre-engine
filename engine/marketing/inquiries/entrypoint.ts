import { WorkerEntrypoint } from "cloudflare:workers";
import type { InquiryBindings } from "./page.ts";
import { routeInquiry } from "./router.ts";

export class MarketingInquiry extends WorkerEntrypoint<InquiryBindings> {
	fetch(request: Request) {
		return routeInquiry(request, this.env, this.ctx);
	}
}
