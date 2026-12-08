import { web } from "@e2e-dev/web";
import type { E2EConfig } from "e2e";
import { FIXTURE_NOW, freezeClock } from "./scripts/fixture-clock.ts";
import { regressionPattern, regressionTargets, regressionWorkers } from "./scripts/regression-settings.ts";

process.env.E2E_TELEMETRY_DISABLED = "1";

export default {
  tests: [regressionPattern],
  workers: regressionWorkers,
  retries: 0,
  assertionTimeout: 5_000,
  trace: "on",
  video: "retain-on-failure",
  output: process.env.QA_OUTPUT ?? ".e2e/regressions",
  targets: regressionTargets.map(({ name, width, theme }) => ({
    name,
    engine: web({
      // Header routing blocks service workers, whose requests bypass fixture routes.
      headers: {},
      viewport: { width, height: width === 390 ? 844 : 960 },
      colorScheme: theme,
      initScripts: [
        `(${freezeClock})(${JSON.stringify(FIXTURE_NOW)})`,
        () =>
          localStorage.setItem(
            "doctorcre.visual-preferences",
            JSON.stringify({
              theme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
            }),
          ),
      ],
    }),
    app: {
      url: "http://127.0.0.1:0",
      command: {
        executable: "node",
        args: ["scripts/qa-fixture-server.mjs"],
        env: { PORT: "{port}", QA_NOW: FIXTURE_NOW },
        log: `.e2e/logs/regression-fixtures-${width}-${theme}.log`,
      },
    },
  })),
} satisfies E2EConfig;
