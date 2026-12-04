import { z } from "zod";

const credentials = z.record(z.string(), z.string().trim().min(1));

export function credentialMap(raw: string): Map<string, string> | undefined {
	try {
		const parsed = credentials.safeParse(JSON.parse(raw));
		if (parsed.success) return new Map(Object.entries(parsed.data));
	} catch {
		return undefined;
	}
}
