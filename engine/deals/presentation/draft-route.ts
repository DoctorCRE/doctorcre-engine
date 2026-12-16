import type { Context } from "hono";
import { Refusal, refuse } from "../../answer.ts";
import type { DocSkillBindings } from "../../doc-skill-results.ts";
import { failureKind } from "../../failure.ts";
import { isUuid } from "../../request-shape.ts";
import { SaveRefusal, type WriterEnv } from "../../save.ts";

export type PresentationEnv = WriterEnv & {
	Bindings: Pick<DocSkillBindings, "DEAL_DOCUMENTS">;
};

export async function presentationRoute(
	c: Context<PresentationEnv>,
	deal: string | undefined,
	handle: (scope: {
		database: string;
		user: string;
		deal: string;
	}) => Promise<Response>,
) {
	if (!isUuid(deal)) return refuse(c, new Refusal(404, "not_found"));
	const database = c.env.DATABASE_WRITER?.connectionString;
	if (!database) return refuse(c, new Refusal(503, "database_unavailable"));
	try {
		return await handle({
			database,
			user: c.get("partner").slug,
			deal: deal.toLowerCase(),
		});
	} catch (error) {
		if (error instanceof SaveRefusal) return refuse(c, error.refusal);
		console.warn("Presentation request failed:", failureKind(error));
		return refuse(c, new Refusal(503, "database_unavailable"));
	}
}
