// Exercise the artifact frame, the attributes runtime and the media bar in Chromium with synthetic responses.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const { randomUUID } = require('node:crypto');
const req = createRequire(path.resolve(__dirname, '../../server/package.json'));
const { buildSync } = req('esbuild');
const { chromium, expect } = req('@playwright/test');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'artifact-attributes-'));
const ORIGIN = 'https://frame.test';
const FIXTURE = `<h1 id="top">Guide</h1>
<video id="vid" data-pidgin-autoplay muted></video>
<div style="height:1500px"></div>
<h2 id="s1">One</h2><audio id="c1" data-pidgin-autoplay="scroll"></audio><div style="height:1200px"></div>
<h2 id="s2">Two</h2><audio id="c2" data-pidgin-autoplay="scroll"></audio><div style="height:1200px"></div>
<h2 id="s3">Three</h2><audio id="c3" data-pidgin-autoplay="scroll"></audio>
<p><button id="listen" data-pidgin-on="clicked:play(#c3)">Listen</button>
<button id="ask" data-pidgin-on="clicked:ask(explain)" data-pidgin-target="#answer">Ask</button></p>
<p id="answer">old</p>
<p><a id="out" href="https://frame.test/elsewhere">out</a> <a id="js" href="javascript:void(0)">js</a> <a id="frag" href="#top">top</a></p>
<div style="height:2000px"></div>`;

// Real media needs codecs and a real autoplay policy, so the stub replaces both. Under the
// 'gesture' policy a frame may play only after its own trusted pointer event, which models a
// browser that does not pass the shell's activation into the frame.
const MEDIA_STUB = (policy) => {
  window.__gesture = false;
  window.addEventListener('pointerdown', function (e) { if (e.isTrusted) window.__gesture = true; }, true);
  const proto = HTMLMediaElement.prototype;
  Object.defineProperty(proto, 'paused', { configurable: true, get() { return this.__playing !== true; } });
  Object.defineProperty(proto, 'ended', { configurable: true, get() { return this.__ended === true; } });
  proto.play = function () {
    if (policy === 'gesture' && window.__gesture !== true) {
      return Promise.reject(new DOMException('needs a gesture', 'NotAllowedError'));
    }
    if (policy === 'refuse-first' && window.__refused !== true) {
      window.__refused = true;
      return Promise.reject(new DOMException('first play refused', 'NotAllowedError'));
    }
    if (this.__playing !== true) { this.__playing = true; window.__plays = (window.__plays || 0) + 1; this.__ended = false; this.dispatchEvent(new Event('play')); }
    return Promise.resolve();
  };
  proto.pause = function () {
    if (this.__playing === true) { this.__playing = false; this.dispatchEvent(new Event('pause')); }
  };
};

function build(name, entry) {
  buildSync({ entryPoints: [path.resolve(__dirname, '../../server/src/core/artifacts', entry)], bundle: true,
    platform: 'node', format: 'cjs', outfile: path.join(scratch, name + '.cjs') });
  return req(path.join(scratch, name + '.cjs'));
}

async function openContext(browser, mod, { policy, signedIn, cookie, state, getDelayMs = 0, fixture = FIXTURE }) {
  const context = await browser.newContext({ viewport: { width: 900, height: 700 } });
  await context.addInitScript(MEDIA_STUB, policy);
  if (cookie) await context.addCookies([cookie]);
  const seen = { framedCookie: false };
  await context.route(`${ORIGIN}/**`, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const json = data => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, data }) });
    if (url.pathname === '/a/art-1' && !url.searchParams.has('frame')) {
      return route.fulfill({
        status: 200,
        contentType: 'text/html',
        headers: { 'Content-Security-Policy': mod.frame.artifactFrameCsp('n1', ORIGIN, '') },
        body: mod.frame.artifactFramePage({ base: '', origin: ORIGIN, artifactId: 'art-1', version: 1, title: 'Guide',
          favicon: '📄', language: 'en', scriptNonce: 'n1', bridgeNonce: state.nonce, barHtml: '<nav id="bar">bar</nav>',
          barStyle: '', preferences: { defaults: { 'autoplay.disabled': false }, frameNames: ['autoplay.disabled'] },
          storagePrefix: 'pidgin' }),
      });
    }
    if (url.pathname === '/a/art-1') {
      const headers = await request.allHeaders();
      seen.framedCookie = /(^|;\s*)session=abc(;|$)/.test(headers.cookie || '');
      return route.fulfill({
        status: 200,
        contentType: 'text/html',
        headers: { 'Content-Security-Policy': mod.render.artifactCsp(false, ORIGIN, ORIGIN, 'art-1', true) },
        body: mod.render.wrapArtifactHtml({ content: fixture, title: 'Guide', favicon: '📄', artifactId: 'art-1',
          sourceKind: 'html', hasCapabilities: false, base: '',
          attributes: { version: 1, frame: { nonce: url.searchParams.get('frame'), parentOrigin: ORIGIN } } }),
      });
    }
    if (url.pathname === '/a/assets/attributes.js') {
      return route.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' },
        body: mod.attributes.attributesRuntimeScript() });
    }
    if (url.pathname === '/api/viewer/preferences' && request.method() === 'GET') {
      if (getDelayMs > 0) await new Promise(r => setTimeout(r, getDelayMs));
      state.gets++;
      return json({ signed_in: state.signedIn, preferences: state.serverPrefs });
    }
    if (url.pathname === '/api/viewer/preferences' && request.method() === 'PUT') {
      const body = request.postDataJSON();
      state.puts.push(body);
      Object.assign(state.serverPrefs, body.preferences);
      return json({ signed_in: true, preferences: state.serverPrefs });
    }
    if (url.pathname === '/elsewhere') {
      return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>elsewhere</title>' });
    }
    return route.fulfill({ status: 404, body: '' });
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  return { context, page, errors, seen };
}

function newState(extra) {
  return { nonce: randomUUID(), signedIn: false, serverPrefs: { 'autoplay.disabled': false }, puts: [], gets: 0, ...extra };
}

async function inner(page) {
  let found = null;
  await expect.poll(() => {
    found = page.frames().find(f => f.url().includes('frame='));
    return Boolean(found);
  }, { timeout: 5000 }).toBe(true);
  return found;
}

const playing = (frame, id) => frame.evaluate(id => !document.getElementById(id).paused, id);

const VIS_FIXTURE = `<h1 id="top">Visible</h1>
<video id="vis" data-pidgin-autoplay="visible" controls style="position:absolute;top:100px;left:1000px;width:400px;height:200px"></video>`;

const SESSION = { name: 'session', value: 'abc', domain: 'frame.test', path: '/', secure: true, httpOnly: true, sameSite: 'Lax' };

async function scenarioSignedIn(browser, mod) {
  const state = newState({ signedIn: true });
  const { context, page, errors, seen } = await openContext(browser, mod, { policy: 'allow', cookie: SESSION, state });
  try {
    await page.goto(`${ORIGIN}/a/art-1`);
    await expect(page.locator('#media-bar')).toBeVisible();
    await expect(page.locator('#media-toggle')).toHaveText('Pause');
    const frame = await inner(page);
    await expect.poll(() => playing(frame, 'vid')).toBe(true);
    await expect.poll(() => seen.framedCookie).toBe(true);
    assert.equal(await frame.evaluate(() => self.origin), 'null');
    assert.equal(await frame.evaluate(() => (() => { try { localStorage.getItem('x'); return 'ok'; } catch (e) { return e.name; } })()), 'SecurityError');

    await frame.evaluate(() => document.getElementById('s2').scrollIntoView());
    await expect.poll(() => playing(frame, 'c2')).toBe(true);
    assert.equal(await playing(frame, 'vid'), false);
    assert.equal(await playing(frame, 'c1'), false);
    await expect(page.locator('#media-status')).toHaveText('Section 2 of 3');

    await page.locator('#media-toggle').click();
    await expect.poll(() => playing(frame, 'c2')).toBe(false);
    await expect(page.locator('#media-toggle')).toHaveText('Play');
    await page.locator('#media-toggle').click();
    await expect.poll(() => playing(frame, 'c2')).toBe(true);
    await expect(page.locator('#media-toggle')).toHaveText('Pause');

    const config = JSON.parse(await page.locator('#artifact-frame-config').textContent());
    const nonce = await frame.evaluate(() => document.querySelector('script[data-bridge-nonce]').dataset.bridgeNonce);
    const forged = [
      () => frame.evaluate(() => parent.postMessage({ channel: 'artifact-bridge', v: 1, nonce: 'wrong', type: 'media.state', playables: 0, playing: false, blocked: false, section: null }, '*')),
      () => page.evaluate(cfg => window.postMessage({ channel: cfg.channel, v: cfg.v, nonce: cfg.nonce, type: 'media.state', playables: 0, playing: false, blocked: false, section: null }, '*'), config),
      () => frame.evaluate(nonce => parent.postMessage({ channel: 'artifact-bridge', v: 1, nonce, type: 'prefs', prefs: { 'autoplay.disabled': true } }, '*'), nonce),
      () => frame.evaluate(nonce => parent.postMessage({ channel: 'artifact-bridge', v: 1, nonce, type: 'media.state', playables: -1, playing: 'yes', blocked: false, section: null }, '*'), nonce),
    ];
    for (const send of forged) {
      await send();
      await page.waitForTimeout(400);
      await expect(page.locator('#media-bar')).toBeVisible();
      await expect(page.locator('#autoplay-disabled')).not.toBeChecked();
      assert.deepEqual(state.puts, []);
    }

    await page.locator('#autoplay-disabled').check();
    await expect.poll(() => state.puts.length).toBe(1);
    assert.deepEqual(state.puts[0], { preferences: { 'autoplay.disabled': true } });
    assert.equal(await page.evaluate(() => localStorage.getItem('pidgin.autoplay.disabled')), 'true');
    assert.equal(await playing(frame, 'c2'), true);

    await frame.evaluate(() => document.getElementById('s3').scrollIntoView());
    await page.waitForTimeout(400);
    assert.equal(await playing(frame, 'c3'), false);

    await frame.locator('#listen').click();
    await expect.poll(() => playing(frame, 'c3')).toBe(true);
    await expect.poll(() => playing(frame, 'c2')).toBe(false);

    await frame.locator('#ask').click();
    await expect(frame.locator('#ask')).toHaveAttribute('data-pidgin-state', 'error');
    await expect.poll(() => frame.evaluate(() => document.getElementById('answer').textContent.trim())).toBe('');

    await page.locator('#autoplay-disabled').uncheck();
    await expect.poll(() => state.puts.length).toBe(2);
    assert.equal(state.puts[1].preferences['autoplay.disabled'], false);

    state.serverPrefs = { 'autoplay.disabled': true };
    await page.reload();
    await expect(page.locator('#media-bar')).toBeVisible();
    await expect(page.locator('#autoplay-disabled')).toBeChecked();
    const reloaded = await inner(page);
    await page.waitForTimeout(600);
    assert.equal(await playing(reloaded, 'vid'), false);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

async function scenarioGesture(browser, mod) {
  const state = newState();
  const { context, page, errors } = await openContext(browser, mod, { policy: 'gesture', state });
  try {
    await page.goto(`${ORIGIN}/a/art-1`);
    await expect(page.locator('#media-bar')).toBeVisible();
    await expect(page.locator('#media-toggle')).toHaveText('Play');
    await expect(page.locator('#media-status')).toContainText('Sound is waiting');
    let frame = await inner(page);
    await page.waitForTimeout(400);
    assert.equal(await playing(frame, 'vid'), false);

    await page.locator('#media-toggle').click();
    await page.waitForTimeout(400);
    assert.equal(await playing(frame, 'vid'), false);

    await frame.locator('#top').click();
    await expect.poll(() => playing(frame, 'vid')).toBe(true);
    await expect(page.locator('#media-toggle')).toHaveText('Pause');
    await expect(page.locator('#media-status')).not.toContainText('Sound is waiting');

    await page.locator('#autoplay-disabled').check();
    await page.waitForTimeout(400);
    assert.deepEqual(state.puts, []);
    assert.equal(await page.evaluate(() => localStorage.getItem('pidgin.autoplay.disabled')), 'true');

    await page.reload();
    await expect(page.locator('#media-bar')).toBeVisible();
    await expect(page.locator('#autoplay-disabled')).toBeChecked();
    frame = await inner(page);
    await page.waitForTimeout(600);
    assert.equal(await playing(frame, 'vid'), false);
    await expect(page.locator('#media-status')).not.toContainText('Sound is waiting');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

async function scenarioLeave(browser, mod) {
  const state = newState({ signedIn: true });
  const { context, page, errors } = await openContext(browser, mod, { policy: 'allow', cookie: SESSION, state });
  try {
    await page.goto(`${ORIGIN}/a/art-1`);
    await expect(page.locator('#media-bar')).toBeVisible();
    const frame = await inner(page);
    await frame.evaluate(() => document.getElementById('out').scrollIntoView());
    const opened = context.waitForEvent('page');
    await frame.locator('#out').click();
    const tab = await opened;
    await tab.waitForLoadState();
    assert.equal(tab.url(), `${ORIGIN}/elsewhere`);
    assert.equal(page.url(), `${ORIGIN}/a/art-1`);
    const before = context.pages().length;
    await frame.locator('#js').click();
    await frame.locator('#frag').click();
    await page.waitForTimeout(400);
    assert.equal(context.pages().length, before);
    assert.equal(page.url(), `${ORIGIN}/a/art-1`);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

// The shell opens only validated links from its own frame. Other sources and other schemes open nothing.
async function scenarioShellRefuses(browser, mod) {
  const state = newState();
  const { context, page, errors } = await openContext(browser, mod, { policy: 'allow', state });
  try {
    await page.goto(`${ORIGIN}/a/art-1`);
    const frame = await inner(page);
    await expect(page.locator('#media-bar')).toBeVisible();
    const before = context.pages().length;
    const long = 'https://frame.test/' + 'a'.repeat(2100);
    for (const href of ['javascript:alert(1)', 'data:text/html,hi', long]) {
      await frame.evaluate(href => parent.postMessage({ channel: 'artifact-bridge', v: 1, nonce: document.querySelector('script[data-bridge-nonce]').dataset.bridgeNonce, type: 'open-link', href }, '*'), href);
    }
    const config = JSON.parse(await page.locator('#artifact-frame-config').textContent());
    await page.evaluate(cfg => window.postMessage({ channel: cfg.channel, v: cfg.v, nonce: cfg.nonce, type: 'open-link', href: 'https://frame.test/elsewhere' }, '*'), config);
    await page.waitForTimeout(600);
    assert.equal(context.pages().length, before);
    assert.equal(page.url(), `${ORIGIN}/a/art-1`);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

async function scenarioDirect(browser, mod) {
  const state = newState({ signedIn: true });
  const { context, page, errors } = await openContext(browser, mod, { policy: 'allow', cookie: SESSION, state });
  try {
    await page.goto(`${ORIGIN}/a/art-1?frame=${randomUUID()}&v=1`);
    assert.equal(await page.evaluate(() => self.origin), 'null');
    await expect.poll(() => page.evaluate(() => !document.getElementById('vid').paused)).toBe(true);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

async function scenarioStoredPrefFirst(browser, mod, getDelayMs) {
  const state = newState({ signedIn: true, serverPrefs: { 'autoplay.disabled': true } });
  const { context, page, errors } = await openContext(browser, mod, { policy: 'allow', cookie: SESSION, state, getDelayMs });
  try {
    await page.goto(`${ORIGIN}/a/art-1`);
    await expect(page.locator('#autoplay-disabled')).toBeChecked({ timeout: 6000 });
    await expect(page.locator('#media-bar')).toBeVisible();
    await page.waitForTimeout(600);
    const frame = await inner(page);
    assert.equal(await frame.evaluate(() => window.__plays || 0), 0);
    assert.equal(await playing(frame, 'vid'), false);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

// A viewer-side play that succeeds must clear the blocked state a refused autoplay left behind.
async function scenarioRefusedThenPlay(browser, mod) {
  const state = newState();
  const { context, page, errors } = await openContext(browser, mod, { policy: 'refuse-first', state });
  try {
    await page.goto(`${ORIGIN}/a/art-1`);
    await expect(page.locator('#media-status')).toContainText('Sound is waiting');
    const frame = await inner(page);
    assert.equal(await playing(frame, 'vid'), false);
    await page.locator('#media-toggle').click();
    await expect.poll(() => playing(frame, 'vid')).toBe(true);
    await expect(page.locator('#media-status')).not.toContainText('Sound is waiting');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

// Only the position on both axes counts: an element entirely right of the frame does not start.
async function scenarioVisibleShare(browser, mod) {
  const state = newState();
  const { context, page, errors } = await openContext(browser, mod, { policy: 'allow', state, fixture: VIS_FIXTURE });
  try {
    await page.goto(`${ORIGIN}/a/art-1`);
    const frame = await inner(page);
    await page.waitForTimeout(800);
    assert.equal(await playing(frame, 'vid'), false);
    await frame.evaluate(() => {
      document.getElementById('vis').style.left = '700px';
      window.dispatchEvent(new Event('resize'));
    });
    await expect.poll(() => playing(frame, 'vis')).toBe(true);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

// A preference answer that arrives after the viewer ticked the box must not undo the tick.
async function scenarioLatePreference(browser, mod) {
  const state = newState({ signedIn: true, serverPrefs: { 'autoplay.disabled': false } });
  const { context, page, errors } = await openContext(browser, mod, { policy: 'allow', cookie: SESSION, state, getDelayMs: 5000 });
  try {
    await page.goto(`${ORIGIN}/a/art-1`);
    await expect(page.locator('#media-bar')).toBeVisible({ timeout: 8000 });
    await page.locator('#autoplay-disabled').check();
    await expect.poll(() => state.gets, { timeout: 8000 }).toBe(1);
    await page.waitForTimeout(300);
    await expect(page.locator('#autoplay-disabled')).toBeChecked();
    assert.equal(await page.evaluate(() => localStorage.getItem('pidgin.autoplay.disabled')), 'true');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

async function scenarioPlaySection(browser, mod) {
  const state = newState();
  const { context, page, errors } = await openContext(browser, mod, { policy: 'gesture', state });
  try {
    await page.goto(`${ORIGIN}/a/art-1`);
    await expect(page.locator('#media-status')).toContainText('Sound is waiting');
    const frame = await inner(page);
    await frame.evaluate(() => document.getElementById('s3').scrollIntoView());
    await page.waitForTimeout(300);
    await page.locator('#media-toggle').click();
    await page.waitForTimeout(300);
    await frame.locator('#s3').click();
    await expect.poll(() => playing(frame, 'c3')).toBe(true);
    assert.equal(await playing(frame, 'vid'), false);
    assert.equal(await playing(frame, 'c1'), false);
    assert.equal(await playing(frame, 'c2'), false);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

(async () => {
  const mod = {
    frame: build('frame', 'frame.ts'),
    render: build('render', 'render.ts'),
    attributes: build('attributes-runtime', 'attributes-runtime.ts'),
  };
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || undefined, args: ['--no-sandbox'] });
  try {
    await scenarioSignedIn(browser, mod);
    console.log('PASS signed in, sound allowed');
    await scenarioGesture(browser, mod);
    console.log('PASS not signed in, sound needs a gesture');
    await scenarioLeave(browser, mod);
    console.log('PASS link opens in a new tab and the Duva tab stays put');
    await scenarioShellRefuses(browser, mod);
    console.log('PASS shell opens only validated links from the frame');
    await scenarioDirect(browser, mod);
    console.log('PASS framed URL opened directly');
    await scenarioStoredPrefFirst(browser, mod, 300);
    console.log('PASS stored preference arrives before any sound');
    await scenarioStoredPrefFirst(browser, mod, 2500);
    console.log('PASS stored preference arrives late, still no sound');
    await scenarioPlaySection(browser, mod);
    console.log('PASS Play starts the section the reader is at');
    await scenarioRefusedThenPlay(browser, mod);
    console.log('PASS a viewer play clears a refused autoplay');
    await scenarioVisibleShare(browser, mod);
    console.log('PASS visibility counts both axes');
    await scenarioLatePreference(browser, mod);
    console.log('PASS a late preference answer does not undo the viewer');
  } finally {
    await browser.close();
  }
  console.log('artifact attributes browser checks passed');
})().catch(error => { console.error(error); process.exitCode = 1; })
  .finally(() => fs.rmSync(scratch, { recursive: true, force: true }));
