import { type Context, type ErrorHandler, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { actionLinks } from "./action-links.ts";
import { activityDealAttribution } from "./activity/deal-attribution.ts";
import { dealNoteDoor } from "./activity/deal-note.ts";
import { emailSummary } from "./activity/email-summary.ts";
import { filedEmails } from "./activity/filed-emails.ts";
import { firstTimeSenderRoutes } from "./activity/first-time-senders.ts";
import { mailContactPolicy } from "./activity/mail-contact-policy.ts";
import { activityDoor } from "./activity/next-record.ts";
import { activity } from "./activity/routes.ts";
import {
	type AgentVerifyAccessEnv,
	agentVerifyMint,
	agentVerifyRedemption,
} from "./agent-verify.ts";
import { Refusal, refuse } from "./answer.ts";
import { attachmentFiles, attachments, dealDocuments } from "./attachments.ts";
import { cadence } from "./cadence.ts";
import { calendarDismissal, nextAgenda } from "./calendar/next-agenda.ts";
import { calendarMeetings } from "./calendar/range.ts";
import { clientDeals } from "./clients/deals.ts";
import { directory } from "./clients/routes.ts";
import { commissionSplits } from "./commission-splits.ts";
import { accessDoor, type CompareEnv, compareDoor } from "./compare-door.ts";
import { connection } from "./connection.ts";
import { dealClosing } from "./deal-closing.ts";
import { dealField } from "./deal-field.ts";
import { dealUpdate } from "./deal-update.ts";
import { attentionAlertJobs } from "./deals/attention-alerts.ts";
import { autoOfferTour, mailChanges } from "./deals/auto-offer-tour.ts";
import { callCaptureJobs, callCaptureReview } from "./deals/call-capture.ts";
import { callContextJobs, dealCallContext } from "./deals/call-context.ts";
import { dealCallOutcomes } from "./deals/call-outcomes.ts";
import { clientLeases } from "./deals/client-leases.ts";
import { dealClientWebsite } from "./deals/client-website.ts";
import { openClientWebsite } from "./deals/client-website-access.ts";
import { dealClientWebsiteContents } from "./deals/client-website-contents.ts";
import { closingAnniversaries } from "./deals/closing-anniversaries.ts";
import { criticalDates } from "./deals/critical-dates.ts";
import { contractDateWarningJobs } from "./deals/date-warnings.ts";
import { dealFieldRestore } from "./deals/field-restore.ts";
import {
	leaseCandidates,
	leaseExtractions,
	leaseSaves,
} from "./deals/lease-intake.ts";
import { marketSurvey } from "./deals/market-survey.ts";
import { marketTerms } from "./deals/market-terms.ts";
import { nationalAccounts } from "./deals/national-accounts.ts";
import {
	automaticPhaseUndo,
	dealJobs,
	nextDeals,
} from "./deals/next-change.ts";
import { notificationReads } from "./deals/notification-reads.ts";
import { dealOutcomeLearning } from "./deals/outcome-learning.ts";
import { dealParticipants } from "./deals/participants.ts";
import { dealPlanDates } from "./deals/plan-dates.ts";
import { dealPresentation } from "./deals/presentation/draft.ts";
import { dealSourceReads, deals } from "./deals/routes.ts";
import { dealTours } from "./deals/tours.ts";
import { typicalLengths } from "./deals/typical-lengths.ts";
import { dealWatch } from "./deals/watch.ts";
import { workflowSuggestions } from "./deals/workflow-suggestions.ts";
import { docRoutes } from "./doc.ts";
import { docBriefRoutes } from "./doc-brief.ts";
import { decisionCommands, withDecisionMail } from "./doc-deal-decisions.ts";
import { draftRewriteRoutes } from "./doc-draft-rewrites.ts";
import { docExclusionRuleRoutes } from "./doc-exclusion-rules.ts";
import { docHandledRoutes } from "./doc-handled.ts";
import {
	approveDocLinkFileWrite,
	claimDocLink,
	completeDocLink,
	docLinkRoutes,
	openDocLinkSocket,
	progressDocLink,
	readDocLinkAttachment,
	readDocLinkPartnerPing,
} from "./doc-link-routes.ts";
import { docMcp } from "./doc-mcp.ts";
import { docPreferenceRoutes } from "./doc-preferences.ts";
import type { DocSkillBindings } from "./doc-skill-results.ts";
import { docVoiceRoutes } from "./doc-voice.ts";
import { docWorkLinkRoutes, docWorkRoutes } from "./doc-work.ts";
import { docWorkDecisionRoutes } from "./doc-work-routes.ts";
import { failureKind } from "./failure.ts";
import { heldStepReviews } from "./held-steps.ts";
import { homeBoot } from "./home-boot.ts";
import { homeDropReasons } from "./home-drop-reasons.ts";
import { homeDealDecisions, homeInbox } from "./home-inbox.ts";
import { homeMarks } from "./home-marks.ts";
import { homeToday } from "./home-today.ts";
import { homeVendorFocus } from "./home-vendor-focus.ts";
import {
	heldInvoices,
	invoiceJobs,
	invoiceUndo,
} from "./invoice-application.ts";
import { invoiceEvidence } from "./invoice-evidence.ts";
import { invoicePayment } from "./invoice-payment.ts";
import { invoices } from "./invoices.ts";
import { jobHealthJobs } from "./job-health.ts";
import { jobRuns } from "./job-runs.ts";
import { knowledgeDrafts } from "./knowledge/drafts.ts";
import { marketKnowledge } from "./knowledge/market.ts";
import { knowledgeRefresh } from "./knowledge/refresh.ts";
import { knowledgeReview } from "./knowledge/review.ts";
import { playbookSnapshots } from "./knowledge/snapshots.ts";
import {
	workflowJobSaves,
	workflowSaves,
} from "./knowledge/workflow-routes.ts";
import { leadManagementJobs } from "./lead-management/jobs.ts";
import { leadManagement } from "./lead-management/routes.ts";
import { leadChanges } from "./leads/changes.ts";
import { leadEmailIntake, leadOutreachMail } from "./leads/email-intake.ts";
import { leads } from "./leads/routes.ts";
import { leadSourceSenders } from "./leads/source-senders.ts";
import { livePublishContext, livePublishStore } from "./live/publish.ts";
import { jobLive, partnerLive } from "./live/routes.ts";
import { adControls } from "./marketing/ads/controls.ts";
import { paidAds } from "./marketing/ads/routes.ts";
import { marketingBrain } from "./marketing/brain.ts";
import { marketingInquiries } from "./marketing/inquiries/routes.ts";
import { linkedinSync } from "./marketing/linkedin-sync.ts";
import {
	marketingAttributions,
	trackedLinkRedirects,
} from "./marketing/links.ts";
import { partnerMarketingQueue } from "./marketing/queue.ts";
import { marketingReadings } from "./marketing/readings.ts";
import { postReview } from "./marketing/review.ts";
import { socialSignIn } from "./marketing/sign-in.ts";
import { marketingSpikes } from "./marketing/spikes.ts";
import { syncStatus } from "./marketing/sync-status.ts";
import { marketingTemplates } from "./marketing/templates.ts";
import { marketingTerritorySignals } from "./marketing/territory-signals.ts";
import { partnerMarketingWeek, studioMarketingWeek } from "./marketing/week.ts";
import { mondayReviewMarks } from "./monday-review/marks.ts";
import { mondayReviewReads } from "./monday-review/read.ts";
import { morningDigestJobs } from "./morning-digest.ts";
import { type JobAccessEnv, jobStamp, userStamp } from "./next-door.ts";
import { nextStep } from "./next-step.ts";
import {
	automaticStepUndo,
	nextSteps,
	stepReconciliation,
} from "./next-steps.ts";
import { ontologyReads } from "./ontology/routes.ts";
import { opportunityRoutes } from "./opportunities/routes.ts";
import {
	claudeApp,
	claudeResource,
	type OwnClaudeEnv,
} from "./own-claude/routes.ts";
import {
	contactEnrichment,
	partyContactChannels,
} from "./parties/contact-enrichment.ts";
import { introductions } from "./parties/introductions.ts";
import { partyLinks } from "./parties/links.ts";
import { partyRoles } from "./parties/roles.ts";
import { parties } from "./parties/routes.ts";
import { partnerGoogle } from "./partner-google.ts";
import {
	type PartnerSessionEnv,
	partnerRevokeOtherSessions,
	partnerRevokeSession,
	partnerSessionStatus,
	partnerSessions,
	partnerSignOut,
	requireFreshPartnerSession,
	requirePartnerSession,
} from "./partner-session.ts";
import { partySearch } from "./party-search.ts";
import { paymentReceiptEvidence } from "./payment-receipt-evidence.ts";
import {
	type PhonePushBindings,
	phonePushRoutes,
} from "./phone-push/routes.ts";
import { type IntakeEnv, intake } from "./post-intake.ts";
import { preferenceSaves, preferences } from "./preferences.ts";
import { propertySearch } from "./property-search.ts";
import {
	proposalDecisions,
	proposalHandoffs,
	proposalJobs,
} from "./proposals.ts";
import { prospectAdd } from "./prospects/add.ts";
import { prospectChanges } from "./prospects/changes.ts";
import { prospectReads } from "./prospects/read.ts";
import { recordVisitReads, recordVisitSaves } from "./record-visits.ts";
import {
	relationshipMailIntroductions,
	relationships,
} from "./relationships/routes.ts";
import { replyDrafts, replyJobs } from "./reply-drafts.ts";
import { routerQueue } from "./router-queue.ts";
import { search } from "./search/routes.ts";
import {
	formatServerTiming,
	runWithServerTiming,
	suppressServerTiming,
} from "./server-timing.ts";
import { equalTokens, sessionRefusals } from "./session.ts";
import { type SignInFixtureEnv, signInFixtures } from "./sign-in-fixtures.ts";
import { territoryRadarJobs } from "./territory-radar/jobs.ts";
import { territoryRadar } from "./territory-radar/routes.ts";
import { updateReads, updates } from "./updates.ts";
import {
	corporateVendorPromotion,
	corporateVendorReads,
} from "./vendors/corporate.ts";
import { vendorEmailThread } from "./vendors/email-thread.ts";
import { vendorMeetings } from "./vendors/meeting-routes.ts";
import { vendorRelationships } from "./vendors/relationships.ts";
import { vendorSummary } from "./vendors/summary.ts";
import { weeklyCallExcerpts } from "./weekly-call/extract.ts";
import { weeklyCallInputs } from "./weekly-call/inputs.ts";
import { weeklyMediaLinkRoutes } from "./weekly-call/media.ts";
import { weeklyPrepare } from "./weekly-call/prepare.ts";
import { weeklyReview } from "./weekly-call/review.ts";
import { weeklySegmentsLinkRoutes } from "./weekly-call/segments.ts";
import { weeklyCalls } from "./weekly-call/session.ts";
import { changes } from "./who-did-what.ts";
import { workflowPlaybook } from "./workflow/playbook-graph.ts";

export type WorkerEnv = JobAccessEnv &
	AgentVerifyAccessEnv &
	OwnClaudeEnv &
	CompareEnv &
	PartnerSessionEnv &
	SignInFixtureEnv &
	IntakeEnv & {
		Bindings: DocSkillBindings &
			PhonePushBindings & {
				CF_VERSION_METADATA: { id: string; tag?: string };
				APP_DOOR_KEY?: string;
			};
	};

const nextReads = Object.fromEntries(
	[
		"ACTIVITY_READ_SCHEMA",
		"DEALS_READ_SCHEMA",
		"DIRECTORY_READ_SCHEMA",
		"HOME_INBOX_READ_SCHEMA",
		"INVOICES_READ_SCHEMA",
		"LEADS_READ_SCHEMA",
		"RELATIONSHIPS_READ_SCHEMA",
		"SEARCH_READ_SCHEMA",
	].map((binding) => [binding, { value: "next" }]),
);

let startedAt: string | undefined;

export function recordWorkerStart() {
	startedAt ??= new Date().toISOString();
}

const handleFailure: ErrorHandler<WorkerEnv> = (error, c) => {
	if (error instanceof HTTPException && error.status < 500) {
		const response = error.getResponse();
		return c.newResponse(response.body, response);
	}
	c.header("Cache-Control", "no-store");
	return refuse(c, new Refusal(500, "unhandled_verb_failure"), undefined, {
		kind: failureKind(error),
	});
};

function optionalWaitUntil(c: Context<WorkerEnv>) {
	try {
		const ctx = c.executionCtx;
		return (work: Promise<unknown>) => ctx.waitUntil(work);
	} catch (error) {
		if (
			!(error instanceof Error) ||
			error.message !== "This context has no ExecutionContext"
		)
			throw error;
		return undefined;
	}
}

// Routes match the raw path as the old door did, but still decode their values.
function workerRouter() {
	const router = new Hono<WorkerEnv>({
		getPath: (request) => new URL(request.url).pathname,
	});
	router.onError(handleFailure);
	router.use("*", (c, next) => {
		recordWorkerStart();
		// A rejected request can finish before it opens a lazy binding.
		c.env = Object.create(c.env ?? null, nextReads);
		const live = livePublishStore(c.env, optionalWaitUntil(c));
		return runWithServerTiming((timing) =>
			livePublishContext.run(live, async () => {
				await next();
				if (timing.suppressed || !c.finalized || c.res.status === 101) return;
				const header = formatServerTiming(
					timing,
					performance.now(),
					c.res.headers.get("Server-Timing"),
				);
				try {
					c.res.headers.set("Server-Timing", header);
				} catch (error) {
					if (!(error instanceof TypeError)) throw error;
					if (!c.res.bodyUsed) c.header("Server-Timing", header);
				}
			}),
		);
	});
	router.notFound((c) => c.json({ error: "not_found" }, 404));
	return router;
}

const app = workerRouter();
export const partnerApp = workerRouter();
app.route("/", claudeResource);
partnerApp.use("*", (_c, next) => withDecisionMail(next));
partnerApp.route("/", claudeApp);

app.get("/health", (c) => {
	const { id, tag } = c.env.CF_VERSION_METADATA;
	return c.json({
		ok: true,
		version: id,
		...(tag?.trim() && { release: tag, started_at: startedAt }),
	});
});

const engine = new Hono<WorkerEnv>()
	.get("/whoami", (c) => c.json(c.get("partner")))
	.route("/", activity)
	.route("/", calendarMeetings)
	.route("/", directory)
	.route("/", connection)
	.route("/", deals)
	.route("/", dealField)
	.route("/", dealClosing)
	.route("/", dealUpdate)
	.route("/", homeDropReasons)
	.route("/", homeInbox)
	.route("/", homeToday)
	.route("/", invoices)
	.route("/", leads)
	.route("/", nextStep)
	.route("/", relationships)
	.route("/", search)
	.route("/", updates)
	.route("/", changes)
	.route("/", preferences)
	.route("/", vendorMeetings)
	.route("/", vendorSummary)
	.route("/", corporateVendorReads)
	.route("/", vendorRelationships);

export const partnerApi = new Hono<WorkerEnv>();
partnerApi.use("/api/engine/*", userStamp);
partnerApi.route("/api/engine/doc", docHandledRoutes);
partnerApi.route("/api/engine/doc", docExclusionRuleRoutes);
partnerApi.route("/api/engine", firstTimeSenderRoutes);
partnerApi.route("/api/engine/doc", docWorkRoutes);
partnerApi.route("/api/engine/doc", docWorkDecisionRoutes);
partnerApi.get("/api/engine/doc/deal-decisions", homeDealDecisions);
partnerApi.route("/api/engine/doc/deal-decisions", decisionCommands);
partnerApi.route("/api/engine", territoryRadar);
partnerApi.route("/api/engine", leadManagement);
partnerApi.route("/api/engine", opportunityRoutes);
partnerApi.route("/api/engine", dealTours);
partnerApi.route("/api/engine", mailChanges);
partnerApi.route("/api/engine", dealSourceReads);
partnerApi.route("/api/engine", leaseCandidates);
partnerApi.route("/api/engine", leaseSaves);
partnerApi.route("/api/engine", dealFieldRestore);
partnerApi.route("/api/engine", recordVisitReads);
partnerApi.route("/api/engine", recordVisitSaves);
partnerApi.route("/api/engine", vendorEmailThread);
partnerApi.route("/api/engine", playbookSnapshots);
partnerApi.route("/api/engine", workflowPlaybook);
partnerApi.route("/api/engine", heldInvoices);
partnerApi.route("/api/engine", relationshipMailIntroductions);
partnerApi.route("/api/engine", dealOutcomeLearning);
partnerApi.route("/api/engine", engine);
partnerApi.route("/api/engine", dealCallContext);
partnerApi.route("/api/engine", callCaptureReview);
partnerApi.route("/api/engine", leadChanges);
partnerApi.route("/api/engine", partySearch);
partnerApi.route("/api/engine", parties);
partnerApi.route("/api/engine", partyContactChannels);
partnerApi.route("/api/engine", partyRoles);
partnerApi.route("/api/engine", corporateVendorPromotion);
partnerApi.route("/api/engine", partyLinks);
partnerApi.route("/api/engine", introductions);
partnerApi.route("/api/engine", propertySearch);
partnerApi.route("/api/engine", clientLeases);
partnerApi.route("/api/engine", clientDeals);
partnerApi.route("/api/engine", marketSurvey);
partnerApi.route("/api/engine", marketTerms);
partnerApi.route("/api/engine", closingAnniversaries);
partnerApi.route("/api/engine", prospectReads);
partnerApi.route("/api/engine", prospectChanges);
partnerApi.route("/api/engine", nextDeals);
partnerApi.route("/api/engine", typicalLengths);
partnerApi.route("/api/engine", dealPlanDates);
partnerApi.route("/api/engine", automaticPhaseUndo);
partnerApi.route("/api/engine", nationalAccounts);
partnerApi.route("/api/engine", dealParticipants);
partnerApi.route("/api/engine", dealClientWebsite);
partnerApi.route("/api/engine", openClientWebsite);
partnerApi.route("/api/engine", criticalDates);
partnerApi.route("/api/engine", nextSteps);
partnerApi.route("/api/engine", heldStepReviews);
partnerApi.route("/api/engine", homeBoot);
partnerApi.route("/api/engine", homeMarks);
partnerApi.route("/api/engine", homeVendorFocus);
partnerApi.route("/api/engine", mondayReviewReads);
partnerApi.route("/api/engine", ontologyReads);
partnerApi.route("/api/engine", mondayReviewMarks);
partnerApi.route("/api/engine", weeklyCalls);
partnerApi.route("/api/engine", weeklyCallInputs);
partnerApi.route("/api/engine", weeklyCallExcerpts);
partnerApi.route("/api/engine", weeklyPrepare);
partnerApi.route("/api/engine", weeklyReview);
partnerApi.route("/api/engine", automaticStepUndo);
partnerApi.route("/api/engine", invoiceUndo);
partnerApi.route("/api/engine", invoicePayment);
partnerApi.route("/api/engine", commissionSplits);
partnerApi.route("/api/engine", proposalDecisions);
partnerApi.route("/api/engine", proposalHandoffs);
partnerApi.route("/api/engine", nextAgenda);
partnerApi.route("/api/engine", calendarDismissal);
partnerApi.route("/api/engine", jobRuns);
partnerApi.route("/api/engine", activityDoor);
partnerApi.route("/api/engine", prospectAdd);
partnerApi.route("/api/engine", attachmentFiles);
partnerApi.route("/api/engine", dealDocuments);
partnerApi.route("/api/engine", replyDrafts);
partnerApi.route("/api/engine", updateReads);
partnerApi.route("/api/engine", preferenceSaves);
partnerApi.route("/api/engine", workflowSaves);
partnerApi.route("/api/engine", knowledgeReview);
partnerApi.route("/api/engine", knowledgeRefresh);
partnerApi.route("/api/engine", knowledgeDrafts);
partnerApi.route("/api/engine", marketKnowledge);
partnerApi.route("/api/engine", syncStatus);
partnerApi.route("/api/engine", socialSignIn);
partnerApi.route("/api/engine", partnerMarketingWeek);
partnerApi.route("/api/engine", partnerMarketingQueue);
partnerApi.route("/api/engine", marketingTemplates);
partnerApi.route("/api/engine", marketingBrain);
partnerApi.route("/api/engine", marketingReadings);
partnerApi.route("/api/engine", marketingAttributions);
partnerApi.route("/api/engine", marketingInquiries);
partnerApi.route("/api/engine", paidAds);
partnerApi.route("/api/engine", adControls);
partnerApi.route("/api/engine/marketing", postReview);

const docLinkBodyLimit = bodyLimit({
	maxSize: 512 * 1024,
	onError: (c) => c.body(null, 413, { "Cache-Control": "no-store" }),
});
app.use("/api/engine/doc/link/work/*", docLinkBodyLimit);
app.route("/api/engine/doc/link/work", docWorkLinkRoutes);
app.route("/api/engine/doc/link/work", weeklyMediaLinkRoutes);
app.route("/api/engine/doc/link/work", weeklySegmentsLinkRoutes);
app.get("/api/engine/doc/link/live", openDocLinkSocket);
app.post("/api/engine/doc/link/claim", docLinkBodyLimit, claimDocLink);
app.post("/api/engine/doc/link/result", docLinkBodyLimit, completeDocLink);
app.post("/api/engine/doc/link/progress", docLinkBodyLimit, progressDocLink);
app.post(
	"/api/engine/doc/link/file-write",
	bodyLimit({
		// A preview byte can take six bytes when escaped in JSON.
		maxSize: 2 * 1024 * 1024,
		onError: (c) => c.body(null, 413, { "Cache-Control": "no-store" }),
	}),
	approveDocLinkFileWrite,
);
app.get("/api/engine/doc/link/attachments/:id", readDocLinkAttachment);
app.get("/api/engine/doc/link/partner-pings/:id", readDocLinkPartnerPing);
app.all("/api/engine/doc/mcp", docLinkBodyLimit, docMcp);
app.all("/api/engine/*", (c) =>
	c.json(sessionRefusals[401](), 401, { "Cache-Control": "no-store" }),
);
partnerApp.route("/", partnerGoogle);
partnerApp.route("/", agentVerifyRedemption);
partnerApp.get("/auth/session", requirePartnerSession, partnerSessionStatus);
partnerApp.get("/auth/sessions", requirePartnerSession, partnerSessions);
partnerApp.post(
	"/auth/sessions/:id/revoke",
	requirePartnerSession,
	requireFreshPartnerSession("/settings"),
	partnerRevokeSession,
);
partnerApp.post(
	"/auth/sessions/revoke-others",
	requirePartnerSession,
	requireFreshPartnerSession("/settings"),
	partnerRevokeOtherSessions,
);
partnerApp.post("/auth/signout", requirePartnerSession, partnerSignOut);
partnerApp.route("/api/engine", partnerLive);
partnerApp.route("/api/engine", phonePushRoutes);
partnerApp.use("/api/engine/*", requirePartnerSession);
partnerApp.route("/api/engine/doc", docBriefRoutes);
partnerApp.route("/api/engine/doc", docPreferenceRoutes);
partnerApp.route("/api/engine/doc", docVoiceRoutes);
partnerApp.use("/api/engine/action-links/*", (_c, next) => {
	suppressServerTiming();
	return next();
});
partnerApp.route("/api/engine", actionLinks);
partnerApp.route("/api/engine", activityDealAttribution);
partnerApp.route("/api/engine", dealCallOutcomes);
partnerApp.route("/api/engine", dealWatch);
partnerApp.route("/api/engine", dealClientWebsiteContents);
partnerApp.route("/api/engine", dealPresentation);
partnerApp.route("/", partnerApi);
// Mounted routes use the parent handler. Direct callers need the same boundary.
partnerApi.onError(handleFailure);
partnerApp.route("/api/engine/doc", docRoutes());
partnerApp.route("/api/engine/doc", draftRewriteRoutes);
partnerApp.route("/api/engine/doc", docLinkRoutes);

// The app forwards only /api/engine/*, so this door is reached directly.
app.use(
	"/compare/:partner/engine/*",
	accessDoor("compare", (env) => env.ACCESS_AUD),
	compareDoor,
);
app.route("/compare/:partner/engine", engine);

// The Friday batch hands its posts to the engine here.
app.use(
	"/intake/*",
	accessDoor("intake", (env) => env.INTAKE_ACCESS_AUD),
);
app.route("/intake", intake);
app.route("/intake", linkedinSync);
app.route("/intake", studioMarketingWeek);
app.route("/intake", marketingSpikes);
app.route("/intake", marketingTerritorySignals);
app.route("/", trackedLinkRedirects);

app.route("/jobs", agentVerifyMint);
app.use(
	"/jobs/*",
	accessDoor("jobs", (env) => env.JOBS_ACCESS_AUD),
	async (c, next) => {
		const principal = c.get("accessPrincipal");
		const verifier = c.env.AGENT_VERIFY_ACCESS_CLIENT_ID?.trim();
		if (
			c.env.AGENT_VERIFY_ACCESS_AUD &&
			verifier &&
			principal &&
			(await equalTokens(verifier, principal))
		)
			return c.json(sessionRefusals[403](), 403);
		await next();
	},
	jobStamp,
);
app.route("/jobs", jobLive);
app.route("/jobs", jobHealthJobs);
app.route("/jobs", territoryRadarJobs);
app.route("/jobs", leadManagementJobs);
app.route("/jobs", cadence);
app.route("/jobs", nextDeals);
app.route("/jobs", notificationReads);
app.route("/jobs", attentionAlertJobs);
app.route("/jobs", contractDateWarningJobs);
app.route("/jobs", morningDigestJobs);
app.route("/jobs", workflowSuggestions);
app.route("/jobs", workflowJobSaves);
app.route("/jobs", dealJobs);
app.route("/jobs", callContextJobs);
app.route("/jobs", callCaptureJobs);
app.route("/jobs", invoiceJobs);
app.route("/jobs", nextSteps);
app.route("/jobs", stepReconciliation);
app.route("/jobs", proposalJobs);
app.route("/jobs", leadEmailIntake);
app.route("/jobs", leadSourceSenders);
app.route("/jobs", routerQueue);
app.route("/jobs", autoOfferTour);
app.route("/jobs", contactEnrichment);
app.route("/jobs", nextAgenda);
app.use("/jobs/activities", leadOutreachMail);
app.route("/jobs", activityDoor);
app.route("/jobs", emailSummary);
app.route("/jobs", dealNoteDoor);
app.route("/jobs", filedEmails);
app.route("/jobs", attachmentFiles);
app.route("/jobs", attachments);
app.route("/jobs", leaseExtractions);
app.route("/jobs", leaseSaves);
app.route("/jobs", replyJobs);
app.route("/jobs", mailContactPolicy);
app.route("/jobs", invoiceEvidence);
app.route("/jobs", paymentReceiptEvidence);
app.route("/jobs", signInFixtures);

export default {
	fetch: (...args: Parameters<typeof app.fetch>) =>
		withDecisionMail(() => app.fetch(...args)),
	// In-process callers supply their own source validator.
	request: app.request,
};
