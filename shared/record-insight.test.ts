import assert from "node:assert/strict";
import { test } from "node:test";
import {
	compareRecordInsights,
	decodeRecordInsight,
	recordInsightExamples as examples,
	type InsightPriority,
	insightSubjectKey,
	isRecordInsight,
	type RecordInsightKind,
	recordInsightOpeners,
	recordInsightPriority,
} from "./record-insight.ts";

test("decodes all five source families across a JSON round trip", () => {
	for (const example of Object.values(examples)) {
		const value: unknown = JSON.parse(JSON.stringify(example));
		assert.ok(isRecordInsight(value));
		assert.deepEqual(decodeRecordInsight(value), example);
	}
	const { post: _post, ...evidence } = examples.inquiry.evidence;
	const inquiryWithoutPost = { ...examples.inquiry, evidence };
	assert.deepEqual(decodeRecordInsight(inquiryWithoutPost), inquiryWithoutPost);
	const practiceMatch = {
		...examples.public_research,
		headline: "Possible practice match",
		date_basis: "detected",
		evidence: examples.local_context.evidence,
	};
	assert.deepEqual(decodeRecordInsight(practiceMatch), practiceMatch);
	const trackedOrigin = {
		...examples.post_origin,
		headline: "Tracked source",
		evidence: {
			...examples.post_origin.evidence,
			attribution: "tracked_link",
			distribution: "organic",
		},
	};
	assert.deepEqual(decodeRecordInsight(trackedOrigin), trackedOrigin);
});

test("publishes the source priorities and fixed call questions for producers", () => {
	const priorities: Record<RecordInsightKind, InsightPriority> = {
		inquiry: 1,
		warm_reply: 2,
		public_research: 3,
		post_origin: 4,
		local_context: 5,
	};
	assert.deepEqual(recordInsightPriority, priorities);
	assert.equal(
		recordInsightOpeners.lease_timeline_audit,
		"Which renewal date would you like to check first?",
	);
	assert.equal(
		recordInsightOpeners.local_context,
		"Would this area fit your search?",
	);
});

test("preserves missing metrics, measured zero, and distinct per-metric dates independently", () => {
	const { post } = examples.inquiry.evidence;
	const whole_post_metrics = {
		measured_on: "2026-12-22",
		window_days: 7,
		comments: 0,
	};
	const decoded = decodeRecordInsight({
		...examples.inquiry,
		evidence: {
			...examples.inquiry.evidence,
			post: { ...post, whole_post_metrics },
		},
	});
	assert.ok(decoded?.kind === "inquiry");
	assert.deepEqual(
		decoded.evidence.post?.whole_post_metrics,
		whole_post_metrics,
	);
	const splitDates = {
		measured_on: "2026-12-22",
		window_days: 7,
		reactions: 12,
		reactions_measured_on: "2026-12-22",
		comments: 3,
		comments_measured_on: "2026-12-20",
	};
	const decodedSplit = decodeRecordInsight({
		...examples.inquiry,
		evidence: {
			...examples.inquiry.evidence,
			post: { ...post, whole_post_metrics: splitDates },
		},
	});
	assert.ok(decodedSplit?.kind === "inquiry");
	assert.deepEqual(decodedSplit.evidence.post?.whole_post_metrics, splitDates);
});

test("ignores absent and malformed additions", () => {
	const inquiry = examples.inquiry;
	const { post } = inquiry.evidence;
	const badMetrics = (metrics: object) => ({
		...inquiry,
		evidence: {
			...inquiry.evidence,
			post: {
				...post,
				whole_post_metrics: { ...post.whole_post_metrics, ...metrics },
			},
		},
	});
	const invalid = [
		undefined,
		null,
		[],
		{ ...inquiry, kind: "inquiry_page_view" },
		{ ...inquiry, source_id: " " },
		{ ...inquiry, priority: 5 },
		{ ...inquiry, event_date: "2026-02-30T15:00:00Z" },
		{ ...inquiry, date_basis: "published" },
		{ ...inquiry, unseen: "true" },
		{ ...inquiry, opener_prompt: "Free text?" },
		{ ...inquiry, evidence: { ...inquiry.evidence, tracking_code: "example" } },
		{
			...inquiry,
			evidence: {
				...inquiry.evidence,
				offer: { slug: "site_benchmark", label: "Site benchmark" },
			},
		},
		badMetrics({ window_days: 6 }),
		badMetrics({ reactions: -1 }),
		badMetrics({ reactions: null }),
		badMetrics({ comments: 1.5 }),
		badMetrics({ measured_on: "2026-02-30" }),
		badMetrics({ reactions_measured_on: "2026-02-30" }),
		badMetrics({ comments_measured_on: "2026-12-20" }),
		{
			...inquiry,
			evidence: {
				...inquiry.evidence,
				post: {
					...post,
					whole_post_metrics: {
						measured_on: "2026-12-22",
						window_days: 7,
						comments: 3,
						reactions_measured_on: "2026-12-22",
					},
				},
			},
		},
		{
			...examples.warm_reply,
			evidence: { ...examples.warm_reply.evidence, body: "Example reply" },
		},
		{ ...examples.warm_reply, opener_prompt: inquiry.opener_prompt },
		{
			...examples.public_research,
			evidence: {
				...examples.public_research.evidence,
				source_url: "https://user@registry.example.test/1",
			},
		},
		{ ...examples.post_origin, headline: "Tracked source" },
		{
			...examples.local_context,
			evidence: {
				...examples.local_context.evidence,
				source_url: "javascript:alert(1)",
			},
		},
		{
			...examples.local_context,
			evidence: {
				...examples.local_context.evidence,
				radar_stage: "withdrawn",
			},
		},
	];
	for (const value of invalid)
		assert.equal(decodeRecordInsight(value), undefined, JSON.stringify(value));
});

test("ranks by source priority, unseen request, date and ascending source ID", () => {
	const olderUnseen = examples.inquiry;
	const latestSeen = {
		...olderUnseen,
		source_id: "00000000-0000-4000-8000-000000000009",
		unseen: false,
		event_date: "2026-12-24T15:00:00Z",
	};
	const latestUnseen = {
		...latestSeen,
		source_id: "00000000-0000-4000-8000-000000000008",
		unseen: true,
	};
	const sameInstant = {
		...latestUnseen,
		source_id: "00000000-0000-4000-8000-000000000007",
		event_date: "2026-12-24T09:00:00-06:00",
	};
	const ranked = [
		examples.local_context,
		examples.post_origin,
		latestSeen,
		olderUnseen,
		examples.public_research,
		latestUnseen,
		examples.warm_reply,
		sameInstant,
	];
	assert.deepEqual(ranked.sort(compareRecordInsights), [
		sameInstant,
		latestUnseen,
		olderUnseen,
		latestSeen,
		examples.warm_reply,
		examples.public_research,
		examples.post_origin,
		examples.local_context,
	]);
	assert.ok(
		compareRecordInsights(sameInstant, {
			...latestUnseen,
			event_date: "2026-12-24T15:00:00.000001Z",
		}) > 0,
	);
	assert.equal(
		insightSubjectKey({ kind: "lead", id: "record" }),
		"lead:record",
	);
	assert.equal(
		insightSubjectKey({ kind: "deal", id: "record" }),
		"deal:record",
	);
});
