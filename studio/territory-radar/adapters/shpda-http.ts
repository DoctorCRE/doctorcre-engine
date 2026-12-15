import type { RadarHttp, SourceFor } from "../http.ts";
import { readIndex } from "./html-index.ts";

export function readShpdaSource(
	source: SourceFor<"shpda-http">,
	http: RadarHttp,
) {
	return readIndex({
		address: source.url,
		pattern: /(?:^|\/)(?:certificateofneed\/|conrb\/)[^?#]+\.pdf(?:[?#]|$)/i,
		http,
		httpOnly: true,
		otherIndex: /\/(?:conannouncements|conrbmeetings)\.aspx$/i,
		category: "medical",
	});
}
