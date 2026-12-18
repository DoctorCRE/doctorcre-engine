type ShareHostEnv = {
  CLIENT_WEBSITE_ORIGIN?: string | undefined;
  CLIENT_PORTAL_ORIGIN?: string | undefined;
  CLIENT_PORTAL?: { websiteRedirect?: (slug: string) => Promise<string | null> } | undefined;
  LEGACY_SHARE?: { fetch: (request: Request) => Promise<Response> | Response } | undefined;
};

function shareResponse(status: number, method: string, location?: string) {
  return new Response(method === "HEAD" || location ? null : "This website isn’t available.", {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "Content-Type": "text/plain; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      ...(location && { Location: location }),
    },
  });
}

// An unbound service fails like an unreachable one.
function unbound(): never {
  throw new TypeError("The share host has no service binding.");
}

function websiteRedirect({ CLIENT_PORTAL: portal }: ShareHostEnv, slug: string) {
  return portal?.websiteRedirect ? portal.websiteRedirect(slug) : unbound();
}

export async function handleShareHost(request: Request, env: ShareHostEnv) {
  const share = URL.parse(env.CLIENT_WEBSITE_ORIGIN ?? "");
  const url = new URL(request.url);
  if (!share || url.hostname !== share.hostname) return null;
  if (url.origin !== share.origin) return shareResponse(404, request.method);

  try {
    const segments = url.pathname.split("/").map(decodeURIComponent);
    const slugSegment = segments[1] === "website-assets" ? segments[2] : segments[1];
    const slug = slugSegment ?? "";
    if (slug && !/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug)) return shareResponse(404, request.method);
    const destination = slug ? await websiteRedirect(env, slug) : null;
    if (destination === null) {
      const legacy = env.LEGACY_SHARE ?? unbound();
      return await legacy.fetch(new Request(request, { redirect: "manual" }));
    }

    const bookmark = segments.length === 2 || (segments.length === 3 && segments[2] === "");
    const readable = request.method === "GET" || request.method === "HEAD";
    const path = /^\/w\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
    if (!bookmark || !readable || !path.test(destination)) return shareResponse(404, request.method);
    const portalOrigin = URL.parse(env.CLIENT_PORTAL_ORIGIN ?? "");
    if (portalOrigin?.protocol !== "https:" || portalOrigin.href !== `${portalOrigin.origin}/`)
      return shareResponse(503, request.method);
    return shareResponse(303, request.method, new URL(destination, portalOrigin).href);
  } catch {
    return shareResponse(503, request.method);
  }
}
