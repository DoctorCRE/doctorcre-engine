import type { RadarHttp, SourceFor } from "../http.ts";
import { readIndex } from "./html-index.ts";

export async function readShpdaSource(
	source: SourceFor<"shpda-http">,
	http: RadarHttp,
) {
	const result = await readIndex({
		address: source.url,
		pattern:
			/(?:^|\/)(?:certificateofneed|conapplications|conrb)\/[^?#]+\.pdf(?:[?#]|$)/i,
		http,
		httpOnly: true,
		otherIndex:
			/\/(?:conannouncements|conrbmeetings|CONApplications\/[^/]+)\.aspx$/i,
		category: "medical",
	});
	if (result.status !== "ok") return result;
	return {
		...result,
		signals: result.signals.filter(
			({ title, source_url }) =>
				!/rules?|resolutions?|administrative|polic(?:y|ies)/i.test(
					`${title} ${new URL(source_url).pathname}`,
				),
		),
	};
}
