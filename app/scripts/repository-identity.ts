export const APP_REPOSITORY = "DoctorCRE/doctorcre-app";
const APP_REPOSITORY_ALIASES: readonly string[] = Object.freeze([APP_REPOSITORY, "jbookout/doctorcre-app"]);
export const isAppRepository = (value: unknown): value is string =>
  typeof value === "string" && APP_REPOSITORY_ALIASES.includes(value);
