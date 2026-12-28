import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import test, { after, type TestContext } from "node:test";
import { expect } from "@playwright/test";
import { build } from "esbuild";
import type { Locator, Page, Route } from "playwright";
import { z } from "zod";
import type { LeadProfileV2 } from "../../shared/lead-management-wire.ts";
import type { Decision, RelationshipRefusal } from "../../shared/relationships-core-wire.ts";
import type {
  ActiveAsk,
  ActivePermission,
  AskCommand,
  AskResponseCommand,
  Connector,
  IntroBody,
  NamePermissionEndCommand,
} from "../../shared/relationships-intro-wire.ts";
import type { LeadRouteSummary, RecordBody } from "../../shared/relationships-record-wire.ts";
import type { Claim, ReviewDecisionCommand, ReviewPage } from "../../shared/relationships-review-wire.ts";
import { animationsSettled, chromium } from "./browser-harness.ts";
import { ownedServer } from "./fixture-probe.ts";

const shots = "out/test-artifacts/relationships-handoff";
await mkdir(shots, { recursive: true });
const { url: origin, stop } = await ownedServer();
after(stop);

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const version = (n: number) => String(n).padStart(64, "0");
const named = (n: number, name: string) => ({ id: id(n), name });
const target = named(1, "Example Pediatrics");
const avery = named(2, "Avery Example");
const lending = named(3, "Example Lending");
const lease = named(4, "Example Pediatrics lease");
const link = id(5);
const dell = { user_id: id(6), partner: "dell" } as const;

const base = { idempotency_key: z.uuid(), version: z.string().regex(/^[0-9a-f]{64}$/) };
const askBody = z.strictObject({
  ...base,
  connector_party_id: z.guid(),
  target_party_id: z.guid(),
  assigned_to_user_id: z.guid(),
  basis: z.enum(["offer", "recheck", "acquaintance", "roster"]),
  party_link_id: z.guid().optional(),
}) satisfies z.ZodType<AskCommand>;
const responseBody = z.discriminatedUnion("response", [
  z.strictObject({
    ...base,
    response: z.literal("use_my_name"),
    channel: z.enum(["call", "text", "email", "in_person"]),
    expires_on: z.iso.date().optional(),
  }),
  z.strictObject({ ...base, response: z.enum(["will_introduce", "not_now", "doesnt_know"]) }),
]) satisfies z.ZodType<AskResponseCommand>;
const endBody = z.strictObject({
  ...base,
  as: z.enum(["used", "revoked"]),
}) satisfies z.ZodType<NamePermissionEndCommand>;
const decisionBody = z.strictObject({
  ...base,
  decision: z.enum(["confirm", "dismiss"]),
}) satisfies z.ZodType<ReviewDecisionCommand>;

const offered: Connector = {
  connector: avery,
  firms: [lending],
  facts: [
    {
      id: `offer:${link}`,
      text: "Avery offered an introduction to Dell",
      on: "2026-12-01",
      precision: "day",
      trust: "offered",
      partner: "dell",
    },
  ],
  limit: "Avery and one other person share a firm.",
  handoff: {
    assigned_to: dell,
    basis: "offer",
    party_link_id: link,
    label: "Ask Dell",
    blocked: null,
    version: version(1),
  },
  open_ask: null,
  last_answer: null,
};
const openAsk: ActiveAsk = {
  id: id(20),
  connector: avery,
  target,
  basis: "offer",
  requested_by: "joe",
  assigned_to: "dell",
  asked_on: "2026-12-20",
  next_step_id: id(21),
  can_answer: true,
  version: version(2),
};
const granted: ActivePermission = {
  id: id(30),
  connector: avery,
  target,
  granted_to: "dell",
  channel: "email",
  granted_on: "2026-12-24",
  expires_on: "2027-02-22",
  can_end: true,
  version: version(3),
};
const claimOf = (n: number, more: Partial<Claim> = {}): Claim => ({
  id: id(40 + n),
  activity_id: id(50 + n),
  vendor: avery,
  introduced_party: named(60 + n, `Example Practice ${n}`),
  made_by: "vendor",
  deal: lease,
  quote: `Meet Example Practice ${n}, who is planning a second office.`,
  on: "2026-12-10",
  mailbox_partner: "joe",
  facts: [
    {
      id: `contact:${id(70 + n)}`,
      text: `Example Practice ${n} replied the next day`,
      on: "2026-12-11",
      precision: "day",
      trust: "observed",
      partner: "joe",
    },
  ],
  version: version(4),
  ...more,
});

/** Keeps one connector, one ask, one permission and the claims waiting. */
type Example = {
  connector: Connector;
  ask: ActiveAsk | null;
  permission: ActivePermission | null;
  claims: Claim[];
};
function example(): Example {
  return {
    connector: offered,
    ask: openAsk,
    permission: granted,
    claims: [
      claimOf(1),
      claimOf(2, { mailbox_partner: "dell", made_by: "team", deal: null, on: null }),
      claimOf(3, { made_by: "client" }),
    ],
  };
}

function introOf({ connector, ask, permission }: Example): Decision<IntroBody> {
  return {
    view: "intro",
    subject: { kind: "party", id: target.id, context: "lead" },
    headline: "Ask Avery Example.",
    reason: "They offered.",
    limit: null,
    facts: [],
    actions: [],
    version: version(9),
    body: {
      target: { ...target, firms: [], owner: "joe" },
      firms: { people: 1, known_firms: 1, uncertain: 0 },
      shown: [],
      rest: [],
      someone_to_ask: [connector],
      open_asks: ask ? [ask] : [],
      permissions: permission ? [permission] : [],
    },
  };
}

function reviewOf({ claims }: Example, cursor: string | null): ReviewPage {
  const item = claims.find((claim) => !cursor || claim.id > cursor) ?? null;
  return {
    mode: "claims",
    item,
    remaining: claims.length,
    next_cursor: item && item !== claims.at(-1) ? item.id : null,
  };
}

/** Saves one command, or says why it cannot. */
function save(engine: Example, path: string, body: unknown): object {
  const [command, about] = path.split("/");
  if (command === "ask" && !about) {
    askBody.parse(body);
    return { version: version(5), ask_id: id(20), next_step_id: id(21) };
  }
  if (command === "ask") {
    const { response } = responseBody.parse(body);
    engine.ask = null;
    return { version: version(5), ...(response === "use_my_name" && { permission_id: id(30) }) };
  }
  if (command === "name-permission") {
    endBody.parse(body);
    engine.permission = null;
  } else {
    decisionBody.parse(body);
    engine.claims = engine.claims.filter((claim) => claim.id !== about);
  }
  return { version: version(5) };
}

// Opens each sheet the way a page does: latest facts from the Engine, focus on the opener.
const { outputFiles } = await build({
  stdin: {
    contents: `
      import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from "@tanstack/react-query";
      import { useState } from "react";
      import { createRoot } from "react-dom/client";
      import { createRelationshipsClient } from "./src/ui/relationships/client.ts";
      import Handoff from "./src/ui/relationships/handoff.tsx";
      import Review from "./src/ui/relationships/review.tsx";
      const { target, readOnly } = JSON.parse(window.handoffSetup);
      const api = createRelationshipsClient((path, init) => fetch(path, init));
      function Host() {
        const cache = useQueryClient();
        const [sheet, setSheet] = useState(null);
        const { data, isError } = useQuery({
          queryKey: ["relationships", "intro"],
          queryFn: ({ signal }) =>
            api.introDecision({ kind: "party", id: target.id, context: "lead" }, { people: [], firms: [] }, signal),
        });
        if (!data) return null;
        const { someone_to_ask: [connector], open_asks: [ask], permissions: [permission] } = data.body;
        const abouts = { ask: { target, connector }, answer: { ask }, permission: { permission } };
        const shared = {
          api,
          off: readOnly ? "Changes are not saved in read-only view." : isError ? "Refresh this before you change it." : null,
          refresh: () => cache.refetchQueries({ queryKey: ["relationships"], type: "active" }),
          onClose: () => setSheet(null),
        };
        const kept = sheet && Object.values(abouts[sheet.kind] ?? {}).every(Boolean) ? abouts[sheet.kind] : sheet?.about;
        return (
          <>
            {["ask", "answer", "permission", "review"].map((kind) => (
              <button key={kind} type="button" className="v2-btn" onClick={() => setSheet({ kind, about: abouts[kind] })}>
                Open {kind}
              </button>
            ))}
            {sheet?.kind === "review" && <Review {...shared} />}
            {sheet && sheet.kind !== "review" && <Handoff {...shared} about={{ kind: sheet.kind, ...kept }} />}
          </>
        );
      }
      const host = document.createElement("div");
      document.getElementById("main").prepend(host);
      createRoot(host).render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <Host />
        </QueryClientProvider>,
      );
    `,
    loader: "tsx",
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  format: "esm",
  platform: "browser",
  target: "es2022",
  jsx: "automatic",
  external: ["*.generated.js"],
  define: { "process.env.NODE_ENV": '"production"' },
});
const [hostScript] = outputFiles;
assert.ok(hostScript);
const hostSource = hostScript.text;

type Setup = {
  width?: number;
  theme?: "light" | "dark";
  readOnly?: boolean;
  engine?: Example;
  /** Refuses or fails the next saves, in order. */
  refusals?: (RelationshipRefusal | "down")[];
  /** Expected failures, which Chromium logs. */
  failures?: boolean;
};

async function browserPage(
  t: TestContext,
  { width = 1440, theme = "light", readOnly = false, failures = false }: Setup,
) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce" });
  await page.clock.setFixedTime("2026-12-24T18:00:00Z");
  await page.addInitScript(
    (chosen) => localStorage.setItem("doctorcre.visual-preferences", JSON.stringify({ theme: chosen })),
    theme,
  );
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" && !(failures && /Failed to load resource/.test(message.text())))
      problems.push(message.text());
  });
  await page.route("https://**", (route) => {
    problems.push(`external request ${route.request().url()}`);
    return route.abort();
  });
  await page.route("**/auth/session", (route) =>
    route.fulfill({ json: { actor: { slug: "joe" }, csrf_token: "synthetic", read_only: readOnly } }),
  );
  t.after(() => assert.deepEqual(problems, [], "the page is quiet"));
  return page;
}

async function open(t: TestContext, setup: Setup = {}) {
  const { readOnly = false, engine = example(), refusals = [] } = setup;
  const page = await browserPage(t, setup);
  const posts: { path: string; body: Record<string, unknown> }[] = [];
  const reads: { down: boolean | "review" } = { down: false };
  await page.route("**/api/engine/relationships/**", async (route: Route) => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    const path = pathname.split("/relationships/")[1] ?? "";
    if (request.method() === "POST") {
      const body = request.postDataJSON();
      posts.push({ path, body });
      const refused = refusals.shift();
      if (refused === "down") return route.fulfill({ status: 503, json: { error: "unavailable" } });
      if (refused) return route.fulfill({ status: 409, json: refused });
      return route.fulfill({ json: save(engine, path, body) });
    }
    if (path === "book")
      return route.fulfill({ json: { view: "team", mode: "seats", groups: [], total: 0, next_cursor: null } });
    if (reads.down === true || reads.down === path)
      return route.fulfill({ status: 503, json: { error: "unavailable" } });
    return route.fulfill({
      json: path === "review" ? reviewOf(engine, searchParams.get("cursor")) : introOf(engine),
    });
  });
  await page.route("**/js/handoff-host.js", (route) =>
    route.fulfill({ contentType: "text/javascript", body: hostSource }),
  );
  await page.goto(`${origin}/relationships?mode=live&view=team`);
  await expect(page.locator("#rmapRail")).toBeVisible();
  await page.evaluate((value) => Object.assign(window, { handoffSetup: value }), JSON.stringify({ target, readOnly }));
  await page.addScriptTag({ url: "/js/handoff-host.js", type: "module" });
  const opener = (kind: string) => page.getByRole("button", { name: `Open ${kind}` });
  await expect(opener("ask")).toBeVisible();
  return { page, engine, posts, reads, opener, sheet: page.getByRole("dialog") };
}

/** Every control has room for a thumb on a phone, and nothing runs past its box. */
async function fits(page: Page, phone: boolean) {
  await animationsSettled(page);
  const wide = await page.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll(".rmap-sheet, .rmap-sheet *")]
      .filter((node) => node.scrollWidth > node.clientWidth && node.clientWidth > 0)
      .filter((node) => getComputedStyle(node).display !== "inline")
      .map((node) => `${node.tagName}.${node.className} ${node.scrollWidth}>${node.clientWidth}`),
  );
  assert.deepEqual(wide, []);
  if (!phone) return;
  const box = await page.getByRole("dialog").boundingBox();
  assert.ok(box && box.x === 0 && box.width === 390 && Math.round(box.y + box.height) === 900, "a bottom sheet");
  for (const action of await page.locator(".rmap-actions .v2-btn, .rmap-sheet [type=submit]").all())
    assert.ok(((await action.boundingBox())?.width ?? 0) > 300, "actions span the sheet");
  await touchable(page.getByRole("dialog").locator("button, select, label.rmap-choice, input[type=date]"));
}
async function touchable(controls: Locator) {
  for (const control of await controls.all()) {
    const box = await control.boundingBox();
    assert.ok(box && box.width >= 44 && box.height >= 44, `${await control.textContent()}: ${JSON.stringify(box)}`);
  }
}

for (const width of [1440, 728, 390])
  for (const theme of ["light", "dark"] as const)
    test(`one ask goes from handoff to the use of a name at ${width}px in ${theme}`, async (t) => {
      const { page, posts, opener, sheet } = await open(t, { width, theme });
      const phone = width === 390;
      const look = async (name: string) => {
        await fits(page, phone);
        await page.screenshot({ path: `${shots}/${name}-${width}-${theme}.png` });
      };
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      for (const [kind, title] of [
        ["ask", "Ask Dell"],
        ["answer", "What did Avery Example say?"],
        ["permission", "Avery Example said to use their name"],
        ["review", "To confirm"],
      ] as const) {
        await opener(kind).focus();
        await page.keyboard.press("Enter");
        await expect(sheet.getByRole("heading", { name: title })).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(sheet).toHaveCount(0);
        await expect(opener(kind)).toBeFocused();
      }
      assert.equal(posts.length, 0, "opening and closing save nothing");

      await opener("ask").click();
      for (const shown of [
        "Avery Example · Example Lending",
        "Example Pediatrics",
        "Make the introduction they offered",
        "Avery offered an introduction to Dell · Dec 1, 2026",
        "Avery and one other person share a firm.",
        "This adds one step to Dell’s Home. DoctorCRE sends nothing.",
      ])
        await expect(sheet.getByText(shown, { exact: true })).toBeVisible();
      await look("ask");
      await sheet.getByRole("button", { name: "Ask Dell" }).click();
      await expect(sheet).toHaveCount(0);
      await expect(opener("ask")).toBeFocused();

      await opener("answer").click();
      await expect(sheet).toContainText("Dec 20, 2026 by Joe");
      const record = sheet.getByRole("button", { name: "Record answer" });
      await expect(record).toBeDisabled();
      await expect(sheet.getByRole("radio")).toHaveCount(4);
      await sheet.getByRole("radio", { name: /Use my name/ }).focus();
      await page.keyboard.press("Space");
      await expect(record).toBeDisabled();
      await expect(sheet).toContainText("60 days at most. The last day to use this one is Feb 21, 2027.");
      await sheet.getByLabel("How can we use it?").selectOption({ label: "In person" });
      await sheet.getByLabel("Ends on (optional)").fill("2027-01-10");
      await expect(sheet).toContainText("The last day to use this one is Jan 9, 2027.");
      await look("answer");
      await record.click();
      await expect(sheet).toHaveCount(0);

      await opener("permission").click();
      await expect(sheet).toContainText("Feb 22, 2027, usable through Feb 21, 2027");
      await expect(sheet).toContainText("Given toDell");
      await look("permission");
      await sheet.getByRole("button", { name: "Record use" }).click();
      await expect(sheet).toHaveCount(0);

      assert.deepEqual(
        posts.map(({ path, body: { idempotency_key, ...body } }) => ({ path, body })),
        [
          {
            path: "ask",
            body: {
              connector_party_id: avery.id,
              target_party_id: target.id,
              assigned_to_user_id: dell.user_id,
              basis: "offer",
              party_link_id: link,
              version: version(1),
            },
          },
          {
            path: `ask/${openAsk.id}/response`,
            body: {
              response: "use_my_name",
              channel: "in_person",
              expires_on: "2027-01-10",
              version: version(2),
            },
          },
          { path: `name-permission/${granted.id}/end`, body: { as: "used", version: version(3) } },
        ],
      );
    });

for (const width of [1440, 728, 390])
  for (const theme of ["light", "dark"] as const)
    test(`claims from both mailboxes are confirmed, dismissed or skipped at ${width}px in ${theme}`, async (t) => {
      const { page, posts, opener, sheet } = await open(t, { width, theme });
      const phone = width === 390;
      const claim = sheet.getByRole("heading", { level: 3 });
      await opener("review").click();
      await expect(claim).toHaveText("Avery Example introduced us to Example Practice 1");
      await expect(claim).toBeFocused();
      for (const shown of [
        "3 introductions to confirm",
        "“Meet Example Practice 1, who is planning a second office.”",
        "Dec 10, 2026",
        "Found in Joe’s mail",
        lease.name,
        "Example Practice 1 replied the next day",
      ])
        await expect(sheet.getByText(shown, { exact: true })).toBeVisible();
      await fits(page, phone);
      await page.screenshot({ path: `${shots}/review-${width}-${theme}.png` });

      await sheet.getByRole("button", { name: "Skip" }).focus();
      await page.keyboard.press("Enter");
      await expect(claim).toHaveText("We introduced Example Practice 2 to Avery Example");
      await expect(claim).toBeFocused();
      await expect(sheet).toContainText("Found in Dell’s mail");
      await expect(sheet).toContainText("Date unknown");
      await expect(sheet).not.toContainText(/private/i);
      assert.equal(posts.length, 0, "skipping decides nothing");

      await sheet.getByRole("button", { name: "Confirm" }).click();
      await expect(claim).toHaveText("A client introduced Example Practice 3 to Avery Example");
      await expect(sheet).toContainText("2 introductions to confirm");
      await sheet.getByRole("button", { name: "Skip" }).click();
      await expect(sheet.getByRole("heading", { name: "You’ve seen them all" })).toBeVisible();
      await sheet.getByRole("button", { name: "Start again" }).click();
      await expect(claim).toHaveText("Avery Example introduced us to Example Practice 1");
      await sheet.getByRole("button", { name: "Dismiss" }).click();
      await expect(claim).toHaveText("A client introduced Example Practice 3 to Avery Example");
      await expect(sheet).toContainText("1 introduction to confirm");
      await sheet.getByRole("button", { name: "Dismiss" }).click();
      await expect(sheet.getByRole("heading", { name: "Nothing waiting to confirm" })).toBeVisible();
      await fits(page, phone);
      await page.screenshot({ path: `${shots}/review-empty-${width}-${theme}.png` });
      await page.keyboard.press("Escape");
      await expect(opener("review")).toBeFocused();
      assert.deepEqual(
        posts.map(({ path, body }) => [path, body.decision]),
        [
          [`review/${id(42)}`, "confirm"],
          [`review/${id(41)}`, "dismiss"],
          [`review/${id(43)}`, "dismiss"],
        ],
      );
    });

test("a handoff asks only what its basis allows", async (t) => {
  const { handoff } = offered;
  const engine = example();
  engine.connector = { ...offered, handoff: { ...handoff, basis: "roster", party_link_id: null } };
  const { page, posts, opener, sheet } = await open(t, { engine });
  await opener("ask").click();
  await expect(sheet).toContainText("Do you know them?");
  await expect(sheet).not.toContainText(/offered|share a firm/);
  await sheet.getByRole("button", { name: "Ask Dell" }).click();
  await expect(sheet).toHaveCount(0);
  assert.equal(posts[0]?.body.basis, "roster");
  assert.ok(posts[0] && !("party_link_id" in posts[0].body));

  engine.connector = {
    ...offered,
    handoff: { ...handoff, basis: "recheck", blocked: "Dell already has a step with Avery Example." },
  };
  await opener("review").click();
  await sheet.getByRole("button", { name: "Confirm" }).click();
  await expect(sheet).toContainText("2 introductions to confirm");
  await page.keyboard.press("Escape");
  await opener("ask").click();
  await expect(sheet).toContainText("Check it still stands");
  await expect(sheet).toContainText("Dell already has a step with Avery Example.");
  await expect(sheet.getByRole("button", { name: "Ask Dell" })).toBeDisabled();
});

test("a refused ask says why, shows what changed and stays open", async (t) => {
  const engine = example();
  const refusals: Setup["refusals"] = [
    "down",
    { error: "version_conflict", current_version: version(6) },
    { error: "open_step_exists", next_step_id: id(21) },
    { error: "ask_already_open", ask_id: id(20) },
  ];
  const { posts, opener, sheet } = await open(t, { engine, refusals, failures: true });
  await opener("ask").click();
  const submit = sheet.getByRole("button", { name: /^Ask (Joe|Dell)$/ });
  const problem = sheet.getByRole("alert");
  await submit.click();
  await expect(problem).toContainText("unavailable right now");

  const joe = { user_id: id(7), partner: "joe" } as const;
  engine.connector = {
    ...offered,
    handoff: { ...offered.handoff, assigned_to: joe, label: "Ask Joe", version: version(6) },
  };
  await submit.click();
  await expect(problem).toContainText("This changed since you opened it.");
  await expect(problem).toContainText("Now Who asks: Joe");
  await submit.click();
  await expect(problem).toContainText("already an open next step with this person");
  engine.connector = { ...engine.connector, open_ask: { ...openAsk, target: named(8, "Example Vet") } };
  await submit.click();
  await expect(problem).toContainText("already has an open ask");
  await expect(problem).toContainText("Now Open ask: About Example Vet, with Dell since Dec 20, 2026");
  await expect(submit).toBeDisabled();

  const [first, retried, moved] = posts.map(({ body }) => body);
  assert.deepEqual(retried, first, "sending the same ask again keeps its key");
  assert.equal(moved?.version, version(6));
  assert.equal(moved?.assigned_to_user_id, joe.user_id);
  assert.notEqual(moved?.idempotency_key, first?.idempotency_key);
});

test("an answer keeps its choices through a conflict and a failed refresh", async (t) => {
  const engine = example();
  const { posts, reads, opener, sheet } = await open(t, {
    engine,
    refusals: [{ error: "version_conflict", current_version: version(7) }],
    failures: true,
  });
  await opener("answer").click();
  const record = sheet.getByRole("button", { name: "Record answer" });
  const ends = sheet.getByLabel("Ends on (optional)");
  await sheet.getByRole("radio", { name: /Use my name/ }).check();
  await sheet.getByLabel("How can we use it?").selectOption("text");
  await ends.fill("2027-02-23");
  await record.click();
  assert.equal(await ends.evaluate((input: HTMLInputElement) => input.validity.rangeOverflow), true);
  assert.equal(posts.length, 0, "a name lasts 60 days at most");
  await ends.fill("2027-01-15");

  engine.ask = { ...openAsk, basis: "recheck", version: version(7) };
  reads.down = true;
  await record.click();
  await expect(sheet).toContainText("Refresh this before you change it.");
  await expect(record).toBeDisabled();
  reads.down = false;
  await sheet.getByRole("button", { name: "Retry" }).click();
  await expect(sheet.getByRole("alert")).toContainText("Now Question: Check it still stands");
  await expect(sheet.getByRole("radio", { name: /Use my name/ })).toBeChecked();
  await expect(sheet.getByLabel("How can we use it?")).toHaveValue("text");
  await expect(ends).toHaveValue("2027-01-15");
  await record.click();
  await expect(sheet).toHaveCount(0);
  assert.equal(posts[1]?.body.version, version(7));
});

for (const [label, response] of [
  ["Will introduce us", "will_introduce"],
  ["Not now", "not_now"],
  ["Doesn’t know them", "doesnt_know"],
] as const)
  test(`${label} saves only the answer`, async (t) => {
    const { posts, opener, sheet } = await open(t);
    await opener("answer").click();
    await sheet.getByRole("radio", { name: /Use my name/ }).check();
    await sheet.getByLabel("How can we use it?").selectOption("text");
    await sheet.getByRole("radio", { name: label }).check();
    await sheet.getByRole("button", { name: "Record answer" }).click();
    await expect(sheet).toHaveCount(0);
    const { idempotency_key, ...body } = posts[0]?.body ?? {};
    assert.deepEqual(body, { response, version: version(2) });
  });

test("a permission follows a conflict, and one that ended offers nothing more", async (t) => {
  const engine = example();
  const { posts, opener, sheet } = await open(t, {
    engine,
    refusals: [{ error: "version_conflict", current_version: version(8) }, { error: "permission_ended" }],
    failures: true,
  });
  await opener("permission").click();
  engine.permission = { ...granted, expires_on: "2027-01-10", version: version(8) };
  await sheet.getByRole("button", { name: "Revoke" }).click();
  await expect(sheet.getByRole("alert")).toContainText("Now Expires: Jan 10, 2027, usable through Jan 9, 2027");
  engine.permission = null;
  await sheet.getByRole("button", { name: "Revoke" }).click();
  await expect(sheet.getByRole("alert")).toContainText("was used, withdrawn or has run out");
  await expect(sheet.getByRole("button", { name: /Record use|Revoke/ })).toHaveCount(0);
  assert.deepEqual(
    posts.map(({ body }) => [body.as, body.version]),
    [
      ["revoked", version(3)],
      ["revoked", version(8)],
    ],
  );
});

test("only the partner named on an ask or a permission can act on it", async (t) => {
  const engine = example();
  engine.ask = { ...openAsk, can_answer: false };
  engine.permission = { ...granted, can_end: false };
  const { posts, opener, sheet, page } = await open(t, { engine });
  await opener("answer").click();
  await expect(sheet).toContainText("Only Dell can record this answer.");
  for (const choice of await sheet.getByRole("radio").all()) await expect(choice).toBeDisabled();
  await expect(sheet.getByRole("button", { name: "Record answer" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await opener("permission").click();
  await expect(sheet).toContainText("Only Dell can use or revoke this permission.");
  await expect(sheet.getByRole("button", { name: /Record use|Revoke/ })).toHaveCount(0);
  assert.equal(posts.length, 0);
});

for (const width of [1440, 390])
  test(`a read-only session reads every sheet, skips claims and saves nothing at ${width}px`, async (t) => {
    const { posts, opener, sheet, page } = await open(t, { width, readOnly: true });
    for (const [kind, actions] of [
      ["ask", /^Ask Dell$/],
      ["answer", /^Record answer$/],
      ["permission", /^(Record use|Revoke)$/],
      ["review", /^(Confirm|Dismiss)$/],
    ] as const) {
      await opener(kind).click();
      await expect(sheet).toContainText("Changes are not saved in read-only view.");
      const buttons = await sheet.getByRole("button", { name: actions }).all();
      assert.ok(buttons.length > 0);
      for (const button of buttons) await expect(button).toBeDisabled();
      if (kind === "review") {
        await sheet.getByRole("button", { name: "Skip" }).click();
        await expect(sheet).toContainText("We introduced Example Practice 2 to Avery Example");
      }
      await fits(page, width === 390);
      await page.keyboard.press("Escape");
    }
    assert.equal(posts.length, 0);
  });

test("To confirm offers Retry when it cannot load, and turns off when a refresh fails", async (t) => {
  const { reads, opener, sheet } = await open(t, { failures: true });
  reads.down = "review";
  await opener("review").click();
  await expect(sheet.getByRole("alert")).toContainText("To confirm didn’t load");
  await expect(sheet).not.toContainText("Nothing waiting to confirm");
  reads.down = false;
  await sheet.getByRole("button", { name: "Retry" }).click();
  await expect(sheet).toContainText("3 introductions to confirm");

  reads.down = "review";
  await sheet.getByRole("button", { name: "Confirm" }).click();
  await expect(sheet).toContainText("This may be out of date");
  await expect(sheet.getByRole("button", { name: "Confirm" })).toBeDisabled();
  reads.down = false;
  await sheet.getByRole("button", { name: "Retry" }).click();
  await expect(sheet).toContainText("2 introductions to confirm");
});

test("a refused decision keeps the claim, or says it moved on", async (t) => {
  const engine = example();
  const { posts, opener, sheet } = await open(t, {
    engine,
    refusals: [{ error: "version_conflict", current_version: version(8) }, { error: "not_found" }],
    failures: true,
  });
  await opener("review").click();
  await expect(sheet).toContainText("Found in Joe’s mail");
  engine.claims[0] = claimOf(1, { deal: named(9, "Example second office"), version: version(8) });
  await sheet.getByRole("button", { name: "Confirm" }).click();
  await expect(sheet.getByRole("alert")).toContainText("Now Deal: Example second office");
  await expect(sheet.getByRole("heading", { level: 3 })).toContainText("Example Practice 1");
  engine.claims.shift();
  await sheet.getByRole("button", { name: "Confirm" }).click();
  await expect(sheet.getByRole("heading", { level: 3 })).toContainText("Example Practice 2");
  await expect(sheet.getByRole("alert")).toContainText("The last one may not have saved");
  assert.deepEqual(
    posts.map(({ body }) => body.version),
    [version(4), version(8)],
  );
  await sheet.getByRole("button", { name: "Confirm" }).click();
  await expect(sheet.getByRole("heading", { level: 3 })).toContainText("Example Practice 3");
  await expect(sheet.getByRole("alert")).toHaveCount(0);
});

const lead: LeadProfileV2 = {
  schema_version: "lead-profile.v2",
  id: target.id,
  party_id: target.id,
  candidate_id: null,
  name: target.name,
  practice_name: null,
  play_category: "lease_renewal",
  vertical: "dental",
  county: null,
  city: null,
  state: null,
  license: null,
  npi: null,
  specialty: null,
  estimated_lease_on: null,
  lease_estimate_source: null,
  action_channel: "walk_in",
  emails: [],
  phones: [],
  address: null,
  do_not_contact: false,
  provenance: { source: null, first_seen_at: null, promotion: null, signals: [] },
  territory_radar: [],
  timeline: [],
  enrolled_by: null,
};
const throughAvery: LeadRouteSummary = {
  sentence: "Avery Example offered to introduce us on Dec 1.",
  limit: "Avery and one other person share a firm.",
  connector: avery,
  basis: "offer",
  partner: "dell",
  routes: 3,
};

for (const width of [1440, 728, 390])
  for (const theme of ["light", "dark"] as const)
    test(`a lead shows its best way in at ${width}px in ${theme}`, async (t) => {
      const page = await browserPage(t, { width, theme });
      let route: LeadRouteSummary | null = throughAvery;
      let reason = "Review the next follow-up.";
      await page.route("**/api/engine/**", (r) => {
        const { pathname } = new URL(r.request().url());
        if (pathname.endsWith(`/lead-management/profile/${lead.id}`)) return r.fulfill({ json: lead });
        const answer: Decision<RecordBody> = {
          view: "intro",
          subject: { kind: "party", id: lead.id, context: "lead" },
          headline: "Joe holds this lead",
          reason,
          limit: null,
          facts: [],
          actions: [],
          version: version(9),
          body: { context: "lead", holder: "joe", contact: null, route },
        };
        return r.fulfill({ json: pathname.endsWith("/relationships/decision") ? answer : { deals: [] } });
      });
      const panel = page.getByRole("region", { name: "Relationships", exact: true });
      const prompt = panel.getByText("Who advises this practice?", { exact: true });
      await page.goto(`${origin}/leads/${lead.id}?mode=live`);
      await expect(panel.getByText(throughAvery.sentence, { exact: true })).toBeVisible();
      await expect(panel.getByText("Avery and one other person share a firm.", { exact: true })).toBeVisible();
      await expect(panel.getByText("Dell asks Avery Example · 3 ways in", { exact: true })).toBeVisible();
      await expect(prompt).toHaveCount(0);
      await expect(panel.getByRole("link", { name: "Open full map" })).toHaveAttribute(
        "href",
        `/relationships?node=party:${lead.id}&view=intro&context=lead`,
      );
      const narrow = () =>
        panel.evaluate((node) =>
          [node, document.documentElement].every((pane) => pane.scrollWidth <= pane.clientWidth),
        );
      assert.equal(await narrow(), true);
      await panel.screenshot({ path: `${shots}/lead-${width}-${theme}.png` });

      route = { ...throughAvery, limit: null, connector: null, basis: null, partner: "joe", routes: 1 };
      await page.reload();
      await expect(panel.getByText("Joe already talks with them · 1 way in", { exact: true })).toBeVisible();
      route = null;
      reason = "Call the office about the renewal.";
      await page.reload();
      await expect(panel.getByText(reason, { exact: true })).toBeVisible();
      await expect(prompt).toHaveCount(1);
      reason = "Who advises this practice?";
      await page.reload();
      await expect(panel.getByRole("heading", { name: "Relationships" })).toBeVisible();
      await expect(prompt).toHaveCount(1);
      await expect(panel.getByText("Joe holds the relationship", { exact: true })).toBeVisible();
      assert.equal(await narrow(), true);
    });
