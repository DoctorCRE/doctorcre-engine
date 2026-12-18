import { reportAppFailure } from "./ui/failure-report.ts";

// Claude connects through the app origin; the engine makes every OAuth and consent decision.
// Each route forwards only the proofs its engine endpoint reads.
const SESSION_COOKIE = "__Host-doctorcre_session";
const BINDING_COOKIE = "__Host-doctorcre_claude";

const discovery = { cookies: [], headers: [] } as const;
const oauth = { cookies: [], headers: ["authorization"] } as const;
const browser = { cookies: [SESSION_COOKIE, BINDING_COOKIE], headers: [] } as const;
const session = { cookies: [SESSION_COOKIE], headers: [] } as const;

export type ClaudeRoute = { readonly path: RegExp } & (
  | ({ readonly kind: "discovery" } & typeof discovery)
  | ({ readonly kind: "oauth" } & typeof oauth)
  | ({ readonly kind: "browser" | "consent" } & typeof browser)
  | ({ readonly kind: "connections" | "disconnect" } & typeof session)
  | ({ readonly kind: "review"; readonly methods: readonly ["GET", "HEAD"] } & typeof session)
  | ({ readonly kind: "review-api"; readonly methods: readonly ["GET"] } & typeof session)
  | ({ readonly kind: "decision"; readonly methods: readonly ["POST"] } & typeof session)
);

const ROUTES: readonly ClaudeRoute[] = [
  { path: /^\/\.well-known\/oauth-authorization-server$/, kind: "discovery", ...discovery },
  { path: /^\/auth\/oauth2\/authorize$/, kind: "browser", ...browser },
  { path: /^\/claude\/resume\/[^/]+$/, kind: "browser", ...browser },
  { path: /^\/claude\/consent\/[^/]+$/, kind: "consent", ...browser },
  { path: /^\/claude\/review\/[^/]+$/, kind: "review", methods: ["GET", "HEAD"], ...session },
  { path: /^\/api\/engine\/claude\/review\/[^/]+$/, kind: "review-api", methods: ["GET"], ...session },
  { path: /^\/api\/engine\/claude\/decision$/, kind: "decision", methods: ["POST"], ...session },
  { path: /^\/auth\/oauth2\/(?:token|revoke)$/, kind: "oauth", ...oauth },
  { path: /^\/auth\/claude-connections$/, kind: "connections", ...session },
  { path: /^\/auth\/claude-connections\/[^/]+\/revoke$/, kind: "disconnect", ...session },
];

export function claudeRoute(pathname: string): ClaudeRoute | null {
  return ROUTES.find(({ path }) => path.test(pathname)) ?? null;
}

type ClaudePolicy =
  | { kind: "method-not-allowed"; allow: string }
  | { kind: "review" }
  | { kind: "forbidden" }
  | { kind: "consent-page" }
  | { kind: "browser" | "forward" | "disconnect"; route: ClaudeRoute };

export function claudePolicy(route: ClaudeRoute, request: Request, url: URL): ClaudePolicy {
  if ("methods" in route && !route.methods.some((method) => method === request.method)) {
    return { kind: "method-not-allowed", allow: route.methods.join(", ") };
  }
  switch (route.kind) {
    case "review":
      return { kind: "review" };
    case "decision":
      return hasClaudeWriteProof(request, url) ? { kind: "forward", route } : { kind: "forbidden" };
    case "consent":
      if (
        (request.method === "GET" || request.method === "HEAD") &&
        request.headers.get("accept") !== "application/json"
      ) {
        return url.search ? { kind: "browser", route } : { kind: "consent-page" };
      }
      return { kind: "forward", route };
    case "browser":
    case "disconnect":
      return { kind: route.kind, route };
    case "discovery":
    case "oauth":
    case "connections":
    case "review-api":
      return { kind: "forward", route };
  }
}

export function claudeCookieHeader(cookieHeader: string | null, allowed: readonly string[]): string | null {
  if (!cookieHeader || !allowed.length) return null;
  const kept = cookieHeader
    .split(";")
    .map((part) => part.trim())
    .filter((part) => allowed.some((name) => part.startsWith(`${name}=`)));
  return kept.length ? kept.join("; ") : null;
}

export function isSameOriginRedirect(response: Response, requestUrl: URL): boolean {
  const location = response.headers.get("location");
  if (!location) return false;
  const target = URL.parse(location, requestUrl.origin);
  return Boolean(target && target.origin === requestUrl.origin);
}

export function hasClaudeWriteProof(request: Request, requestUrl: URL): boolean {
  return (
    request.headers.get("origin") === requestUrl.origin &&
    request.headers.get("sec-fetch-site") === "same-origin" &&
    Boolean(request.headers.get("x-carr-csrf")?.trim())
  );
}

// workerd gives body-less POSTs with Content-Length: 0 a non-null empty ReadableStream.
export async function hasRequestBody(request: Request): Promise<boolean> {
  if (!request.body) return false;
  const reader = request.body.getReader();
  try {
    // eslint-disable-next-line no-restricted-syntax -- Cap empty-body stream reads at eight chunks and cancel on first byte.
    for (let reads = 0; reads < 8; reads += 1) {
      const { done, value } = await reader.read();
      if (done) return false;
      if (value.byteLength > 0) break;
    }
    await reader
      .cancel()
      .catch((error: unknown) => reportAppFailure("Could not cancel the Claude request body.", error));
    return true;
  } finally {
    reader.releaseLock();
  }
}
