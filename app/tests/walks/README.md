# Partner walks

These Playwright tests use the production App. Work from `app/`. Sign in using the dedicated setup project, then reuse that session without opening setup again.

```sh
npx playwright test --config tests/walks/playwright.config.ts --project=setup --headed
npx playwright test --config tests/walks/playwright.config.ts --project=walks --no-deps
```

Use designated test records for all writes. Each mutation walk owns its numbered test record and requires an independently verified target. A missing prerequisite or inaccessible independent receipt leaves a skip. A partial walk proves only the steps it completed. See [the walk inventory](walks.json).

Keep the saved session outside Git. Leave screenshots, traces, video and verbose debugging off for production. The privacy fixture checks browser requests and strips private failure details. Sign-out can revoke the shared server session, so it requires a separately designated session.
