import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

function addJitter(delay, random) {
  return delay * (0.5 + random() * 0.5);
}

function retryAfterMs(header) {
  if (!header) return 0;
  return /^\d+$/.test(header) ? Number(header) * 1000 : Math.max(0, Date.parse(header) - Date.now()) || 0;
}

async function readRelease(url, fetchRelease, headers) {
  let status;
  let retryAfter = 0;
  try {
    const response = await fetchRelease(url, {
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
      headers,
      redirect: 'manual',
    });
    status = response.status;
    if (response.ok) return { status, release: await response.json(), retryAfter };
    retryAfter = retryAfterMs(response.headers.get('retry-after'));
    await response.body?.cancel();
  } catch (error) {
    return { status, retryAfter, error };
  }
  return { status, retryAfter };
}

export async function verifyAppRelease(url, sourceCommit, environment, {
  fetchRelease = fetch, pause = setTimeout, random = Math.random, headers, providerVersion,
} = {}) {
  if (!/^[0-9a-f]{40}$/.test(sourceCommit) || !['staging', 'production'].includes(environment)) {
    throw new Error('release verification requires a full source SHA and staging or production environment');
  }
  const staging = environment === 'staging';
  let cause;
  for (let attempt = 0; attempt < 12; attempt++) {
    const { status, release, retryAfter, error } = await readRelease(url, fetchRelease, headers);
    cause = error;
    if (staging && [301, 302, 303, 307, 308, 401, 403].includes(status)) throw new Error('Access refused the probe');
    if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
      throw new Error(`Release endpoint refused the probe (HTTP ${status})`);
    }
    if (release?.service === 'doctorcre-app' && release.source_commit === sourceCommit && release.environment === environment &&
        (providerVersion === undefined || release.provider_version_id === providerVersion)) {
      return Object.fromEntries(['source_commit', 'environment', 'provider_version_id'].map(key => [key, release[key]]));
    }
    if (attempt === 11) break;
    if (retryAfter > 15_000) throw new Error('Release endpoint asked to retry beyond the verification window');
    const delay = Math.max(retryAfter, addJitter(Math.min(8_000, 1000 * 2 ** attempt), random));
    await pause(delay);
  }
  throw new Error(`release endpoint did not serve the expected ${environment} source ${sourceCommit} after 12 reads`, { cause });
}

export async function verifyAppPages(base, { headers, environment, fetchPage = fetch }) {
  const get = target => fetchPage(target, {
    headers, redirect: 'manual', credentials: 'omit', signal: AbortSignal.timeout(20_000),
  });
  const status = await get(new URL('/status', base));
  assert.equal(status.status, 200, 'App /status');
  assert.match(status.headers.get('content-type') || '', /text\/html/);
  const pages = environment === 'production' ? ['/deals', '/leads', '/invoices', '/relationships', '/doc-chats'] : ['/deals'];
  for (const page of pages) {
    let target = new URL(page, base);
    const visited = new Set();
    while (target.pathname !== '/auth/login') {
      assert.ok(visited.size < 10 && !visited.has(target.href), `${page}: redirect loop or limit`);
      visited.add(target.href);
      const response = await get(target);
      assert.ok(!response.headers.has('cf-mitigated'), `${page}: Cloudflare challenge`);
      assert.ok([301, 302, 303, 307, 308].includes(response.status), `${page}: expected sign-in redirect, HTTP ${response.status}`);
      const location = response.headers.get('location');
      assert.ok(location, `${page}: missing redirect location`);
      target = new URL(location, target);
      assert.equal(target.origin, new URL(base).origin);
      assert.equal(target.username, '');
      assert.equal(target.password, '');
      assert.equal(target.hash, '');
    }
    assert.equal(target.searchParams.get('return_to'), page);
    if (environment === 'staging') {
      const session = await get(new URL('/auth/session', base));
      assert.equal(session.status, 401, 'Staging Engine session');
      assert.equal(session.headers.get('x-doctorcre-partner-sign-in'), 'engine');
      assert.equal((await session.json()).state, 'sign_in_required');
    }
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [url, sourceCommit, environment, providerVersion, pages, extra] = process.argv.slice(2);
    if (!url || !sourceCommit || !environment || extra || (pages !== undefined && pages !== '--pages') ||
        (providerVersion !== undefined && !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(providerVersion))) {
      throw new Error('usage: verify-app-release.mjs <release-url> <source-sha> <environment> [version-id [--pages]]');
    }
    const staging = environment === 'staging';
    const headers = { 'x-doctorcre-release-reader': '1' };
    if (staging) {
      const accessHeaders = {
        E2E_STAGING_ACCESS_CLIENT_ID: 'CF-Access-Client-Id',
        E2E_STAGING_ACCESS_CLIENT_SECRET: 'CF-Access-Client-Secret',
      };
      const missing = Object.keys(accessHeaders).filter(name => !process.env[name]?.trim());
      if (missing.length) throw new Error(`Missing staging Access credentials: ${missing.join(', ')}`);
      for (const [name, header] of Object.entries(accessHeaders)) headers[header] = process.env[name];
    }
    const release = await verifyAppRelease(url, sourceCommit, environment, { headers, providerVersion });
    if (pages) await verifyAppPages(url, { headers, environment });
    console.log(JSON.stringify(staging ? { source_commit: sourceCommit, environment } : release));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
