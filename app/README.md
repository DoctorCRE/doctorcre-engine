# DoctorCRE App

Run these commands from `app/` using the Node version in [`.node-version`](../.node-version). The local server uses made-up fixture data. See [the system docs](../docs/system.md) for record ownership.

```sh
npm ci
node_modules/.bin/playwright install chromium webkit
npm run check
npm run build
npm run serve
```

## Browser journeys

After building, run the local signed-in fixture with `node_modules/.bin/playwright test --project=live`. Run the desktop and phone journeys with `npx e2e run` and the targeted regressions with `npm run test:regressions`.

Use [the sign-in rehearsal](../docs/sign-in.md#rehearsal-records-on-staging) for the signed-in staging smoke. Keep approved storage state outside the checkout and capture no session details.

## App releases

Use the App release and deploy commands in [package.json](package.json). Verify the exact candidate source at `/app-release`. For changes shared with the Engine, check the supported old and new pairing before release. [App and Engine releases](../docs/system.md#releasing-the-app-and-engine)

For `npm run privacy:check`, use the private corpus at `~/.config/doctorcre-app/private-name-hashes.json` or set `DOCTORCRE_PRIVACY_CORPUS_FILE`. Keep the corpus outside the public repository.
