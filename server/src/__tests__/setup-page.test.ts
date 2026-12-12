import { describe, expect, it } from 'vitest';
import { setupPage } from '../core/web/index';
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

describe('setup page permissions and independent connections', () => {
  it('shows teammates status and personal keys without shared credential forms', async () => {
    const html = await setupPage(status, { canEdit: false }).text();
    expect(html).toContain('Only a server owner or admin can change shared delivery settings.');
    expect(html).toContain('Generate API key');
    expect(html).not.toContain('name="client_secret"');
    expect(html).not.toContain('name="openai_api_key"');
  });

  it('allows audio setup before Microsoft 365 and keeps unchecked destinations disabled', async () => {
    const html = await setupPage(status, { canEdit: true }).text();
    expect(html).toContain('Configure audio');
    expect(html).toContain('name="openai_api_key"');
    expect(html).toContain('id="teams-fields" hidden');
    expect(html).toContain('name="teams_team_id" placeholder="Microsoft team GUID" data-required="true" disabled');
    expect(html).toContain('function toggleOutputFields(name)');
  });

  it('escapes server messages before placing them in the page', async () => {
    const html = await setupPage(status, { error: '<img src=x onerror=alert(1)>' }).text();
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(html).not.toContain('<img src=x onerror=alert(1)>');
  });

  it('uses the tenant two-pigeon mark in setup navigation and diagram', async () => {
    const html = await setupPage(status, { brand: 'example' }).text();
    expect(html.match(/src="\/assets\/space-icon\/example"/g)).toHaveLength(2);
    expect(html).not.toContain('setup-brand-mark" aria-hidden="true">D');
  });
});

describe('settings sections', () => {
  it('keeps section links, personal actions and extension cards within a mounted workspace', async () => {
    const html = await setupPage(status, {
      base: '/member', showOAuthConnections: true,
      accountSections: ['<article id="edition-card">Edition account tools</article>'],
      newKey: '<copy-once>',
      apiKeys: [{ label: '<laptop>', key_prefix: 'prefix', key_hash: '<hash>', created_at: '2026-11-30T12:00:00Z', last_used_at: null }],
    }).text();
    expect(html).toContain('class="settings-nav"');
    for (const id of ['microsoft365', 'audio', 'notifications', 'api-keys', 'connected-apps', 'document-styles']) {
      expect(html).toContain(`href="#${id}"`);
      expect(html).toContain(`id="${id}"`);
    }
    expect(html).toContain('id="edition-card"');
    expect(html).toContain('action="/member/setup/keys"');
    expect(html).toContain('action="/member/setup/keys/revoke"');
    expect(html).toContain('data-on-click="copyKey"');
    expect(html).toContain('data-confirm-submit="Revoke this key?');
    expect(html).toContain('data-on-change="toggleTts"');
    expect(html).not.toMatch(/\son(?:click|change|submit)=/);
    expect(html).toContain('&lt;copy-once&gt;');
    expect(html).toContain('&lt;laptop&gt;');
    expect(html).not.toContain('Invalid Date');
  });

  it('shows progress only during owner setup and keeps completed settings compact', async () => {
    expect(await setupPage(status).text()).toContain('class="stepper"');
    expect(await setupPage(status, { canEdit: false }).text()).not.toContain('class="stepper"');
    const ready = { ...status, ready: true, currentStep: 'done' as const,
      microsoft365: { configured: true }, commute: { configured: true } };
    const html = await setupPage(ready).text();
    expect(html).toContain('<h1 id="setup-title">Settings</h1>');
    expect(html).not.toContain('class="stepper"');
    expect(html).not.toContain('href="#connected-apps"');
  });
});
