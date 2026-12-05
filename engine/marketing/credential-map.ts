import { z } from "zod";

const credentials = z.record(z.string(), z.string().trim().min(1));

export function credentialMap(raw: string): Map<string, string> | undefined {
	let input: unknown;
	try {
		input = JSON.parse(raw);
	} catch (error) {
		if (!(error instanceof SyntaxError)) throw error;
		console.warn("Malformed marketing credential map", { kind: "SyntaxError" });
		return undefined;
	}
	const parsed = credentials.safeParse(input);
	if (parsed.success) return new Map(Object.entries(parsed.data));
}
