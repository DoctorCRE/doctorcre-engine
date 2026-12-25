import { PARTNERS, type Partner } from "../../shared/directory.ts";
import type {
	Action,
	Decision,
	Exclusions,
	Fact,
} from "../../shared/relationships-core.ts";
import type {
	ActiveAsk,
	ActivePermission,
	AskBasis,
	Connector,
	FirmSummary,
	IntroBody,
	RouteOption,
} from "../../shared/relationships-intro.ts";
import type { LeadRouteSummary } from "../../shared/relationships-record.ts";
import { sortedHash } from "../save.ts";
import { firmSummary, notExcluded } from "./candidates.ts";
import { contactFact } from "./contact-evidence.ts";
import type {
	AskFacts,
	Introducer,
	IntroFacts,
	Link,
	PermissionFacts,
	Target,
} from "./intro-facts.ts";

const OFFER_DAYS = 90;
const SHOWN = 3;

type ConnectorRoute = Extract<RouteOption, { kind: "connector" }>;
type RouteBasis = Exclude<AskBasis, "roster">;
export type IntroOptions = {
	firms: FirmSummary;
	routes: RouteOption[];
	someone_to_ask: Connector[];
	open_asks: ActiveAsk[];
	permissions: ActivePermission[];
};

export const partnerNames: Record<Partner, string> = {
	joe: "Joe",
	dell: "Dell",
};

export const dayText = (day: string) =>
	new Date(`${day}T00:00Z`).toLocaleDateString("en-US", {
		month: "short",
		day: "numeric",
		year: "numeric",
		timeZone: "UTC",
	});

/** An offer stands for 90 days when we know its day and who it was made to. */
function basisOf(link: Link): RouteBasis {
	if (link.kind === "knows") return "acquaintance";
	return link.age !== null && link.age <= OFFER_DAYS && link.recipient
		? "offer"
		: "recheck";
}

export const askBasis = (link: Link | undefined): AskBasis =>
	link ? basisOf(link) : "roster";

/** What an ask acts on. The decision and the save both build its version here. */
export const handoffVersion = ({
	connector,
	target,
	link,
	open_ask_id,
	held_party_id,
}: {
	connector: string;
	target: string;
	link: Link | undefined;
	open_ask_id: string | undefined;
	/** The connector or target we may not ask about. */
	held_party_id: string | null;
}) =>
	sortedHash({
		kind: "connector_ask",
		connector_party_id: connector,
		target_party_id: target,
		held_party_id,
		open_ask_id: open_ask_id ?? null,
		basis: askBasis(link),
		party_link_id: link?.id ?? null,
		party_link_ended_on: link?.ended_on ?? null,
		party_link_recipient_user_id: link?.recipient_user_id ?? null,
	});

export function linkFact(link: Link, connector: string, target: string): Fact {
	const offered = link.kind === "can_introduce";
	return {
		id: `link:${link.id}`,
		text: offered
			? `${connector} offered to introduce ${link.recipient ? partnerNames[link.recipient] : "us"} to ${target}.`
			: `${connector} and ${target} know each other.`,
		on: link.started_on,
		precision: link.started_on ? "day" : "unknown",
		trust: offered ? "offered" : "recorded",
		partner: link.recipient,
	};
}

function permissionFact(permission: PermissionFacts): Fact {
	const { connector, target, granted_to, expires_on } = permission;
	return {
		id: `permission:${permission.id}`,
		text: `${connector.name} said ${partnerNames[granted_to]} can use their name with ${target.name} once, before ${dayText(expires_on)}.`,
		on: permission.granted_on,
		precision: "day",
		trust: "recorded",
		partner: granted_to,
	};
}

const activeAsk = (
	{ response, answered_on: _, ...ask }: AskFacts,
	viewer: Partner,
): ActiveAsk => ({
	...ask,
	can_answer: ask.assigned_to === viewer,
	version: sortedHash({
		kind: "ask_response",
		id: ask.id,
		response,
		answered_at: null,
		next_step_id: ask.next_step_id,
	}),
});

const activePermission = (
	permission: PermissionFacts,
	viewer: Partner,
): ActivePermission => ({
	...permission,
	can_end: permission.granted_to === viewer,
	version: sortedHash({
		kind: "name_permission",
		id: permission.id,
		used_at: null,
		revoked_at: null,
		expires_on: permission.expires_on,
	}),
});

const firstSentences: Record<RouteBasis, (target: string) => string> = {
	offer: (target) =>
		`You offered to introduce us to ${target}. Would you make that introduction?`,
	recheck: (target) =>
		`Does your offer to introduce us to ${target} still stand?`,
	acquaintance: (target) => `Would ${target} welcome an introduction to us?`,
};

function reasonToHesitate(
	connector: Omit<Connector, "limit">,
	link: Link | undefined,
	viewer: Partner,
) {
	const { handoff, last_answer } = connector;
	const { name } = connector.connector;
	if (handoff.blocked) return handoff.blocked;
	if (last_answer?.response === "not_now")
		return `${name} said not now on ${dayText(last_answer.on)}.`;
	if (!link)
		return "They were on a deal together. Nobody has recorded that they know each other.";
	if (link.kind === "knows") return `${name} has not offered an introduction.`;
	if (handoff.basis === "recheck") {
		const doubt =
			link.age === null
				? "The offer has no date."
				: link.age > OFFER_DAYS
					? `The offer is ${link.age} days old.`
					: "Nobody recorded who the offer was made to.";
		return `${doubt} Check it still stands.`;
	}
	return link.recipient && link.recipient !== viewer
		? `The offer was made to ${partnerNames[link.recipient]}.`
		: null;
}

function connectorOf(
	{ id, name, firms, links, owner }: Introducer,
	target: Target,
	facts: IntroFacts,
	viewer: Partner,
): Connector {
	const [link] = links;
	const basis = askBasis(link);
	const spoke = facts.conversations.get(id);
	const partner =
		link?.recipient ?? spoke?.partner ?? owner ?? target.owner ?? viewer;
	const user_id = facts.userIds.get(partner);
	if (!user_id) throw new Error(`Partner ${partner} has no user row`);
	const open = facts.openAsks.get(id);
	const answered = facts.asksAbout
		.get(target.id)
		?.find((ask) => ask.connector.id === id && ask.response);
	const connector: Omit<Connector, "limit"> = {
		connector: { id, name },
		firms,
		facts: [
			...links.map((each) => linkFact(each, name, target.name)),
			...(spoke ? [contactFact(spoke)] : []),
		],
		handoff: {
			assigned_to: { user_id, partner },
			basis,
			party_link_id: link?.id ?? null,
			label:
				partner !== viewer
					? `Ask ${partnerNames[partner]}`
					: basis === "recheck"
						? "Check it still stands"
						: `Ask ${name}`,
			blocked: open
				? `${partnerNames[open.assigned_to]} is already asking ${name} about ${open.target.name}.`
				: null,
			version: handoffVersion({
				connector: id,
				target: target.id,
				link,
				open_ask_id: open?.id,
				// Nobody held reaches a handoff.
				held_party_id: null,
			}),
		},
		open_ask: open ? activeAsk(open, viewer) : null,
		last_answer:
			answered?.response && answered.answered_on
				? {
						ask_id: answered.id,
						response: answered.response,
						on: answered.answered_on,
						partner: answered.assigned_to,
					}
				: null,
	};
	return { ...connector, limit: reasonToHesitate(connector, link, viewer) };
}

const basisOrder: readonly AskBasis[] = [
	"offer",
	"recheck",
	"acquaintance",
	"roster",
];

/** Leave to use a name first, then an ask already made, then the strength of what is on record. */
function rankOf(route: Connector, target: Target, permitted: boolean) {
	if (permitted) return 0;
	if (route.open_ask?.target.id === target.id) return 1;
	return 2 + basisOrder.indexOf(route.handoff.basis);
}

export function introOptions(
	target: Target,
	facts: IntroFacts,
	exclusions: Exclusions,
	viewer: Partner,
): IntroOptions {
	const permissions = (facts.permissions.get(target.id) ?? []).map(
		(permission) => activePermission(permission, viewer),
	);
	const open_asks = (facts.asksAbout.get(target.id) ?? [])
		.filter(({ response }) => !response)
		.map((ask) => activeAsk(ask, viewer));
	const introducers = target.held
		? []
		: (facts.introducers.get(target.id) ?? []).filter(notExcluded(exclusions));

	const permissionOf = (id: string) => {
		const given = permissions.filter(({ connector }) => connector.id === id);
		return given.find(({ can_end }) => can_end) ?? given[0] ?? null;
	};
	const spokeOn = (id: string) => facts.conversations.get(id)?.on ?? "";
	const inOrder = introducers
		.map((introducer) => {
			const connector = connectorOf(introducer, target, facts, viewer);
			const permission = permissionOf(introducer.id);
			return {
				introducer,
				connector,
				permission,
				rank: rankOf(connector, target, permission !== null),
			};
		})
		.sort(
			(a, b) =>
				a.rank - b.rank ||
				spokeOn(b.introducer.id).localeCompare(spokeOn(a.introducer.id)) ||
				(a.connector.last_answer?.on ?? "").localeCompare(
					b.connector.last_answer?.on ?? "",
				),
		);

	const routes = inOrder.flatMap(
		({ introducer, connector, permission }): ConnectorRoute[] => {
			const [link] = introducer.links;
			if (!link) return [];
			return [
				{
					...connector,
					kind: "connector",
					offered_to: link.recipient,
					permission,
					first_sentence: permission?.can_end
						? `${introducer.name} said I could mention them when I reached out.`
						: firstSentences[basisOf(link)](target.name),
				},
			];
		},
	);
	const spoke = target.held ? undefined : facts.conversations.get(target.id);
	const direct: RouteOption[] = spoke
		? [
				{
					kind: "direct",
					partner: spoke.partner,
					facts: [contactFact(spoke)],
					limit: null,
					first_sentence:
						"Is now a good time to pick our conversation back up?",
				},
			]
		: [];
	return {
		firms: firmSummary(introducers.filter(({ links }) => links.length > 0)),
		routes: [...direct, ...routes],
		someone_to_ask: inOrder.flatMap(({ introducer, connector }) =>
			introducer.links.length ? [] : [connector],
		),
		open_asks,
		permissions,
	};
}

/** The reader sees the target beside this, so it says "them". */
function routeSentence(route: RouteOption) {
	if (route.kind === "direct")
		return `${partnerNames[route.partner]} already talks with them.`;
	const { name } = route.connector;
	if (route.permission)
		return `${name} said ${partnerNames[route.permission.granted_to]} can use their name.`;
	return route.handoff.basis === "acquaintance"
		? `${name} knows them.`
		: `${name} offered to introduce ${route.offered_to ? partnerNames[route.offered_to] : "us"}.`;
}

const nobody = (target: Target) =>
	target.kind === "vendor"
		? "Who knows this vendor?"
		: "Who advises this practice?";

export function bestWayIn(target: Target, options: IntroOptions) {
	const [route] = options.routes;
	const [someone] = options.someone_to_ask;
	if (route) {
		const recheck =
			route.kind === "connector" &&
			!route.permission &&
			route.handoff.basis === "recheck";
		return {
			state: "way_in" as const,
			sentence: `${routeSentence(route)}${recheck ? " Check it still stands." : ""}`,
		};
	}
	return someone
		? {
				state: "someone_to_ask" as const,
				sentence: `Ask ${someone.connector.name} whether they know them.`,
			}
		: { state: "none" as const, sentence: nobody(target) };
}

export function leadRoute(options: IntroOptions): LeadRouteSummary | null {
	const [route] = options.routes;
	if (!route) return null;
	const direct = route.kind === "direct";
	return {
		sentence: routeSentence(route),
		limit: route.limit,
		connector: direct ? null : route.connector,
		basis:
			direct || route.handoff.basis === "roster" ? null : route.handoff.basis,
		partner: direct ? route.partner : route.handoff.assigned_to.partner,
		routes: options.routes.length,
	};
}

const reasons: Record<AskBasis, string> = {
	offer: "Ask for the introduction they offered.",
	recheck: "Check the offer still stands before anyone relies on it.",
	acquaintance: "Ask whether an introduction would be welcome.",
	roster: "Ask only whether they know each other.",
};

function reasonFor(target: Target, options: IntroOptions) {
	if (target.held)
		return "Contact is on hold, so nobody should approach them or ask about them.";
	const [route] = options.routes;
	if (route?.kind === "direct") return "Start with that conversation.";
	const asked = route ?? options.someone_to_ask[0];
	if (!asked) return "No one on record can introduce us.";
	if (route?.permission)
		return `The name can be used once, before ${dayText(route.permission.expires_on)}.`;
	return reasons[asked.handoff.basis];
}

function actionsFor(options: IntroOptions): Action[] {
	const [route] = options.routes;
	const asked = route ?? options.someone_to_ask[0];
	return [
		...options.permissions
			.filter(({ can_end }) => can_end)
			.map(
				({ connector }): Action => ({
					command: "name-permission-end",
					label: `Record using ${connector.name}’s name`,
					blocked: null,
				}),
			),
		...options.open_asks
			.filter(({ can_answer }) => can_answer)
			.map(
				({ connector }): Action => ({
					command: "ask-response",
					label: `Record ${connector.name}’s answer`,
					blocked: null,
				}),
			),
		...(asked && "handoff" in asked
			? [
					{
						command: "ask" as const,
						label: asked.handoff.label,
						blocked: asked.handoff.blocked,
					},
				]
			: []),
	];
}

export function introDecision(
	target: Target,
	options: IntroOptions,
): Decision<IntroBody> {
	const { id, name, kind, firms, owner } = target;
	const [leading] = options.routes;
	const limiting = leading ?? options.someone_to_ask[0];
	const { routes, ...rest } = options;
	const body: IntroBody = {
		target: { id, name, firms, owner },
		...rest,
		shown: routes.slice(0, SHOWN),
		rest: routes.slice(SHOWN),
	};
	const subject = { kind: "party", id, context: kind } as const;
	const answer = {
		view: "intro" as const,
		subject,
		headline: target.held
			? "Contact is on hold."
			: bestWayIn(target, options).sentence,
		reason: reasonFor(target, options),
		limit: limiting?.limit ?? null,
		facts: [
			...(limiting?.facts ?? []),
			...options.permissions.map(permissionFact),
		],
		actions: actionsFor(options),
		body,
	};
	return { ...answer, version: sortedHash(answer) };
}

/** Without a viewer, whoever holds the target coordinates. */
export const coordinatorOf = (target: Target) => target.owner ?? PARTNERS[0];
