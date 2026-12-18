import { type AppEnv, handleDoctorcreRequest } from "./worker.ts";

// Preview serves synthetic assets and refuses private API requests.
const refused = () =>
  new Response(JSON.stringify({ error: "preview_fixture_only" }), {
    status: 403,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

export default {
  async fetch(request: Request, env: Pick<AppEnv, "ASSETS" | "GIT_SHA" | "CF_VERSION_METADATA">) {
    const response = await handleDoctorcreRequest(request, {
      ASSETS: env.ASSETS,
      GIT_SHA: env.GIT_SHA,
      CF_VERSION_METADATA: env.CF_VERSION_METADATA,
      APP_ENV: "preview",
      PARTNER_APP: {
        fetch: async (request) =>
          new URL(request.url).pathname === "/auth/session" && request.method === "GET" ? new Response("") : refused(),
      },
      WORKSPACE_COMMAND_CENTER_READ_ENABLED: "true",
    });
    // The production shell may contact a local call controller that writes
    // records; a fixture preview must not reach it.
    const headers = new Headers(response.headers);
    const policy = headers.get("content-security-policy");
    if (policy) headers.set("content-security-policy", policy.replace(/connect-src[^;]*/, "connect-src 'self'"));
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  },
};
