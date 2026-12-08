export const regressionPattern = "tests/regressions/**/*.e2e.ts";
export const regressionWorkers = 4;
export const regressionTargets = [1440, 390].flatMap((width) =>
  (["dark", "light"] as const).map((theme) => ({
    name: `app-${width === 390 ? "phone" : "desktop"}-${theme}`,
    width,
    theme,
  })),
);
