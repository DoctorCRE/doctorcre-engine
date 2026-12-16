export const voiceAudiences = [
	"client",
	"vendor",
	"lead",
	"internal",
	"other",
] as const;
export const voicePurposes = [
	"first",
	"reply",
	"follow_up",
	"correction",
] as const;
export const voiceSampleLimit = 1200;
export const voiceQueryLimit = 120;

export function isVoiceText(value: string, limit: number) {
	return (
		/\S/u.test(value) &&
		!value.includes("\0") &&
		!/[\uD800-\uDFFF]/u.test(value) &&
		[...value].length <= limit
	);
}

type Id = string;
type Audience = (typeof voiceAudiences)[number];
type Purpose = (typeof voicePurposes)[number];
type Example = { audience: Audience; purpose: Purpose; sample: string };
export type House =
	| (Example & { kind: "example" })
	| { kind: "profile"; sample: string };
export type Voice = {
	curator: boolean;
	personal: (Example & { id: Id; activity_id: Id })[];
	house: (House & { id: Id })[];
};
export type VoiceEdit =
	| (Example & { action: "select"; activity_id: Id; sent_by_me: true })
	| { action: "approve"; reviewed: House }
	| { action: "withdraw"; scope: "personal" | "house"; id: Id };
export type VoiceChange = VoiceEdit & { idempotency_key: Id };
