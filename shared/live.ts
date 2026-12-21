export type LiveNotice = {
	readonly topic: string;
	readonly id: string;
	readonly version: number | null;
	readonly seq: number;
	readonly deal_id?: string | null;
};

export type LiveNoticeFrame = LiveNotice & { readonly type: "notice" };

export type LiveFrame =
	| {
			readonly type: "hello" | "reset";
			readonly epoch: string;
			readonly seq: number;
	  }
	| LiveNoticeFrame;

// Weekly call presence is ephemeral: it carries no seq and never enters replay.
const callFields = ["row", "note", "next_step"] as const;
type CallField = (typeof callFields)[number];
type Partner = "joe" | "dell";
type Pointer = {
	readonly sessionId: string;
	readonly dealId: string;
	readonly anchor: CallField;
	readonly x: number;
	readonly y: number;
};
type Focus = {
	readonly dealId: string | null;
	readonly field: CallField | null;
};
type Session = { readonly sessionId: string };

export type CallTabMessage =
	| (Session & { readonly type: "call_join" | "call_renew" | "call_leave" })
	| (Session & { readonly type: "call_clear" })
	| (Session & Focus & { readonly type: "call_focus" })
	| (Pointer & { readonly type: "call_pointer" });

type CallPeer = Focus & { readonly partner: Partner };
export type CallHubMessage =
	| { readonly type: "call_resync" }
	| (Session & {
			readonly type: "call_presence";
			readonly peers: readonly CallPeer[];
	  })
	| (Pointer & { readonly type: "call_pointer"; readonly partner: Partner })
	| (Session & { readonly type: "call_clear"; readonly partner: Partner })
	| (Session & { readonly type: "call_closed" });

export const maxCallFrameBytes = 512;
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields =>
	typeof value === "object" && value !== null && !Array.isArray(value);

function record(data: unknown): Fields | undefined {
	if (typeof data !== "string" || data.length > maxCallFrameBytes) return;
	if (new TextEncoder().encode(data).length > maxCallFrameBytes) return;
	try {
		const value: unknown = JSON.parse(data);
		if (isFields(value)) return value;
	} catch (error) {
		if (!(error instanceof SyntaxError)) throw error;
	}
}

const exactKeys = (value: Fields, keys: readonly string[]) =>
	Object.keys(value).length === keys.length &&
	keys.every((key) => key in value);
const isId = (value: unknown): value is string =>
	typeof value === "string" && uuid.test(value);
const isField = (value: unknown): value is CallField =>
	callFields.some((field) => field === value);
const isPartner = (value: unknown): value is Partner =>
	value === "joe" || value === "dell";
const isUnit = (value: unknown): value is number =>
	typeof value === "number" &&
	Number.isFinite(value) &&
	value >= 0 &&
	value <= 1;

function focus(value: Fields): Focus | undefined {
	const { dealId, field } = value;
	if ((dealId === null || isId(dealId)) && (field === null || isField(field)))
		return { dealId, field };
}

function pointer(value: Fields): Pointer | undefined {
	const { sessionId, dealId, anchor, x, y } = value;
	if (
		isId(sessionId) &&
		isId(dealId) &&
		isField(anchor) &&
		isUnit(x) &&
		isUnit(y)
	)
		return { sessionId, dealId, anchor, x, y };
}

// Binary, oversized, malformed and unknown frames are refused before the replayed parse.
export function parseCallTabMessage(data: unknown): CallTabMessage | undefined {
	const value = record(data);
	if (!value || !isId(value.sessionId)) return;
	const { type, sessionId } = value;
	switch (type) {
		case "call_join":
		case "call_renew":
		case "call_leave":
		case "call_clear":
			return exactKeys(value, ["type", "sessionId"])
				? { type, sessionId }
				: undefined;
		case "call_focus": {
			const at = focus(value);
			return at && exactKeys(value, ["type", "sessionId", "dealId", "field"])
				? { type, sessionId, ...at }
				: undefined;
		}
		case "call_pointer": {
			const at = pointer(value);
			return at &&
				exactKeys(value, ["type", "sessionId", "dealId", "anchor", "x", "y"])
				? { type, ...at }
				: undefined;
		}
	}
}

export function parseCallHubMessage(data: unknown): CallHubMessage | undefined {
	const value = record(data);
	if (!value) return;
	const { type, sessionId, partner } = value;
	if (type === "call_resync")
		return exactKeys(value, ["type"]) ? { type } : undefined;
	if (!isId(sessionId)) return;
	switch (type) {
		case "call_closed":
			return exactKeys(value, ["type", "sessionId"])
				? { type, sessionId }
				: undefined;
		case "call_clear":
			return isPartner(partner) &&
				exactKeys(value, ["type", "sessionId", "partner"])
				? { type, sessionId, partner }
				: undefined;
		case "call_pointer": {
			const at = pointer(value);
			return at &&
				isPartner(partner) &&
				exactKeys(value, [
					"type",
					"sessionId",
					"partner",
					"dealId",
					"anchor",
					"x",
					"y",
				])
				? { type, partner, ...at }
				: undefined;
		}
		case "call_presence": {
			const peers = Array.isArray(value.peers) ? value.peers.map(peer) : [];
			return Array.isArray(value.peers) &&
				peers.every((item): item is CallPeer => item !== undefined) &&
				exactKeys(value, ["type", "sessionId", "peers"])
				? { type, sessionId, peers }
				: undefined;
		}
	}
}

function peer(value: unknown): CallPeer | undefined {
	if (!isFields(value)) return;
	const at = focus(value);
	if (
		at &&
		isPartner(value.partner) &&
		exactKeys(value, ["partner", "dealId", "field"])
	)
		return { partner: value.partner, ...at };
}
