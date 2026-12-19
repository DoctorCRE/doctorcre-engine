import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

type BudgetRow = { screen: string; metric: string; before: number; after: number; limit: number; passed: boolean };
type BudgetResult = { passed: boolean; rows: BudgetRow[]; homeSamples: number[]; homeJsBytes: number };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const field = (value: unknown, key: string): unknown => (isRecord(value) ? value[key] : undefined);
const keys = (value: unknown): string[] => (isRecord(value) ? Object.keys(value) : []);
const positive = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;
const count = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const median = (values: number[]) => [...values].sort((a, b) => a - b)[values.length >> 1];

const metricNames = (screen: string) =>
  screen.startsWith("task-")
    ? ["criticalBytes", "lcpMs", "requestCount", "usefulMs"]
    : screen === "home"
      ? ["interactionMs", "lcpMs"]
      : ["interactionMs", "jsBytes", "lcpMs"];

function homeLcpSamples(home: unknown): number[] | undefined {
  const samples = field(home, "samples");
  if (!Array.isArray(samples)) return undefined;
  const values = samples.map((sample: unknown) => field(sample, "lcpMs"));
  return values.every(positive) ? values : undefined;
}

function homeLoadEvidence(budget: unknown, home: unknown) {
  const policy = field(budget, "homeLoad");
  const policySamples = field(policy, "samples");
  const policyLimit = field(policy, "limitMs");
  const samples = homeLcpSamples(home);
  if (
    !count(policySamples) ||
    policySamples < 5 ||
    policySamples % 2 !== 1 ||
    !positive(policyLimit) ||
    samples?.length !== policySamples
  )
    throw Error("invalid Home load samples or policy");
  const homeJsBytes = field(home, "jsBytes");
  if (field(home, "lcpMs") !== median(samples) || !positive(homeJsBytes)) throw Error("invalid Home load evidence");
  return { policyLimit, samples, homeJsBytes };
}

function screenRows(screen: string, metrics: unknown, measured: unknown, homeLimit: number): BudgetRow[] {
  if (!/^[a-z][a-z0-9-]{0,40}$/.test(screen)) throw Error("invalid screen name");
  if (!isDeepStrictEqual(keys(metrics).sort(), metricNames(screen))) throw Error(`invalid metric coverage: ${screen}`);
  return Object.entries(isRecord(metrics) ? metrics : {}).map(([metric, entry]) => {
    const homeLcp = screen === "home" && metric === "lcpMs";
    const before = field(entry, "baseline");
    const limit = homeLcp ? homeLimit : field(entry, "limit");
    const after = field(measured, metric);
    const valid = metric === "requestCount" ? count : positive;
    if (!valid(before) || !valid(limit) || !valid(after) || (limit < before && !homeLcp)) {
      throw Error(`invalid evidence or budget: ${screen} ${metric}`);
    }
    return { screen, metric, before, after, limit, passed: after <= limit };
  });
}

// Same contract as CARR's performance-budget-gate.py: measurements are supplied,
// validated, and compared; this module never invents successful evidence.
export function compareBudget(budget: unknown, report: unknown): BudgetResult {
  if (
    field(budget, "schema") !== "doctorcre-performance-budget.v1" ||
    field(report, "schema") !== "doctorcre-performance-report.v1"
  )
    throw Error("invalid schema");
  if (!isDeepStrictEqual(field(budget, "profile"), field(report, "profile")))
    throw Error("invalid measurement profile");
  const screens = field(budget, "screens");
  const measuredScreens = field(report, "screens");
  if (
    !isRecord(screens) ||
    !keys(screens).length ||
    !isDeepStrictEqual(keys(screens).sort(), keys(measuredScreens).sort())
  )
    throw Error("invalid screen coverage");
  const { policyLimit, samples, homeJsBytes } = homeLoadEvidence(budget, field(measuredScreens, "home"));
  const rows = Object.entries(screens).flatMap(([screen, metrics]) =>
    screenRows(screen, metrics, field(measuredScreens, screen), policyLimit),
  );
  return { passed: rows.every((row) => row.passed), rows, homeSamples: samples, homeJsBytes };
}

// The one headroom rule. contracts/performance-budget.v1.json describes it in
// prose; a test keeps every committed limit equal to this applied to its baseline.
export const limitFor = (metric: string, baseline: number): number =>
  metric === "requestCount"
    ? baseline
    : ["jsBytes", "criticalBytes"].includes(metric)
      ? Math.ceil(baseline * 1.1)
      : ["lcpMs", "usefulMs"].includes(metric)
        ? baseline + Math.max(Math.ceil(baseline / 2), 750)
        : baseline + Math.max(baseline, 150);

// Re-measures the baseline from a complete report under the same profile. The
// result is a reviewable contract diff, never a silent widening.
export function rebaseline(budget: unknown, report: unknown): Record<string, unknown> {
  if (!isRecord(budget)) throw Error("invalid schema");
  const ids = keys(budget.screens);
  const measured = (id: string, metric: string) => field(field(field(report, "screens"), id), metric);
  const metricBudget = (id: string, metric: string) => {
    const baseline = measured(id, metric);
    if (id === "home" && metric === "lcpMs") return { baseline };
    return typeof baseline === "number" ? { baseline, limit: limitFor(metric, baseline) } : { baseline };
  };
  const provenance = Object.fromEntries(
    ["measuredAt", "sourceCommit", "buildDigest", "browserVersion", "nodeVersion", "platform"].map((key) => [
      key,
      field(report, key),
    ]),
  );
  const draft = {
    ...budget,
    baseline: provenance,
    ...(ids.some((id) => id.startsWith("task-"))
      ? { taskBaseline: { ...provenance, measurement: field(report, "taskMeasurement") } }
      : {}),
    screens: Object.fromEntries(
      ids.map((id) => [id, Object.fromEntries(metricNames(id).map((metric) => [metric, metricBudget(id, metric)]))]),
    ),
  };
  if (!compareBudget(draft, report).passed) throw Error("rebaseline did not reproduce its own report");
  return draft;
}

export function renderReport(result: BudgetResult): string {
  return [
    "<!-- doctorcre-performance-budget -->",
    "### Mobile performance budget",
    "",
    "| Screen | Metric | Before | After | Budget | Result |",
    "| --- | --- | ---: | ---: | ---: | --- |",
    ...result.rows.map(
      (row) =>
        `| ${row.screen} | ${row.metric} | ${row.before} | ${row.after} | ${row.limit} | ${row.passed ? "PASS" : "FAIL"} |`,
    ),
    "",
    `Home LCP samples (ms): ${result.homeSamples.join(", ")}. Median: ${median(result.homeSamples)} ms.`,
    `Home transferred JS: ${result.homeJsBytes} bytes (informational).`,
    "",
    "On breach: PR author reduces the named screen/metric and reruns `npm run performance:check`; the check clears when every measurement is within budget.",
    "",
  ].join("\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === "--rebaseline") {
  const [budgetPath = "", reportPath = ""] = process.argv.slice(3);
  const budget: unknown = JSON.parse(readFileSync(budgetPath, "utf8"));
  // Accepts report.json or a job log holding its `performance-report <base64url>` line.
  const text = readFileSync(reportPath, "utf8");
  const encoded = text.match(/performance-report ([A-Za-z0-9_-]+)/)?.[1];
  const report: unknown = JSON.parse(encoded ? Buffer.from(encoded, "base64url").toString("utf8") : text);
  writeFileSync(budgetPath, `${JSON.stringify(rebaseline(budget, report), null, 2)}\n`);
} else if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const [budgetPath = "", reportPath = "", outputPath] = process.argv.slice(2);
    const budget: unknown = JSON.parse(readFileSync(budgetPath, "utf8"));
    const report: unknown = JSON.parse(readFileSync(reportPath, "utf8"));
    const result = compareBudget(budget, report);
    // Carry the exact evaluated budget to the trusted comment writer, including
    // intentional budget changes proposed in this PR. This remains data only.
    writeFileSync(
      reportPath,
      `${JSON.stringify({ ...(isRecord(report) ? report : {}), evaluatedBudget: budget }, null, 2)}\n`,
    );
    const text = renderReport(result);
    if (outputPath) writeFileSync(outputPath, text);
    console.log(text);
    process.exitCode = result.passed ? 0 : 1;
  } catch (error) {
    console.error(`performance-budget: invalid evidence: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}
