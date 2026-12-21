import { resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const MINT = "/jobs/agent-verify-session";
const REDEEM = "/auth/agent-verify";
const SESSION = "/auth/session";
const SIGNOUT = "/auth/signout";
const SCREENS = ["/", "/deals", "/calendar", "/invoices", "/clients"];
const ENGINE_READS = [
  "/api/engine/home/boot",
  "/api/engine/deals",
  "/api/engine/calendar/list",
  "/api/engine/invoices",
  "/api/engine/clients",
];
const MAX_RETRY_DELAY_MS = 8_000;

type Fetch = (url: URL, init: RequestInit) => Promise<Response>;
type Options = {
  engineOrigin: string;
  appOrigin: string;
  providerVersion?: string;
  accessId: string | undefined;
  accessSecret: string | undefined;
  fetch?: Fetch;
  pause?: (ms: number) => unknown;
  warn?: (message: string) => void;
};

class VerificationError extends Error {}

const safeMessage = (error: unknown) =>
  error instanceof VerificationError ? error.message : "Signed-in verification failed";

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const nonEmptyString = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

function origin(input: string) {
  const url = URL.parse(input);
  if (url?.protocol !== "https:" || url.href !== `${url.origin}/`) {
    throw new VerificationError("Verification requires HTTPS origins");
  }
  return url.origin;
}

async function discard(response: Response) {
  await response.body?.cancel().catch(() => {}); // Best-effort cleanup preserves the verification result.
}

async function expectStatus(response: Response, label: string, ...statuses: number[]) {
  if (statuses.includes(response.status) && !response.redirected) return;
  await discard(response);
  throw new VerificationError(`${label} unexpected response (HTTP ${response.status})`);
}

async function readObject(response: Response, label: string) {
  const data: unknown = await response.json().catch(() => undefined);
  if (!isObject(data)) throw new VerificationError(`${label} invalid JSON object (HTTP ${response.status})`);
  return data;
}

function appHome(location: string | null, appOrigin: string) {
  const target = location && URL.parse(location, appOrigin);
  return target && target.origin === appOrigin && target.pathname === "/";
}

function sessionCookie(headers: Headers) {
  const cookies = headers.getSetCookie?.().join(",") ?? headers.get("set-cookie") ?? "";
  return /(?:^|,)\s*(__Host-doctorcre_session=[^;,\s]+)/.exec(cookies)?.[1];
}

function staleVersion(response: Response, expected: string | undefined) {
  if (!expected || response.status !== 200) return false;
  const timing = response.headers.get("server-timing") ?? "";
  const versions = Array.from(
    timing.matchAll(/(?:^|,)\s*version\s*;\s*desc=(?:"([^"]*)"|([^;,\s]+))/gi),
    ([, quoted, unquoted]) => quoted ?? unquoted,
  );
  return versions.length > 0 && !versions.includes(expected);
}

function retryAfterMs(response: Response | undefined) {
  const header = response?.headers.get("retry-after");
  if (!header) return 0;
  if (/^\d+$/.test(header)) return Number(header) * 1_000;
  return Math.max(0, Date.parse(header) - Date.now()) || 0;
}

function requester(fetchPage: Fetch, pause: (ms: number) => unknown) {
  return async function request(
    url: URL,
    label: string,
    init: RequestInit,
    { retry = false, providerVersion }: { retry?: boolean; providerVersion?: string | undefined } = {},
  ): Promise<Response> {
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const result = await fetchPage(url, {
        ...init,
        redirect: "manual",
        cache: "no-store",
        signal: AbortSignal.timeout(5_000),
      }).catch(() => "network error" as const);
      const response = result === "network error" ? undefined : result;
      const status = response?.status;
      const stale = response !== undefined && staleVersion(response, providerVersion);
      const transient = status === undefined || status >= 500 || status === 408 || status === 429;
      const lastAttempt = !retry || attempt === maxAttempts;
      if (response && !stale && (!transient || lastAttempt)) return response;
      if (response) await discard(response);
      const detail = response ? `${stale ? "stale provider version, " : ""}HTTP ${status}` : "network error";
      const retryAfter = retryAfterMs(response);
      if (lastAttempt || retryAfter > MAX_RETRY_DELAY_MS) {
        throw new VerificationError(`${label} verification failed (${detail})`);
      }
      await pause(Math.max(retryAfter, 1_000 * 2 ** (attempt - 1) * (0.5 + Math.random() * 0.5)));
    }
    throw new VerificationError(`${label} verification failed`);
  };
}

async function verifyPartnerReads(
  request: ReturnType<typeof requester>,
  app: string,
  signedIn: RequestInit,
  providerVersion: string | undefined,
) {
  for (const path of SCREENS) {
    const screen = `Screen ${path}`;
    const response = await request(new URL(path, app), screen, signedIn, { retry: true, providerVersion });
    await expectStatus(response, screen, 200);
    await discard(response);
    if (
      response.headers.has("cf-mitigated") ||
      !/^text\/html\s*(?:;|$)/i.test(response.headers.get("content-type") ?? "")
    ) {
      throw new VerificationError(`${screen} expected HTML (HTTP 200)`);
    }
  }
  for (const path of ENGINE_READS) {
    const api = `API ${path}`;
    const response = await request(new URL(path, app), api, signedIn);
    await expectStatus(response, api, 200);
    if (!/^application\/json\s*(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
      await discard(response);
      throw new VerificationError(`${api} expected JSON (HTTP 200)`);
    }
    await readObject(response, api);
  }
}

export async function verifySignedInScreens({
  engineOrigin,
  appOrigin,
  providerVersion,
  accessId,
  accessSecret,
  fetch: fetchPage = fetch,
  pause = setTimeout,
  warn = console.warn,
}: Options) {
  if (!accessId?.trim() || !accessSecret?.trim()) {
    throw new VerificationError("Missing Access credentials for verification session mint");
  }
  const engine = origin(engineOrigin);
  const app = origin(appOrigin);
  const request = requester(fetchPage, pause);
  const mint = `Mint ${MINT}`;
  const minted = await request(
    new URL(MINT, engine),
    mint,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Engine-Job": "agent_verify",
        "CF-Access-Client-Id": accessId,
        "CF-Access-Client-Secret": accessSecret,
      },
      body: JSON.stringify({ partner_slug: "joe", return_to: "/" }),
    },
    { retry: true },
  );
  await expectStatus(minted, mint, 201);
  const { url } = await readObject(minted, mint);
  const target = typeof url === "string" ? URL.parse(url) : null;
  if (target?.origin !== app || target.pathname !== REDEEM || !target.searchParams.get("code")?.trim()) {
    throw new VerificationError(`${mint} invalid redemption target (HTTP 201)`);
  }

  const redeem = `Redeem ${REDEEM}`;
  const redemption = await request(target, redeem, { method: "GET" });
  await expectStatus(redemption, redeem, 302, 303);
  const cookie = sessionCookie(redemption.headers);
  await discard(redemption);
  if (!cookie) throw new VerificationError(`${redeem} missing session cookie (HTTP ${redemption.status})`);

  const signedIn = { method: "GET", headers: { Cookie: cookie } };
  let csrf: string | undefined;
  let verified = false;
  let signedOut = false;
  try {
    if (!appHome(redemption.headers.get("location"), app)) {
      throw new VerificationError(`${redeem} invalid redirect (HTTP ${redemption.status})`);
    }
    const label = `Session ${SESSION}`;
    const session = await request(new URL(SESSION, app), label, signedIn);
    await expectStatus(session, label, 200);
    const { actor, csrf_token, read_only } = await readObject(session, label);
    csrf = nonEmptyString(csrf_token) ? csrf_token : undefined;
    if (
      session.headers.get("x-doctorcre-partner-sign-in") !== "engine" ||
      read_only !== true ||
      !isObject(actor) ||
      !nonEmptyString(actor.slug) ||
      !nonEmptyString(actor.display) ||
      !csrf
    ) {
      throw new VerificationError(`${label} expected an Engine read-only partner session (HTTP 200)`);
    }

    await verifyPartnerReads(request, app, signedIn, providerVersion);
    verified = true;
  } finally {
    const signout = `Sign-out ${SIGNOUT}`;
    try {
      const response = await request(new URL(SIGNOUT, app), signout, {
        method: "POST",
        headers: {
          Cookie: cookie,
          Origin: app,
          "Sec-Fetch-Site": "same-origin",
          ...(csrf ? { "x-carr-csrf": csrf } : {}),
        },
      });
      await expectStatus(response, signout, 303);
      await discard(response);
      signedOut = true;
    } catch (error) {
      if (verified) warn(safeMessage(error));
    }
  }
  return {
    signed_in: true,
    read_only: true,
    screens_checked: SCREENS.length,
    apis_checked: ENGINE_READS.length,
    signed_out: signedOut,
  };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [engineOrigin, appOrigin, providerVersion, ...extra] = process.argv.slice(2);
    if (!engineOrigin || !appOrigin || extra.length) {
      throw new VerificationError(
        "Usage: verify-signed-in-screens.ts <engine-origin> <app-origin> [provider-version-id]",
      );
    }
    const summary = await verifySignedInScreens({
      engineOrigin,
      appOrigin,
      providerVersion: providerVersion ?? "",
      accessId: process.env.AGENT_VERIFY_ACCESS_CLIENT_ID,
      accessSecret: process.env.AGENT_VERIFY_ACCESS_CLIENT_SECRET,
    });
    console.log(JSON.stringify(summary));
  } catch (error) {
    console.error(safeMessage(error));
    process.exitCode = 1;
  }
}
