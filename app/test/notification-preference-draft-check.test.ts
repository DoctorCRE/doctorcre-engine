import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

type Preference = { version: number; device_opt_in: boolean };
type PreferenceArgs = { base_version: number; device_opt_in?: boolean };
type PreferenceClient = {
  notificationPreferences(): Promise<Preference>;
  setNotificationPreference(args: PreferenceArgs & { idempotency_key: string }): Promise<Preference>;
};
type FixtureClientModule = {
  createFixtureClient(options: { seedUrl: string }): Promise<PreferenceClient>;
};
function isFixtureClientModule(value: unknown): value is FixtureClientModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "createFixtureClient" in value &&
    typeof value.createFixtureClient === "function"
  );
}
const fixtureClient: unknown = await import(import.meta.resolve("../src/ui/js/fixture-client.ts"));
if (!isFixtureClientModule(fixtureClient))
  throw new Error("Missing expected exports from ../src/ui/js/fixture-client.ts");
const { createFixtureClient } = fixtureClient;
type NotificationsModelModule = {
  preferenceView(payload: Preference): { version: number } | null;
  preferenceSaveView(view: { version: number } | null, draftBaseVersion: number | null): { version: number } | null;
  setPreferenceArgs(form: { device_opt_in: boolean }, view: { version: number } | null): { args?: PreferenceArgs };
};
function isNotificationsModelModule(value: unknown): value is NotificationsModelModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "preferenceView" in value &&
    typeof value.preferenceView === "function" &&
    "preferenceSaveView" in value &&
    typeof value.preferenceSaveView === "function" &&
    "setPreferenceArgs" in value &&
    typeof value.setPreferenceArgs === "function"
  );
}
const notificationsModel: unknown = await import(import.meta.resolve("../src/ui/js/notifications-model.ts"));
if (!isNotificationsModelModule(notificationsModel))
  throw new Error("Missing expected exports from ../src/ui/js/notifications-model.ts");
const { preferenceView, preferenceSaveView, setPreferenceArgs } = notificationsModel;
function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected test value");
  return value;
}

const fixture = async () => {
  const seed = await readFile(new URL("../data/board-seed.json", import.meta.url));
  return createFixtureClient({ seedUrl: `data:application/json;base64,${seed.toString("base64")}` });
};

test("an edited preference keeps its original version across a resume read", async () => {
  const client = await fixture();
  const first = await client.notificationPreferences();
  const editedVersion = first.version;

  await client.setNotificationPreference({
    idempotency_key: "pref-draft-other-tab",
    base_version: first.version,
    device_opt_in: true,
  });
  const refreshed = await client.notificationPreferences();
  assert.equal(refreshed.version, editedVersion + 1);

  const former = setPreferenceArgs({ device_opt_in: false }, preferenceView(refreshed));
  assert.equal(required(former.args).base_version, refreshed.version);

  const built = setPreferenceArgs(
    { device_opt_in: false },
    preferenceSaveView(preferenceView(refreshed), editedVersion),
  );
  assert.equal(required(built.args).base_version, editedVersion);
  await assert.rejects(
    () => client.setNotificationPreference({ idempotency_key: "pref-draft-stale-tab", ...required(built.args) }),
    (error: unknown) =>
      typeof error === "object" &&
      error !== null &&
      "payload" in error &&
      typeof error.payload === "object" &&
      error.payload !== null &&
      "error" in error.payload &&
      error.payload.error === "version_conflict",
  );
  assert.equal((await client.notificationPreferences()).device_opt_in, true);
});

test("an untouched form saves against the most recent read", async () => {
  const client = await fixture();
  const first = await client.notificationPreferences();
  await client.setNotificationPreference({
    idempotency_key: "pref-draft-refresh",
    base_version: first.version,
    device_opt_in: true,
  });
  const refreshed = await client.notificationPreferences();
  const built = setPreferenceArgs({ device_opt_in: false }, preferenceSaveView(preferenceView(refreshed), null));
  assert.equal(required(built.args).base_version, refreshed.version);
  const saved = await client.setNotificationPreference({
    idempotency_key: "pref-draft-fresh-tab",
    ...required(built.args),
  });
  assert.equal(saved.device_opt_in, false);
});
