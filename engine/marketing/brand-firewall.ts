import { type Kysely, sql } from "kysely";
import type { DB } from "../next-database.d.ts";

type BrandTerms = {
	company_terms: readonly string[];
	x_handles: readonly string[];
};

export function brandFirewall({
	platform,
	text,
	brand,
}: {
	platform: string;
	text: string;
	brand: BrandTerms;
}): string[] {
	const normalized = text.normalize("NFC");
	const findings = new Set<string>();
	if (platform === "x") {
		for (const term of brand.company_terms) {
			const escaped = RegExp.escape(term.normalize("NFC"));
			if (
				new RegExp(
					`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`,
					"iu",
				).test(normalized)
			)
				findings.add(`company_term:${term}`);
		}
	} else {
		for (const stored of brand.x_handles) {
			const handle = stored.replace(/^@/, "");
			const escaped = RegExp.escape(handle);
			if (
				new RegExp(
					`(?<![A-Za-z0-9_])(?:@|(?:x|twitter)\\.com/)${escaped}(?![A-Za-z0-9_])`,
					"i",
				).test(normalized)
			)
				findings.add(`x_handle:${handle}`);
		}
	}
	return [...findings];
}

export async function readBrandTerms(
	db: Pick<Kysely<DB>, "selectFrom" | "selectNoFrom">,
): Promise<BrandTerms> {
	const terms = db.selectFrom("brand_term").select("term").orderBy("term");
	return db
		.selectNoFrom([
			sql<string[]>`array(${terms}) ||
			array(select handle from social_account join party on party.id = social_account.owner_party_id
				where party.kind = 'company' order by handle)`.as("company_terms"),
			sql<
				string[]
			>`array(select handle from social_account where platform = 'x' order by handle)`.as(
				"x_handles",
			),
		])
		.executeTakeFirstOrThrow();
}
