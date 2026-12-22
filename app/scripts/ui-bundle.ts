import { readFile } from "node:fs/promises";
import { posix } from "node:path";
import { fileURLToPath } from "node:url";
import { getSystemErrorMap } from "node:util";
import { type BuildOptions, type BuildResult, build, type Plugin, transform } from "esbuild";

export type ReadSource = (path: string) => Promise<Buffer | string | null | undefined>;
type Build = BuildResult<{ write: false }>;

// React islands compile to browser modules with a shared runtime. The island
// sources are read through readSource, so an artifact verified from committed
// bytes compiles committed bytes; React itself resolves from the lockfile's
// install in this checkout.
export const UI_SOURCE = "src/ui";
export const SHARED_SOURCE = "../shared";
export const isSharedSource = (path: string) => path.startsWith(`${SHARED_SOURCE}/`) && path.endsWith(".ts");
export const PORTAL_DEAL = "src/portal/deal-client.ts";
export const PORTAL_DEAL_ASSET = "js/ui-client-portal-deal.generated.js";
export const UI_SOURCE_EXTRAS: ReadonlySet<string> = new Set([
  PORTAL_DEAL,
  "src/portal/documents.ts",
  "src/portal/home.ts",
  "src/portal/messages.ts",
  "src/portal/website.ts",
  "contracts/client-needs.v1.json",
]);
const UI_ENTRY = `${UI_SOURCE}/index.tsx`;
const INSTALL = fileURLToPath(new URL("../", import.meta.url));

export const FORM_ENTRY = `${UI_SOURCE}/deal-room-forms.tsx`;
const ACTIVITY_PHRASING_ENTRY = "ui-activity-phrasing";
const PRESENTATION_PDF_WORKER_ENTRY = "ui-presentation-pdf-worker";
const STANDALONE_UI_ENTRIES = new Set([ACTIVITY_PHRASING_ENTRY, PRESENTATION_PDF_WORKER_ENTRY]);
export const UI_ENTRIES: Record<string, string> = {
  "ui-dom": "dom",
  "ui-plain-activity": "plain-activity",
  [ACTIVITY_PHRASING_ENTRY]: "activity-phrasing",
  "ui-primitives": "primitives/index",
  "ui-record-contracts": "record-contracts",
  "ui-lead-reachability": "lead-reachability",
  "ui-bivariate-palette": "bivariate-palette",
  "ui-tour-coordinate-review": "tour-coordinate-review",
  "ui-tour-navigation": "tour-navigation",
  "ui-tour-stop-drag": "tour-stop-drag",
  "ui-broker-cheat-sheet": "broker-cheat-sheet",
  "ui-tour-app": "tours/app",
  "ui-tour-day": "tours/day",
  "ui-tour-planner": "tours/planner",
  "ui-tour-planner-client": "tours/planner-client",
  "ui-tour-property-panel": "tours/property-panel",
  "ui-tour-day-store": "tours/day-store",
  "ui-tour-day-recorder": "tours/day-recorder",
  "ui-account-cards": "js/account-cards",
  "ui-app": "js/app",
  "ui-app-layout": "js/app-layout",
  "ui-app-shell": "js/app-shell",
  "ui-app-walkthrough": "js/app-walkthrough",
  "ui-assurance-health-model": "js/assurance-health-model",
  "ui-auto-refresh": "js/auto-refresh",
  "ui-board-focus": "js/board-focus",
  "ui-board-sync": "js/board-sync",
  "ui-boot-mode": "js/boot-mode",
  "ui-business-date": "js/business-date",
  "ui-calendar": "js/calendar",
  "ui-calendar-model": "js/calendar-model",
  "ui-call-change-words": "js/call-change-words",
  "ui-call-mode": "js/call-mode",
  "ui-call-outcomes": "js/call-outcomes",
  "ui-change-receipts": "js/change-receipts",
  "ui-charts": "js/charts",
  "ui-charts-model": "js/charts-model",
  "ui-charts-page": "js/charts-page",
  "ui-client": "js/client",
  "ui-client-portal-link": "js/client-portal-link",
  "ui-command-dock": "js/command-dock",
  "ui-command-feedback": "js/command-feedback",
  "ui-contact-reasons": "js/contact-reasons",
  "ui-conversations": "js/conversations",
  "ui-conversations-model": "js/conversations-model",
  "ui-correspondence": "js/correspondence",
  "ui-correspondence-model": "js/correspondence-model",
  "ui-current-read": "js/current-read",
  "ui-deal-item-sheet": "js/deal-item-sheet",
  "ui-deal-items": "js/deal-items",
  "ui-deal-review-model": "js/deal-review-model",
  "ui-deal-timeline": "js/deal-timeline",
  "ui-deal-vendors": "js/deal-vendors",
  "ui-dialog-lifecycle": "js/dialog-lifecycle",
  "ui-doc-context": "js/doc-context",
  "ui-doc-context-model": "js/doc-context-model",
  "ui-email-action-receipt": "js/email-action-receipt",
  "ui-email-followups": "js/email-followups",
  "ui-email-draft": "js/email-draft",
  "ui-email-proposal-command": "js/email-proposal-command",
  "ui-email-proposals-fixture": "js/email-proposals-fixture",
  "ui-email-source-line": "js/email-source-line",
  "ui-entry-details": "js/entry-details",
  "ui-example-sessions": "js/example-sessions",
  "ui-field-write-reconciliation": "js/field-write-reconciliation",
  "ui-fixture-client": "js/fixture-client",
  "ui-global-call-mode": "js/global-call-mode",
  "ui-home-call-tasks": "js/home-call-tasks",
  "ui-home-dashboard-model": "js/home-dashboard-model",
  "ui-home-meeting-reviews": "js/home-meeting-reviews",
  "ui-home-week": "js/home-week",
  "ui-invoice-tracker": "js/invoice-tracker",
  "ui-invoice-tracker-fixture": "js/invoice-tracker-fixture",
  "ui-invoice-tracker-model": "js/invoice-tracker-model",
  "ui-leads-client": "js/leads-client",
  "ui-leads-model": "js/leads-model",
  "ui-leads-territory-map": "js/leads-territory-map",
  "ui-leads-workspace-app": "js/leads-workspace-app",
  "ui-live-client": "js/live-client",
  "ui-local-deals-model": "js/local-deals-model",
  "ui-market-map-shell": "js/market-map-shell",
  "ui-mcp-requests": "js/mcp-requests",
  "ui-navigation": "js/navigation",
  "ui-notifications": "js/notifications",
  "ui-notifications-model": "js/notifications-model",
  "ui-offline-tour-session": "js/offline-tour-session",
  "ui-owner-filters": "js/owner-filters",
  "ui-phone-call-client": "js/phone-call-client",
  "ui-phone-calls": "js/phone-calls",
  "ui-pipeline": "js/pipeline",
  "ui-pipeline-model": "js/pipeline-model",
  "ui-post-call-client": "js/post-call-client",
  "ui-post-call-review-client": "js/post-call-review-client",
  "ui-private-session": "js/private-session",
  "ui-prospect-engagement": "js/prospect-engagement",
  "ui-read-budget": "js/read-budget",
  "ui-read-on-resume": "js/read-on-resume",
  "ui-record-activity-model": "js/record-activity-model",
  "ui-relationship-network": "js/relationship-network",
  "ui-relationship-network-fixture": "js/relationship-network-fixture",
  "ui-relationship-network-model": "js/relationship-network-model",
  "ui-reply-outcomes": "js/reply-outcomes",
  "ui-request-budget": "js/request-budget",
  "ui-retained-commands": "js/retained-commands",
  "ui-routes": "js/routes",
  "ui-search": "js/search",
  "ui-search-model": "js/search-model",
  "ui-search-page": "js/search-page",
  "ui-shared-notes": "js/shared-notes",
  "ui-shell": "js/shell",
  "ui-status": "js/status",
  "ui-status-model": "js/status-model",
  "ui-toast": "js/toast",
  "ui-today-moves": "js/today-moves",
  "ui-touch-layout": "js/touch-layout",
  "ui-uuid": "js/uuid",
  "ui-visibility-poll": "js/visibility-poll",
  "ui-visual-system": "js/visual-system",
  "ui-work-card": "js/work-card",
  "ui-workspace-business": "js/workspace-business",
  "ui-workspace-business-model": "js/workspace-business-model",
  "ui-phone-push": "phone-push",
  "ui-app-status": "app-status",
  "ui-phone-call-recovery": "phone-call-recovery",
  "ui-doc-link-settings": "doc-link-settings",
  "ui-sign-ins": "sign-ins",
  "ui-own-claude": "own-claude",
  "ui-own-claude-consent": "own-claude-consent",
  "ui-own-claude-review": "own-claude-review",
  "ui-calendar-side-panel": "calendar-side-panel",
  "ui-action-session-return": "action-session-return",
  "ui-watches": "watches/control",
  "ui-relationship-kind-filter": "relationship-kind-filter",
  "ui-client-anniversaries": "client-anniversaries",
  "ui-client-anniversaries-entry": "client-anniversaries-entry",
  "ui-activity-attribution": "activity-attribution",
  "ui-portal": "portal/shell-home-sources",
  "ui-answers": "answer-blocks",
  "ui-keyboard-input": "keyboard-input",
  "ui-keyboard-shortcuts": "keyboard-shortcuts",
  "ui-record-links": "record-links",
  "ui-relationship-shapes": "relationship-shapes",
  "ui-card-menu": "card-quick-menu",
  "ui-directory-selection": "directory-selection",
  "ui-note-bullets": "note-bullets",
  "ui-card-due": "card-due",
  "ui-scroll-thumb": "scroll-thumb",
  "ui-scroll-motion": "scroll-motion",
  "ui-new-version": "new-version",
  "ui-live-channel": "live-channel",
  "ui-quick-add": "quick-add",
  "ui-quick-switcher": "quick-switcher",
  "ui-switcher-history": "switcher-history",
  "ui-email-actions": "email-followup-actions",
  "ui-host": "host-node",
  "ui-zoom": "workspace-zoom",
  "ui-limit": "home-list-limit",
  "ui-reasons": "contact-reasons",
  "ui-action": "action-link",
  "ui-call": "call-review",
  "ui-board": "deal-room-board",
  "ui-deals-board-controls": "deals-board-controls",
  "ui-deals-snapshot": "deals-snapshot",
  "ui-deals-board-preload": "deals-board-preload",
  "ui-home-boot-preload": "home/home-boot-preload",
  "ui-automatic-phase-undo": "automatic-phase-undo",
  "ui-agenda": "deal-room-agenda",
  "ui-monday-review-page": "monday-review-page",
  "ui-lead-opportunity-timing": "lead-opportunity-timing",
  "ui-lead-research": "lead-research",
  "ui-lead-inquiries": "lead-inquiries",
  "ui-lead": "lead-guidance",
  "ui-ideal-client-profile": "ideal-client-profile",
  "ui-vendor-meetings": "vendor-meetings",
  "ui-deal-prospects": "deal-prospects",
  "ui-deal-documents": "deal-documents",
  "ui-doc-chat": "doc-chat",
  "ui-doc-companion": "doc-companion",
  "ui-knowledge": "knowledge",
  "ui-marketing": "marketing",
  "ui-workflow-todo": "workflow-todo",
  "ui-deal-playbook": "deal-playbook",
  "ui-checklist": "deal-checklist",
  "ui-deal-suggestion-email": "deal-suggestion-email",
  "ui-deal-path": "deal-path",
  "ui-deal-diagram": "deal-diagram",
  "ui-client-deals": "client-deals",
  "ui-vendor-relationships": "vendor-relationships",
  "ui-deal-client-portal": "deal-client-portal",
  "ui-presentation-builder": "presentation/builder-shell",
  [PRESENTATION_PDF_WORKER_ENTRY]: "presentation/pdf-worker",
  "ui-client-portal-sign-in": "client-portal/sign-in",
  "ui-timeline": "timeline",
  "ui-deal-plan": "deal-plan",
  "ui-commission-installment": "commission-installment",
  "ui-page-placeholders": "page-placeholders",
  "ui-deal-tours": "deal-tours",
  "ui-deal-tour-plans": "deal-tour-plans",
  "ui-inbox": "inbox-entry",
  "ui-email-fold": "home/email-signature",
  "ui-deal-activity": "deal-activity",
  "ui-send-outcome": "send-outcome",
  "ui-deal-overview-side": "deal-overview-side",
  "ui-deal-command-center": "deal-command-center",
  "ui-home-today": "home/today-panel",
  "ui-step-repeat": "step-repeat",
  "ui-step-item-progress": "step-item-progress",
  "ui-next-step": "home/missing-next-step",
  "ui-task-done": "home/task-done",
  "ui-deal-reviews": "home/deal-update-reviews",
  "ui-deal-room-forms": "deal-room-forms",
  "ui-name-match": "name-match",
  "ui-party-editor": "party-editor",
  "ui-date-reminder-settings": "date-reminder-settings",
  "ui-commission-split-settings": "commission-split-settings",
  "ui-since-last-visit": "since-last-visit",
  "ui-deal-field-history": "deal-field-history",
  "ui-territory-radar": "territory-radar",
  "ui-lead-management": "lead-management/hub",
  "ui-lead-profile": "lead-management/profile-entry",
  "ui-deal-documents-fixture": "fixtures/deal-documents",
  "ui-practice-origination-fixture": "fixtures/practice-origination",
};
const LIVE_CHANNEL_ENTRY = "ui-live-channel";
const LIVE_CHANNEL = `${UI_SOURCE}/${UI_ENTRIES[LIVE_CHANNEL_ENTRY]}`;
// Inline the tiny error boundary into each importer so adding PartnerErrorBoundary
// across partner islands does not add an extra shared-chunk request on strict-budget pages.
const INLINE_UI_SOURCES: ReadonlySet<string> = new Set([`${UI_SOURCE}/error-boundary.tsx`]);
// Service workers and the public shell load these by a fixed URL as classic scripts.
const CLASSIC_SCRIPTS = {
  "public-shell/sw.js": "worker/service-worker",
  "tours/day-sw.js": "worker/tour-day-sw",
  "public-shell/bootstrap.js": "public-shell-bootstrap",
  "js/theme-boot.js": "js/theme-boot",
} as const;
export const UI_SCRIPT_ASSETS = Object.keys(CLASSIC_SCRIPTS);
export const isUiAsset = (path: string) =>
  Object.hasOwn(CLASSIC_SCRIPTS, path) || /^js\/ui-[^/]*\.generated\.js$/.test(path);
const TOURS = `${UI_SOURCE}/tours/`;
const SHARED_JS = `${UI_SOURCE}/js/`;
const isSharedJsEntry = (path: string) => path.startsWith("js/");
type ExternalizeMode = "none" | "shared-js" | "all-ui-entries";

function onlyOutput(result: Build): Buffer {
  const [file] = result.outputFiles;
  if (!file) throw Error("UI build emitted no output");
  return Buffer.from(file.contents);
}

export async function uiBundle(readSource: ReadSource, entry = UI_ENTRY, options: BuildOptions = {}): Promise<Buffer> {
  return onlyOutput(await buildUi(readSource, { entryPoints: [entry], ...options }));
}

export async function uiAssets(readSource: ReadSource): Promise<Map<string, Buffer>> {
  const standaloneNames = [...STANDALONE_UI_ENTRIES];
  const entryList = Object.entries(UI_ENTRIES);
  const sharedJsEntries = entryList.filter(([, path]) => isSharedJsEntry(path));
  const splitEntries = entryList.filter(([name, path]) => !STANDALONE_UI_ENTRIES.has(name) && !isSharedJsEntry(path));
  // Run independent esbuild passes concurrently; shared src/ui/js helpers emit 1-to-1 outside the splitting graph so lightweight pages stay within their asset budgets, and the PDF worker skips full minify on pre-minified pdfjs-dist.
  const [result, sharedJsResult, standaloneResults, portalDeal, ...scripts] = await Promise.all([
    buildUi(
      readSource,
      {
        entryPoints: Object.fromEntries(splitEntries.map(([name, path]) => [name, `${UI_SOURCE}/${path}`])),
        splitting: true,
        outdir: "js",
        entryNames: "[name].generated",
        chunkNames: "ui-shared-[hash].generated",
      },
      "shared-js",
    ),
    buildUi(
      readSource,
      {
        entryPoints: Object.fromEntries(sharedJsEntries.map(([name, path]) => [name, `${UI_SOURCE}/${path}`])),
        outdir: "js",
        entryNames: "[name].generated",
      },
      "all-ui-entries",
    ),
    Promise.all(
      standaloneNames.map((name) =>
        uiBundle(
          readSource,
          `${UI_SOURCE}/${UI_ENTRIES[name]}`,
          name === PRESENTATION_PDF_WORKER_ENTRY ? { minify: false, minifyWhitespace: true } : {},
        ),
      ),
    ),
    uiBundle(readSource, PORTAL_DEAL),
    ...Object.values(CLASSIC_SCRIPTS).map((source) =>
      buildUi(readSource, { entryPoints: [`${UI_SOURCE}/${source}.ts`], format: "iife" }),
    ),
  ]);
  const assets = new Map(
    [...result.outputFiles, ...sharedJsResult.outputFiles].map((file): [string, Buffer] => [
      posix.relative(INSTALL, file.path),
      Buffer.from(file.contents),
    ]),
  );
  // Deal deadlines read the static dependency graph under a bounded request budget; the PDF worker runs in a dedicated Worker context.
  standaloneNames.forEach((name, index) => {
    const bundle = standaloneResults[index];
    if (bundle) assets.set(`js/${name}.generated.js`, bundle);
  });
  assets.set(PORTAL_DEAL_ASSET, portalDeal);
  UI_SCRIPT_ASSETS.forEach((path, index) => {
    const script = scripts[index];
    if (script) assets.set(path, onlyOutput(script));
  });
  return assets;
}

const errorField = (error: unknown, field: "code" | "message") =>
  typeof error === "object" && error !== null && field in error ? Reflect.get(error, field) : undefined;

function externalUiPath(
  kind: string,
  importer: string,
  base: string,
  externalEntries: ReadonlyMap<string, string> | undefined,
): string | undefined {
  // Tour pages and shared UI js modules share the shell's module instances, such as the private session and Doc context.
  if ((importer.startsWith(TOURS) || importer.startsWith(SHARED_JS)) && /^js\/[^/]+\.m?js$/.test(base)) {
    return `./${base.slice(3)}`;
  }
  if (kind === "entry-point") return undefined;
  // The shell owns the tab's one socket; a bundled copy would hold an empty second tab map.
  if (base.replace(/\.ts$/, "") === LIVE_CHANNEL) return `./${LIVE_CHANNEL_ENTRY}.generated.js`;
  const entryName = externalEntries?.get(base.replace(/\.tsx?$/, ""));
  return entryName ? `./${entryName}.generated.js` : undefined;
}

async function buildUi(
  readSource: ReadSource,
  options: BuildOptions,
  externalize: ExternalizeMode = "none",
): Promise<Build> {
  const externalEntries =
    externalize === "none"
      ? undefined
      : new Map(
          Object.entries(UI_ENTRIES)
            .filter(([, path]) => externalize === "all-ui-entries" || isSharedJsEntry(path))
            .map(([name, path]) => [`${UI_SOURCE}/${path}`, name]),
        );
  const read = async (path: string) => {
    try {
      const source = await readSource(path);
      return source == null ? null : String(source);
    } catch (error) {
      // The fixture graph signals a missing candidate with this message.
      if (
        errorField(error, "code") === "ENOENT" ||
        errorField(error, "message") === `Missing generated module input ${path}`
      )
        return null;
      const code = [...getSystemErrorMap().values()].find(([name]) => name === errorField(error, "code"))?.[0];
      console.warn("UI source read failed", code ?? (error instanceof TypeError ? "TypeError" : "Error"));
      return null;
    }
  };
  const uiSource: Plugin = {
    name: "ui-source",
    setup(builder) {
      builder.onResolve({ filter: /^pdfjs-dist(?:\/build\/pdf\.worker\.mjs)?$/ }, (args) => ({
        path: fileURLToPath(
          import.meta.resolve(
            args.path === "pdfjs-dist" ? "pdfjs-dist/build/pdf.min.mjs" : "pdfjs-dist/build/pdf.worker.min.mjs",
          ),
        ),
      }));
      builder.onLoad({ filter: /[/]elkjs[/]lib[/]elk\.bundled\.js$/, namespace: "file" }, async ({ path }) => {
        // ELK bundles its own modules. Its Browserify fallback has no Node loader in the browser.
        const { code } = await transform(await readFile(path, "utf8"), { define: { require: "undefined" } });
        return { contents: code, loader: "js" };
      });
      builder.onLoad({ filter: /[/\\]zod[/\\]v4[/\\]locales[/\\]index\.c?js$/, namespace: "file" }, () => ({
        // Keep only English Zod v4 locale messages in browser bundles, matching engine/zod-locales.ts.
        contents: 'export { default as en } from "./en.js";\n',
        loader: "js",
      }));
      builder.onResolve({ filter: /^\.|^src\/(?:ui|portal)\// }, async (args) => {
        if (args.kind !== "entry-point" && args.namespace !== "ui-source") return undefined;
        const importerPath = args.importer.split("?", 1)[0] ?? args.importer;
        const base =
          args.kind === "entry-point"
            ? posix.normalize(args.path)
            : posix.normalize(posix.join(posix.dirname(importerPath), args.path));
        const external = externalUiPath(args.kind, importerPath, base, externalEntries);
        if (external) return { path: external, external: true };
        if (UI_SOURCE_EXTRAS.has(base)) {
          const contents = await read(base);
          if (contents !== null) return { path: base, namespace: "ui-source", pluginData: contents };
        }
        for (const path of [base, `${base}.tsx`, `${base}.ts`]) {
          if (!isSharedSource(path) && !(path.startsWith(`${UI_SOURCE}/`) && /\.tsx?$/.test(path))) continue;
          const contents = await read(path);
          if (contents !== null) {
            const modulePath = INLINE_UI_SOURCES.has(path) && importerPath ? `${path}?for=${importerPath}` : path;
            return { path: modulePath, namespace: "ui-source", pluginData: contents };
          }
        }
        throw new Error(`UI import is not an admitted source: ${args.path}`);
      });
      builder.onLoad({ filter: /.*/, namespace: "ui-source" }, (args) => {
        const contents: unknown = args.pluginData;
        if (typeof contents !== "string") throw new Error(`UI source was not read: ${args.path}`);
        const sourcePath = args.path.split("?", 1)[0] ?? args.path;
        return {
          contents,
          loader: sourcePath.endsWith(".json") ? "json" : sourcePath.endsWith(".tsx") ? "tsx" : "ts",
          resolveDir: INSTALL,
        };
      });
    },
  };
  return build({
    absWorkingDir: INSTALL,
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    minify: true,
    legalComments: "eof",
    jsx: "automatic",
    tsconfigRaw: "{}",
    define: { "process.env.NODE_ENV": '"production"' },
    ...options,
    write: false,
    plugins: [uiSource],
  });
}
