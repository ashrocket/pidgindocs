import { describe, expect, it } from 'vitest';
import { deliveryPage, setupPage, statsPage } from '../core/web/index';
import type { SetupStatus } from '../core/setup/status';

const status: SetupStatus = {
  ready: false,
  currentStep: 'microsoft365',
  microsoft365: { configured: false },
  onedrive: { configured: false },
  commute: { configured: false },
  gchat: { configured: false },
  matrix: { configured: false },
  push: { apns_configured: false, device_count: 0 },
};

describe('Delivery tab permissions', () => {
  it('shows teammates the status without shared credential forms', async () => {
    const html = await deliveryPage(status, { canEdit: false }).text();
    expect(html).toContain('Only a server owner or admin can change shared delivery settings.');
    expect(html).not.toContain('name="client_secret"');
    expect(html).not.toContain('name="openai_api_key"');
  });

  it('allows audio setup before Microsoft 365 and keeps unchecked destinations disabled', async () => {
    const html = await deliveryPage(status, { canEdit: true }).text();
    expect(html).toContain('Configure audio');
    expect(html).toContain('name="openai_api_key"');
    expect(html).toContain('id="teams-fields" hidden');
    expect(html).toContain('name="teams_team_id" placeholder="Microsoft team GUID" data-required="true" disabled');
    expect(html).toContain('function toggleOutputFields(name)');
    expect(html).toContain('data-on-change="toggleTts"');
  });
});

describe('Agents tab', () => {
  it('keeps keys, connected apps and instances inside a mounted workspace', async () => {
    const html = await setupPage({
      base: '/member', showOAuthConnections: true, newKey: '<copy-once>',
      apiKeys: [{ label: '<laptop>', key_prefix: 'prefix', key_hash: '<hash>', created_at: '2026-11-30T12:00:00Z', last_used_at: null }],
    }).text();
    for (const id of ['api-keys', 'connected-apps', 'instances']) expect(html).toContain(`id="${id}"`);
    expect(html).toContain('action="/member/setup/keys"');
    expect(html).toContain('action="/member/setup/keys/revoke"');
    expect(html).toContain('data-on-click="copyKey"');
    expect(html).toContain('data-confirm-submit="Revoke this key?');
    expect(html).not.toMatch(/\son(?:click|change|submit)=/);
    expect(html).toContain('&lt;copy-once&gt;');
    expect(html).toContain('&lt;laptop&gt;');
    expect(html).not.toContain('Invalid Date');
    expect(await setupPage().text()).not.toContain('id="connected-apps"');
  });
});

describe('the settings panel', () => {
  it('has the same heading, tabs and Done link on every tab, with the current tab marked', async () => {
    const stats = { messages_per_day: [], top_projects: [], top_models: [] };
    const pages = [
      [setupPage({ base: '/member' }), '/member/setup'],
      [deliveryPage(status, { base: '/member' }), '/member/setup/delivery'],
      [statsPage(stats, '/member'), '/member/stats'],
    ] as const;
    for (const [page, path] of pages) {
      const html = await page.text();
      expect(html).toContain('<h1>Settings</h1>');
      expect(html).toContain(`<a href="${path}" aria-current="page">`);
      expect(html.match(/aria-current="page"/g)).toHaveLength(1);
      expect(html).toContain('<a class="settings-done" href="/member/workspace">Done</a>');
    }
  });

  it('escapes server messages before placing them in the page', async () => {
    const flash = '<img src=x onerror=alert(1)>';
    for (const page of [setupPage({ error: flash }), deliveryPage(status, { error: flash })]) {
      const html = await page.text();
      expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
      expect(html).not.toContain(flash);
    }
  });
});
