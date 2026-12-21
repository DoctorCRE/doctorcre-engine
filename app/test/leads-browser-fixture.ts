import { fileURLToPath } from "node:url";
import type { Page } from "playwright";
import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";
import { FixtureHtmlRewriter } from "./fixtures/worker-html.ts";
import { detail, emptyQuietFollowUps, workspace } from "./leads-workspace-fixture.ts";
import { moduleExports, required } from "./test-values.ts";

type LeadBoard = { leads: { id: string }[] };
type MaybePromise<T> = T | Promise<T>;

const { handleDoctorcreRequest } = moduleExports<{
  handleDoctorcreRequest(request: Request, env: Record<string, unknown>): Promise<Response>;
}>(await import("../src/worker.ts"), { handleDoctorcreRequest: "function" });

Object.defineProperty(globalThis, "HTMLRewriter", { configurable: true, value: FixtureHtmlRewriter });

let assetSnapshot: ReturnType<typeof appAssetSnapshot> | undefined;

// Owner is a segmented control on the band; market, specialty, stage and contact evidence wait in the Filter panel.
export async function chooseFilter(
  page: Page,
  filter: "owner" | "market" | "specialty" | "stage" | "reachability",
  value: string,
): Promise<void> {
  if (filter === "owner") return page.locator(`#ownerScope [data-owner="${value}"]`).click();
  const select = page.locator(`#${filter}Filter`);
  const panel = page.locator("#leadFilterPanel");
  if (!(await panel.evaluate((node) => node.matches(":popover-open")))) await page.locator("#leadFilter").click();
  await select.selectOption(value);
  await panel.evaluate((node: HTMLElement) => node.hidePopover());
}

export async function routeLeads(
  page: Page,
  {
    getBoard = workspace,
    getGroupedBoard,
    getQuiet = emptyQuietFollowUps,
    getReasons = () => ({
      ok: true,
      contract: "practice-origination.v1",
      cards: [],
      coverage: [],
      next_cursor: null,
      outreach_started: false,
    }),
    getDetail = (row) => detail(row),
    actor = "example-partner",
    engineSignIn = false,
    readOnly = false,
    saveLead,
    onVisitRequest,
    onRead = () => {},
    onWrite = () => {},
  }: {
    getBoard?: () => MaybePromise<LeadBoard>;
    getGroupedBoard?: (group: string) => MaybePromise<LeadBoard>;
    getQuiet?: () => unknown;
    getReasons?: (args: Record<string, string>) => unknown;
    getDetail?: (row: { id: string } | undefined, args: Record<string, unknown>) => unknown;
    actor?: string;
    engineSignIn?: boolean;
    readOnly?: boolean;
    saveLead?: (leadId: string, args: Record<string, unknown>) => MaybePromise<Response>;
    onVisitRequest?: (request: Request) => MaybePromise<Response>;
    onRead?: () => void;
    onWrite?(params: unknown): void;
  } = {},
): Promise<void> {
  async function readBoard(args: Record<string, unknown>) {
    onRead();
    const board = await (typeof args.group === "string" && args.group && getGroupedBoard
      ? getGroupedBoard(args.group)
      : getBoard());
    if (!args.lead_id) return board;
    if (typeof args.correspondence_cursor === "string" && args.correspondence_cursor)
      args.correspondence_cursor = JSON.parse(args.correspondence_cursor);
    return {
      ...board,
      detail: await getDetail(
        board.leads.find((row) => row.id === args.lead_id),
        args,
      ),
    };
  }

  assetSnapshot ||= appAssetSnapshot(undefined, fileURLToPath(new URL("../", import.meta.url)));
  const snapshot = await assetSnapshot;
  await page.route("**/*", async (route) => {
    const incoming = route.request();
    const url = new URL(incoming.url());
    if (url.origin !== "http://localhost") return route.abort();

    const env = {
      APP_ENV: "fixture",
      ...(engineSignIn && { PARTNER_SIGN_IN: "engine" }),
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
      PARTNER_APP: {
        async fetch(request: Request) {
          const { pathname, searchParams } = new URL(request.url);
          if (pathname === "/auth/session")
            return Response.json({
              actor: { slug: actor },
              csrf_token: "synthetic-test-token",
              ...(readOnly && { read_only: true }),
            });
          if (pathname.startsWith("/api/engine/records/") && pathname.endsWith("/visits") && onVisitRequest) {
            return onVisitRequest(request);
          }
          if (pathname === "/api/engine/leads") return Response.json(await readBoard(Object.fromEntries(searchParams)));
          if (pathname === "/api/engine/quiet-follow-ups") return Response.json(await getQuiet());
          if (pathname === "/api/engine/reasons-to-reach-out")
            return Response.json(await getReasons(Object.fromEntries(searchParams)));
          const change = /^\/api\/engine\/leads\/([^/]+)\/changes$/.exec(pathname);
          if (change && request.method === "POST") {
            const body: Record<string, unknown> = await request.json();
            if (incoming.method() === "POST" && url.pathname === "/mcp") onWrite(incoming.postDataJSON().params);
            return saveLead ? saveLead(required(change[1]), body) : Response.json({ ok: true });
          }
          if (pathname === "/api/engine/deals") return Response.json({ actor, deals: [] });
          if (pathname === "/api/engine/marketing/inquiries") return Response.json({ inquiries: [] });
          return new Response(null, { status: 404 });
        },
      },
      ASSETS: {
        async fetch(request: Request) {
          const asset = snapshot.get(new URL(request.url).pathname);
          return asset
            ? new Response(new Uint8Array(asset.body), {
                status: 200,
                headers: { "content-type": asset.contentType || "application/octet-stream" },
              })
            : new Response(null, { status: 404 });
        },
      },
    };
    const body = incoming.postData();
    const response = await handleDoctorcreRequest(
      new Request(incoming.url(), {
        method: incoming.method(),
        headers: incoming.headers(),
        ...(body === null ? {} : { body }),
      }),
      env,
    );
    return route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
}
