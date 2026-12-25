export const PREFERENCES_KEY = "doctorcre.visual-preferences";
export const LEGACY_PREFERENCE_KEYS = ["doctorcre.presentation.v1"] as const;
export const LEGACY_THEME_KEY = "dealroom-theme";

export const DARK_PALETTES = ["warm-graphite", "midnight-slate"] as const;
export const LIGHT_PALETTES = ["daylight", "matte-paper"] as const;

export type ThemePreferences = {
  theme: "dark" | "light";
  palettes: {
    dark: (typeof DARK_PALETTES)[number];
    light: (typeof LIGHT_PALETTES)[number];
  };
};

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function parsePreferenceRecord(value: string | null | undefined): Record<string, unknown> {
  if (value === "dark" || value === "light") return { theme: value };
  const parsed: unknown = JSON.parse(value || "{}");
  if (parsed === "dark" || parsed === "light") return { theme: parsed };
  return isRecord(parsed) ? parsed : {};
}

export function resolveThemePreferences(saved: Record<string, unknown>, legacyTheme?: string | null): ThemePreferences {
  const theme =
    saved.theme === "dark" || saved.theme === "light" ? saved.theme : legacyTheme === "light" ? "light" : "dark";
  const palettes = isRecord(saved.palettes) ? saved.palettes : {};
  return {
    theme,
    palettes: {
      dark: DARK_PALETTES.find((palette) => palette === palettes.dark) ?? DARK_PALETTES[0],
      light: LIGHT_PALETTES.find((palette) => palette === palettes.light) ?? LIGHT_PALETTES[0],
    },
  };
}
