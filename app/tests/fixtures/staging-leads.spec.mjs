import { test } from '@playwright/test';
import { routeLeads } from '../../test/leads-browser-fixture.mjs';
import { workspace } from '../../test/leads-workspace-fixture.mjs';

test.use({ baseURL: 'http://localhost' });
test.beforeEach(async ({ page }) => {
  const board = workspace();
  board.leads[0].owner = 'joe';
  await routeLeads(page, { getBoard: () => board });
});

// Run the staging assertions themselves against the real shell and synthetic HTTP adapter.
import '../staging/leads.spec.ts';
