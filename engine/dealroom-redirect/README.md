# Keep old Deal Room bookmarks working

The `doctorcre-dealroom-redirect` Worker sends approved `GET` and `HEAD` bookmarks to the App's `/deals` page with a `302`. It drops the incoming query string. Other requests receive `404`. Both responses carry `Cache-Control: no-store`.

## Test locally

From the repo root, install dependencies, run the unit tests, and start Wrangler's local server.

```sh
npm ci
node --test engine/dealroom-redirect/worker.test.ts
./node_modules/.bin/wrangler dev --config engine/dealroom-redirect/wrangler.jsonc
```

Run these requests in a second terminal. The first three should return `302` with `Location: https://app.doctorcre.com/deals`. The others should return `404`. Check `Cache-Control: no-store` on each response.

```sh
base=http://localhost:8787
curl -sS -D - -o /dev/null "$base/"
curl -sS -D - -o /dev/null "$base/workspace.html?foo=bar"
curl -sSI "$base/auth/reauth"
curl -sS -D - -o /dev/null "$base/api/deals"
curl -sS -D - -o /dev/null "$base/assets/app.js"
curl -sS -D - -o /dev/null "$base/nonexistent"
curl -sS -D - -o /dev/null -X POST "$base/deals"
```

## Deploy and move the custom domain in Wave 4

1. Deploy the reviewed commit with `./node_modules/.bin/wrangler deploy --config engine/dealroom-redirect/wrangler.jsonc`. The checked-in config has no public endpoint. `PRIMARY_ORIGIN` is the App origin and defaults to `https://app.doctorcre.com`.
2. Record the existing custom domain association and the serving `carr-mcp` version in the private rollback record. During Wave 4, open **Settings → Domains & Routes** in the Cloudflare dashboard. Remove `dealroom.doctorcre.com` from `carr-mcp` and add it as a Custom Domain on `doctorcre-dealroom-redirect`. [Cloudflare Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/)
3. Repeat the smoke tests with `base=https://dealroom.doctorcre.com` before retiring the previous Worker. If any response differs, restore the custom domain to the recorded Worker and version.
