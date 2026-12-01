import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(new URL('../../server/package.json', import.meta.url));
const { buildSync } = require('esbuild');
const { chromium, expect } = require('@playwright/test');
const entry = fileURLToPath(new URL('../../server/src/core/web/index.ts', import.meta.url));
// Import the full page, not just its reply helper: edition hooks have a circular
// dependency on page rendering and must only be evaluated at render time.
const built = buildSync({ entryPoints: [entry], bundle: true, write: false, platform: 'node', format: 'cjs' }).outputFiles[0].text;
const module = { exports: {} };
vm.runInNewContext(built, { module, exports: module.exports, require, Response, crypto: globalThis.crypto, TextEncoder, TextDecoder, URL, URLSearchParams });
const { inboxPage } = module.exports;
const browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHROMIUM_CHANNEL });
try {
  for (const width of [390, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    const errors = [], requests = [];
    page.on('pageerror', error => errors.push(error.message));
    let unread = false;
    const update = () => ({ id: 'update', kind: 'system', event_type: null, title: 'Team update', body: null, link: null, created_at: '2026-11-30T12:00:00Z', read: !unread });
    const question = { id: 'question', title: 'A question', type: 'question', reply: null, body: 'A synthetic question', read: false, priority: 'normal', created_at: '2026-11-30T12:00:00Z', instance_project: '', instance_source: '', instance_session_id: '', instance_model: '' };
    await page.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url());
      assert.equal(url.origin, 'http://127.0.0.1', 'Fixtures must make no external requests');
      if (request.isNavigationRequest()) {
        return route.fulfill({ contentType: 'text/html', body: await inboxPage([question], { base: '/solo', teamUpdates: [update()] }).text() });
      }
      requests.push(url.pathname);
      if (url.pathname === '/solo/api/messages/question') return route.fulfill({ json: { ok: true, data: { id: 'question', reply: 'Stored winning answer', read: true } } });
      if (url.pathname.startsWith('/solo/api/')) return route.fulfill({ json: { ok: true, data: [] }, headers: { 'X-Unread-Count': '7' } });
      return route.fulfill({ status: 204 });
    });
    await page.goto('http://127.0.0.1/solo/inbox');
    const badge = page.locator('#team-updates-heading .unread-badge');
    await expect(badge).toHaveText('0');
    await expect(badge).toHaveCSS('display', 'none');

    unread = true;
    await page.reload();
    await expect(badge).toHaveText('1');
    await expect(badge).toBeVisible();
    await page.getByRole('button', { name: 'Mark read', exact: true }).click();
    await expect(badge).toHaveText('0');
    await expect(badge).toHaveCSS('display', 'none');
    assert.ok(requests.includes('/solo/api/inbox/update/read'));

    await page.getByLabel('Reply to this question').fill('My typed answer');
    await page.getByRole('button', { name: 'Save reply', exact: true }).click();
    await expect(page.locator('#reply-status-question .saved-reply')).toHaveText('Stored winning answer');
    await expect(page.locator('#reply-question')).toBeHidden();
    await expect(page.locator('#row-question .badge.question')).toHaveText('answered');
    await expect(page.locator('#row-question')).not.toHaveClass(/unread/);
    assert.ok(requests.includes('/solo/api/reply'));
    assert.ok(requests.includes('/solo/api/messages/question'));
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`PASS: ${width}px rendered zero/cleared badges, mounted actions and stored reply`);
  }
} finally {
  await browser.close();
}
