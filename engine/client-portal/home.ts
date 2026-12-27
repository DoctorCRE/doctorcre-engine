import { sql } from "kysely";
import type { PortalViewer } from "../../shared/portal-viewer.ts";
import { isUuid } from "../uuid.ts";
import type { PortalRouteContext } from "./router.ts";
import { portalNotFound, redirectPortal } from "./session.ts";

export type { PortalViewer } from "../../shared/portal-viewer.ts";

// The business runs on Central time, so "today" is the Central calendar day.
const centralToday = sql<string>`(now() at time zone 'America/Chicago')::date`;

/** Who is looking and which deals they can switch between. A preview session sees only its one deal. */
export async function portalViewer({
	db,
	session,
	env,
	viewerName,
}: PortalRouteContext): Promise<PortalViewer> {
	const deals = await db
		.selectFrom("portal_deals")
		.select(["deal_id", "name", "partner_first_name"])
		.select(
			sql<boolean>`exists (select from portal_websites where deal_id = portal_deals.deal_id)`.as(
				"has_website",
			),
		)
		.orderBy("name")
		.orderBy("deal_id")
		.execute();
	const preview = session.kind === "preview";
	return {
		name: viewerName ?? "",
		preview,
		app_origin: preview ? env.PARTNER_APP_ORIGIN : null,
		deals: deals.flatMap(
			({ deal_id, name, has_website, partner_first_name }) =>
				deal_id
					? [{ id: deal_id, name: name ?? "", has_website, partner_first_name }]
					: [],
		),
	};
}

export const portalBase = ({ session }: Pick<PortalRouteContext, "session">) =>
	session.kind === "preview" ? "/preview" : "";

/** A sign-in destination resolves only to something this contact can still read. */
async function destination(
	{ db }: PortalRouteContext,
	deals: PortalViewer["deals"],
	wanted: string,
) {
	if (deals.some(({ id }) => id === wanted)) return `/deals/${wanted}`;
	const { rows } = await sql<{ path: string }>`
		select '/deals/' || deal_id || '/messages' as path from portal_messages where id = ${wanted}
		union all select '/deals/' || deal_id || '/documents' from portal_documents where release_id = ${wanted}
		union all select '/deals/' || deal_id || '/properties' from portal_properties where release_id = ${wanted}
		union all select '/deals/' || deal_id || '/website' from portal_websites where release_id = ${wanted}
		union all select '/deals/' || deal_id || '/website' from portal_website_destinations where id = ${wanted}
		limit 1`.execute(db);
	return rows[0]?.path;
}

/** SH-6. The deal home, or the deal switcher when the contact has more than one deal. */
export async function portalHome(ctx: PortalRouteContext) {
	const viewer = await portalViewer(ctx);
	const next = ctx.url.searchParams.get("next");
	if (!ctx.deal && isUuid(next)) {
		const path = await destination(ctx, viewer.deals, next);
		if (path) return redirectPortal(`${portalBase(ctx)}${path}`);
	}
	// A contact with one deal lands on it directly.
	const deal = ctx.deal
		? viewer.deals.find(({ id }) => id === ctx.deal)
		: viewer.deals.length === 1
			? viewer.deals[0]
			: undefined;
	if (deal)
		return Response.json({ viewer, deal, ...(await dealHome(ctx, deal.id)) });
	return ctx.deal ? portalNotFound() : Response.json({ viewer });
}

export const portalUnread = (deal: string) =>
	sql<number>`coalesce((select unread from portal_unread where deal_id = ${deal}), 0)::int`;

async function dealHome({ db }: PortalRouteContext, deal: string) {
	const nextStep = await db
		.selectFrom("portal_next_steps")
		.select(["what", "due_on", "owner"])
		.where("deal_id", "=", deal)
		.orderBy(sql`due_on nulls last`)
		.orderBy("released_at")
		.orderBy("release_id")
		.executeTakeFirst();
	const summary = await db
		.selectFrom("portal_deal_summaries")
		.select("phase_label")
		.where("deal_id", "=", deal)
		.executeTakeFirst();
	const dates = await db
		.selectFrom("portal_critical_dates")
		.select(["label", "due_on"])
		.where("deal_id", "=", deal)
		.where("due_on", ">=", centralToday)
		.orderBy("due_on")
		.orderBy("release_id")
		.execute();
	// Release and publish times only, so a partner's private edit never moves "Updated".
	const {
		rows: [stats],
	} = await sql<{
		updated_at: string | null;
		unread: number;
		documents: number;
		requested: number;
		properties: number;
		tours: number;
		next_tour: string | null;
	}>`
		select (
			select max(at) from (
				select released_at as at from portal_deal_summaries where deal_id = ${deal}
				union all select released_at from portal_next_steps where deal_id = ${deal}
				union all select released_at from portal_critical_dates where deal_id = ${deal}
				union all select released_at from portal_client_copies where deal_id = ${deal}
				union all select published_at from portal_websites where deal_id = ${deal}
			) released
		) as updated_at,
		${portalUnread(deal)} as unread,
		(select count(*)::int from portal_documents where deal_id = ${deal}) as documents,
		(select count(*)::int from portal_requests where deal_id = ${deal} and state = 'requested') as requested,
		(select count(*)::int from portal_properties where deal_id = ${deal}) as properties,
		count(*)::int as tours, min(day) filter (where day >= ${centralToday}::text) as next_tour
		from (
			select distinct on (tour_plan_id) itinerary ->> 'date' as day
			from portal_tours where deal_id = ${deal}
			order by tour_plan_id, plan_revision desc
		) latest_tours`.execute(db);
	if (!stats) throw new Error("Deal overview unavailable");
	const { updated_at, unread, ...overview } = stats;
	return {
		next_step: nextStep ?? null,
		phase_label: summary?.phase_label ?? null,
		dates,
		updated_at,
		unread,
		overview,
	};
}
