import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { centralDate, type Intake, jsonPost } from "./intake.ts";

const linkedin = "https://www.linkedin.com";
const sessionPage = `${linkedin}/feed/`;
const activityId = /^urn:li:activity:\d+$/;
const labels = {
	views: ["views", "impressions"],
	reactions: ["reactions"],
	comments: ["comments"],
	shares: ["shares", "reposts"],
	clicks: ["clicks", "link clicks"],
	follows: ["follows", "followers gained"],
};
type Metric = keyof typeof labels;
const pageShape = z.object({
	url: z.string(),
	gate: z.boolean(),
	signedIn: z.boolean(),
	summary: z.boolean(),
	values: z.record(z.string(), z.string()),
});
type Browser = { load: (url: string) => Promise<z.infer<typeof pageShape>> };
type ChromeStop =
	| "chrome_js_disabled"
	| "chrome_timeout"
	| "chrome_unavailable";
type Stop = "needs_sign_in" | "page_changed" | ChromeStop;
type Value =
	| number
	| { not_measured_reason: Stop | "no_activity_id" | "not_shown" };
type Reading = {
	post_id: string;
	taken_at: string;
	metrics: Record<Metric, Value>;
};

const dueShape = z.object({
	run_on: z.iso.date(),
	posts: z.array(
		z.object({
			post_id: z.uuid(),
			platform_post_id: z.string().nullish(),
			published_at: z.iso.datetime({ offset: true }),
			checkpoint: z.enum(["day_1", "day_3", "day_7"]),
		}),
	),
});
const syncShape = z.object({
	outcome: z.enum(["ok", "needs_sign_in", "failed"]),
	posts_read: z.number(),
});

function allMetrics(read: (metric: Metric) => Value): Record<Metric, Value> {
	return {
		views: read("views"),
		reactions: read("reactions"),
		comments: read("comments"),
		shares: read("shares"),
		clicks: read("clicks"),
		follows: read("follows"),
	};
}

function pageStop(
	page: z.infer<typeof pageShape>,
	expected: string,
): Stop | undefined {
	const actual = URL.parse(page.url);
	if (!actual) return "page_changed";
	if (
		page.gate ||
		/(?:^|\/)(?:login|logout|uas|signup|authwall|checkpoint|challenge|captcha|verification)(?:\/|$)/i.test(
			actual.pathname,
		)
	)
		return "needs_sign_in";
	if (
		actual.origin !== linkedin ||
		actual.pathname.replaceAll(/%3A/gi, ":").replace(/\/$/, "") !==
			new URL(expected).pathname.replace(/\/$/, "") ||
		(expected === sessionPage ? !page.signedIn : !page.summary)
	)
		return "page_changed";
}

type ChromeFailure = Error & {
	killed?: boolean;
	signal?: string | null;
	code?: unknown;
	stderr?: unknown;
};

export function classifyBrowserError(
	error: unknown,
): ChromeStop | "page_changed" {
	if (error instanceof SyntaxError || error instanceof z.ZodError)
		return "page_changed";
	if (!(error instanceof Error)) return "chrome_unavailable";
	const failure: ChromeFailure = error;
	if (
		failure.killed === true ||
		failure.signal === "SIGTERM" ||
		failure.code === "ETIMEDOUT"
	)
		return "chrome_timeout";
	// execFile's message repeats the whole command line, script text included.
	const text =
		typeof failure.stderr === "string" && failure.stderr.trim().length > 0
			? failure.stderr
			: failure.message;
	if (
		/Allow JavaScript from Apple Events|JavaScript through AppleScript is turned off/i.test(
			text,
		)
	)
		return "chrome_js_disabled";
	if (/timed out/i.test(text)) return "chrome_timeout";
	return "chrome_unavailable";
}

function metricValue(page: z.infer<typeof pageShape>, metric: Metric): Value {
	for (const label of labels[metric]) {
		const text = page.values[label]?.trim();
		if (text && /^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(text)) {
			const value = Number(text.replaceAll(",", ""));
			if (Number.isSafeInteger(value)) return value;
		}
	}
	return { not_measured_reason: "not_shown" };
}

export async function collectLinkedIn(
	intake: Intake,
	browser: Browser,
	now = () => new Date(),
	owner?: string,
) {
	const started = now();
	const runOn = centralDate.format(started);
	const query = new URLSearchParams({ on: runOn });
	if (owner !== undefined) query.set("owner", owner);
	const due = await intake(`/intake/linkedin-due?${query}`, dueShape);
	if (due.run_on !== runOn)
		throw new Error("LinkedIn due date differs from the requested date");

	async function load(url: string) {
		try {
			const page = await browser.load(url);
			return { page, stop: pageStop(page, url) };
		} catch (error) {
			return { stop: classifyBrowserError(error) };
		}
	}

	let { stop } = await load(sessionPage);
	const readings: Reading[] = [];
	for (const { post_id, platform_post_id } of due.posts) {
		let page: z.infer<typeof pageShape> | undefined;
		if (!stop && platform_post_id && activityId.test(platform_post_id)) {
			({ page, stop } = await load(
				`${linkedin}/analytics/post-summary/${platform_post_id}/`,
			));
		}
		const reason = stop ?? "no_activity_id";
		readings.push({
			post_id,
			taken_at: now().toISOString(),
			metrics: allMetrics((metric) =>
				!stop && page
					? metricValue(page, metric)
					: { not_measured_reason: reason },
			),
		});
	}

	return intake(
		"/intake/linkedin-readings",
		syncShape,
		jsonPost({
			owner,
			run_on: runOn,
			started_at: started.toISOString(),
			finished_at: now().toISOString(),
			outcome: stop === "needs_sign_in" ? stop : stop ? "failed" : "ok",
			error: stop === "needs_sign_in" ? null : (stop ?? null),
			readings,
		}),
	);
}

type PageElement = {
	tagName: string;
	children: { length: number };
	textContent: string | null;
	nextElementSibling: PageElement | null;
	previousElementSibling: PageElement | null;
	parentElement: PageElement | null;
};
type PageDocument = {
	querySelector: (selectors: string) => unknown;
	querySelectorAll: (selectors: string) => Iterable<PageElement>;
};

function readPage(document: PageDocument, url: string, wanted: string[]) {
	const gate = Boolean(
		document.querySelector(
			'form[action*="/login"], form[action*="/checkpoint"], nav a[href*="/login"], #captcha-internal, #challenge-page, iframe[src*="captcha"], [data-test-id="challenge-page"]',
		),
	);
	const signedIn = Boolean(
		document.querySelector(
			'#global-nav .global-nav__me, #global-nav [href="/feed/"], nav [aria-label="Me"]',
		),
	);
	const heading = [...document.querySelectorAll("main h1, main h2")].some(
		(element) =>
			/^(?:post analytics|post summary|analytics)$/i.test(
				element.textContent?.trim() ?? "",
			),
	);
	const values: Record<string, string> = {};
	let summary = false;
	if (!gate && heading) {
		for (const label of document.querySelectorAll(
			"main dt, main span, main p, main h2, main h3",
		)) {
			if (label.children.length) continue;
			const caption = label.textContent?.trim() ?? "";
			const text = caption.toLowerCase();
			if (!wanted.includes(text)) continue;

			if (label.tagName === "DT") {
				const field = label.nextElementSibling;
				if (field?.tagName === "DD") {
					summary = true;
					values[text] = field.textContent?.trim() ?? "";
				}
				continue;
			}

			let field = label;
			while (field.parentElement?.textContent?.trim() === caption)
				field = field.parentElement;
			if (field.parentElement?.children.length !== 2) continue;
			const value = field.nextElementSibling ?? field.previousElementSibling;
			if (!value) continue;
			summary = true;
			values[text] = value.textContent?.trim() ?? "";
		}
	}
	return { url, gate, signedIn, summary, values };
}

export function linkedInSnapshot(document: PageDocument, url: string) {
	return readPage(document, url, Object.values(labels).flat());
}

const appleScript = `on run argv
	set operation to item 1 of argv
	if application "Google Chrome" is not running then error "Chrome is not open"
	tell application "Google Chrome"
		if operation is "open" then
			if (count of windows) is 0 then error "Chrome has no open window"
			set jsDisabled to ""
			repeat with ownerWindow in windows
				if mode of ownerWindow is "normal" then
					set collectorTab to make new tab at end of tabs of ownerWindow with properties {URL:"about:blank"}
					try
						tell collectorTab to execute javascript "1"
						return (id of ownerWindow as text) & ":" & (id of collectorTab as text)
					on error message
						close collectorTab
						if message does not contain "AppleScript is turned off" and message does not contain "Allow JavaScript from Apple Events" then error message
						set jsDisabled to message
					end try
				end if
			end repeat
			if jsDisabled is not "" then error jsDisabled
			error "Chrome needs a normal window"
		end if
		set ownerWindow to window id ((item 2 of argv) as integer)
		set collectorTab to first tab of ownerWindow whose id is ((item 3 of argv) as integer)
		if operation is "close" then
			close collectorTab
		else
			set URL of collectorTab to item 4 of argv
			repeat 100 times
				if not loading of collectorTab then exit repeat
				delay 0.1
			end repeat
			tell collectorTab to execute javascript (item 5 of argv)
		end if
	end tell
end run`;

export function chromeBrowser() {
	let tab: string[] | undefined;
	const run = async (...args: string[]) =>
		(
			await promisify(execFile)(
				"/usr/bin/osascript",
				["-e", appleScript, "--", ...args],
				{ timeout: 30_000 },
			)
		).stdout.trim();
	return {
		async load(url: string) {
			tab ??= (await run("open")).split(":");
			const js = `JSON.stringify((${readPage.toString()})(document, location.href, ${JSON.stringify(Object.values(labels).flat())}))`;
			return pageShape.parse(JSON.parse(await run("load", ...tab, url, js)));
		},
		async close() {
			if (tab) await run("close", ...tab);
		},
	};
}
