import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { JSDOM } from "jsdom";

type AccountCardsModule = {
  renderAccountCards: (
    accounts: { account_client_id: string; account_name: string; open_deals: number; [detail: string]: unknown }[],
    labels: typeof helpers,
  ) => string;
};
function isAccountCardsModule(value: unknown): value is AccountCardsModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "renderAccountCards" in value &&
    typeof value.renderAccountCards === "function"
  );
}
const accountCardsModule: unknown = await import(import.meta.resolve("../src/ui/js/account-cards.ts"));
if (!isAccountCardsModule(accountCardsModule)) throw new Error("Missing expected exports from ../js/account-cards.js");
const { renderAccountCards } = accountCardsModule;

const helpers = {
  esc: (value: unknown) => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;"),
  relative: () => "not captured",
  actorName: (value: unknown) => (value === "dell" ? "Dell" : "Joe"),
};

test("account boot leaves theme to <html> and never toggles a body theme class", async () => {
  // V2 S1: theme-boot.js sets data-theme and data-color-assist on <html> before
  // paint; the page reads them through css/tokens.css. The old boot block set
  // body.night and reached for a #colorAssistButton that no longer exists.
  const app = await readFile(new URL("../src/ui/js/app.ts", import.meta.url), "utf8");
  const boot = required(app.match(/async function boot\(\)(?::\s*Promise<void>)? \{([\s\S]*?)\n\}/)?.[1]);
  assert.doesNotMatch(boot, /classList\.(add|toggle)\(['"](night|color-assist)['"]/);
  assert.doesNotMatch(app, /#colorAssistButton/);
  const css = await readFile(new URL("../css/app.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /body\.(night|color-assist)/, "app.css reads theme from <html>, not body aliases");
  assert.match(css, /:root\[data-color-assist="on"\]/);
  assert.match(app, /accountCards\(\s*state\.accounts/);
});

const portfolioFixture = {
  account_client_id: "demo-care-network",
  account_client_ref: "D-907",
  account_name: "Demo Care Network",
  account_owner: "dell",
  open_deals: 7,
  attention_deals: 0,
  stale_deals: 3,
  parked_deals: 0,
  last_review_at: null,
};

test("portfolio fixtures identify synthetic accounts", () => {
  assert.match(portfolioFixture.account_name, /^Demo /);
  assert.match(portfolioFixture.account_client_id, /^demo-/);
  assert.match(portfolioFixture.account_client_ref, /^D-/);
});

test("the portfolio surface renders only accounts supplied by the CARR read", () => {
  const html = renderAccountCards([portfolioFixture], helpers);
  assert.equal((html.match(/class="account-card"/g) || []).length, 1);
  assert.match(html, /Demo Care Network/);
  assert.doesNotMatch(html, /Demo Dental Group|Demo Therapy Network/);
  assert.doesNotMatch(html, /<svg/);
  assert.match(html, /Market deals/);
  assert.match(html, />7</);
  assert.match(html, /data-pulse="attention"/);
});

test("account structure names the record layers without inventing a sub-client count", () => {
  const document = new JSDOM(renderAccountCards([portfolioFixture], helpers)).window.document;
  assert.deepEqual(
    [...document.querySelectorAll(".account-flow-labels span")].map((node) => node.textContent),
    ["Account", "Sub-clients", "Market deals"],
  );
});

test("account captions stay at least 13px", async () => {
  const css = await readFile(new URL("../css/app.css", import.meta.url), "utf8");
  const tokens = await readFile(new URL("../css/tokens.css", import.meta.url), "utf8");
  // Sizes are written as px or as a type token; a token resolves through css/tokens.css.
  const px = (value: string) => {
    const token = value.match(/^var\((--font-size-\d)\)$/);
    if (!token) return Number(value.match(/^([\d.]+)px$/)?.[1]);
    const [, amount, unit] = tokens.match(new RegExp(`${token[1]}:\\s*([\\d.]+)(px|rem)`)) || [];
    return Number(amount) * (unit === "rem" ? 16 : 1);
  };
  const sizesIn = (rules: RegExpMatchArray[]) =>
    rules.flatMap(([, body]) =>
      [...required(body).matchAll(/font-size:\s*([^;]+?)\s*(?:;|$)/g)].map((match) => px(required(match[1]))),
    );
  const metricRules = [...css.matchAll(/\.account-metrics span\s*\{([^}]*)\}/g)];
  const sizes = sizesIn(metricRules);
  assert.ok(sizes.length > 0);
  assert.ok(
    sizes.every((size) => size >= 13),
    `metric font sizes: ${sizes}`,
  );
  const html = renderAccountCards([portfolioFixture], helpers);
  assert.match(
    html,
    /class="account-flow-labels"[^>]*><span>Account<\/span><span>Sub-clients<\/span><span>Market deals<\/span>/,
  );
  const captionRules = [...css.matchAll(/\.account-flow-labels\s*\{([^}]*)\}/g)];
  const captionSizes = sizesIn(captionRules);
  assert.ok(captionSizes.length > 0 && captionSizes.every((size) => size >= 13));
});

test("portfolio motion rate follows urgency without hiding the still-state labels", () => {
  const account = { account_client_id: "a", account_name: "Account", open_deals: 1 };
  assert.match(renderAccountCards([{ ...account, overdue_deals: 1 }], helpers), /data-pulse="overdue"/);
  assert.match(renderAccountCards([{ ...account, attention_deals: 1 }], helpers), /data-pulse="attention"/);
  assert.match(renderAccountCards([{ ...account }], helpers), /data-pulse="healthy"/);
  assert.match(renderAccountCards([{ ...account, open_deals: 0 }], helpers), /data-pulse="dormant"/);
});

test("an overdue-only account exposes its count in visible text", () => {
  for (const overdue_deals of [0, 1, 3]) {
    const html = renderAccountCards(
      [
        {
          account_client_id: "demo-due",
          account_name: "Demo Due",
          open_deals: 3,
          attention_deals: 0,
          stale_deals: 0,
          overdue_deals,
        },
      ],
      helpers,
    );
    const document = new JSDOM(html).window.document;
    const metrics = [...document.querySelectorAll(".account-metrics > div")];
    const overdue = metrics.find((metric) => required(metric.querySelector("span")).textContent === "Overdue");
    assert.ok(overdue, "Overdue must have a visible metric independent of attention");
    assert.equal(required(overdue.querySelector("b")).textContent, String(overdue_deals));
    assert.equal(overdue.closest('[aria-hidden="true"], [hidden]'), null);
    assert.match(
      required(
        required(metrics.find((metric) => required(metric.querySelector("span")).textContent === "Attention"))
          .textContent,
      ),
      /^0/,
    );
  }
});

test("account names and references cannot inject markup into the diagram or card", () => {
  const html = renderAccountCards(
    [
      {
        account_client_id: 'unsafe" onclick="alert(1)',
        account_client_ref: "<script>",
        account_name: "<img src=x>",
        account_owner: "joe",
        open_deals: 0,
      },
    ],
    helpers,
  );
  assert.doesNotMatch(html, /<script>|<img/);
  assert.match(html, /&lt;img src=x>/);
  assert.match(html, /data-account="unsafe&quot; onclick=&quot;alert\(1\)"/);
});

function required<T>(value: T): NonNullable<T> {
  if (value == null) throw new Error("Expected fixture value");
  return value;
}
