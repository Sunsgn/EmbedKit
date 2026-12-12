import { beforeEach, describe, expect, it } from 'vitest';
import { clearStoredAiApiKeys, clearStoredAiConfig, loadStoredAiConfig, persistAiConfig } from './aiService';

describe('AI service configuration persistence', () => {
  beforeEach(() => { localStorage.clear(); sessionStorage.clear(); });

  it('migrates a legacy local selection into a versioned endpoint profile', () => {
    const endpoint = 'http://127.0.0.1:9999/proxy/http://localhost:11434/v1/chat/completions';
    localStorage.setItem('embedkit-ai-config', JSON.stringify({ schemaVersion: 2, provider: 'local', model: 'qwen2.5:7b', apiKey: '', customEndpoint: endpoint, customApiKey: 'legacy-key' }));
    expect(loadStoredAiConfig()).toMatchObject({ schemaVersion: 3, localProfiles: { [endpoint]: { model: 'qwen2.5:7b', apiKey: 'legacy-key' } } });
  });

  it('persists bounded independent profiles and drops malformed entries', () => {
    persistAiConfig({ schemaVersion: 3, provider: 'local', model: 'model-a', apiKey: '', localProfiles: {
      'http://localhost:8001/v1/chat/completions': { model: 'model-a', apiKey: 'key-a' },
      'not-an-endpoint': { model: 'model-b', apiKey: 'key-b' },
    } });
    expect(JSON.parse(localStorage.getItem('embedkit-ai-config') || '{}')).toMatchObject({ schemaVersion: 3, localProfiles: {
      'http://localhost:8001/v1/chat/completions': { model: 'model-a', apiKey: 'key-a' },
    } });
    expect(JSON.parse(localStorage.getItem('embedkit-ai-config') || '{}').localProfiles['not-an-endpoint']).toBeUndefined();
  });

  it('clears keys from every persisted local profile without losing model choices', () => {
    persistAiConfig({ schemaVersion: 3, provider: 'local', model: 'model-a', apiKey: 'cloud-key', customApiKey: 'key-a', localProfiles: {
      'http://localhost:8001/v1/chat/completions': { model: 'model-a', apiKey: 'key-a' },
      'http://localhost:8002/v1/chat/completions': { model: 'model-b', apiKey: 'key-b' },
    } });
    clearStoredAiApiKeys();
    expect(loadStoredAiConfig()).toMatchObject({ apiKey: '', customApiKey: '', localProfiles: {
      'http://localhost:8001/v1/chat/completions': { model: 'model-a', apiKey: '' },
      'http://localhost:8002/v1/chat/completions': { model: 'model-b', apiKey: '' },
    } });
  });

  it('keeps secrets in session storage when browser persistence is disabled and restores them on reload', () => {
    const endpoint = 'http://localhost:8001/v1/chat/completions';
    persistAiConfig({ schemaVersion: 3, provider: 'local', model: 'model-a', apiKey: 'cloud-key', customApiKey: 'local-key', persistSecrets: false, localProfiles: {
      [endpoint]: { model: 'model-a', apiKey: 'local-key' },
    } });
    expect(localStorage.getItem('embedkit-ai-config')).not.toContain('cloud-key');
    expect(localStorage.getItem('embedkit-ai-config')).not.toContain('local-key');
    expect(loadStoredAiConfig()).toMatchObject({ apiKey: 'cloud-key', customApiKey: 'local-key', localProfiles: { [endpoint]: { apiKey: 'local-key' } } });
    sessionStorage.clear();
    expect(loadStoredAiConfig()).toMatchObject({ apiKey: '', customApiKey: '', localProfiles: { [endpoint]: { apiKey: '' } } });
  });

  it('retains local model, endpoint and key after a browser-session restart by default', () => {
    const endpoint = 'http://localhost:8001/v1/chat/completions';
    persistAiConfig({ schemaVersion: 3, provider: 'local', model: 'model-a', apiKey: '', customEndpoint: endpoint, customApiKey: 'local-key', localProfiles: {
      [endpoint]: { model: 'model-a', apiKey: 'local-key' },
    } });
    sessionStorage.clear();
    expect(loadStoredAiConfig()).toMatchObject({ provider: 'local', model: 'model-a', customEndpoint: endpoint, customApiKey: 'local-key', persistSecrets: true, localProfiles: {
      [endpoint]: { model: 'model-a', apiKey: 'local-key' },
    } });
  });

  it('retains the sixteen most recently updated profiles at the documented boundary', () => {
    const profiles = Object.fromEntries(Array.from({ length: 17 }, (_, index) => [`http://localhost:${8000 + index}/v1/chat/completions`, { model: `model-${index}`, apiKey: '', updatedAt: new Date(2026, 0, index + 1).toISOString() }]));
    persistAiConfig({ schemaVersion: 3, provider: 'local', model: 'model-16', apiKey: '', localProfiles: profiles });
    const stored = loadStoredAiConfig()?.localProfiles ?? {};
    expect(Object.keys(stored)).toHaveLength(16);
    expect(stored['http://localhost:8000/v1/chat/completions']).toBeUndefined();
    expect(stored['http://localhost:8016/v1/chat/completions']).toMatchObject({ model: 'model-16' });
  });

  it('does not change unrelated engineering evidence when AI configuration is saved or cleared', () => {
    const evidence = JSON.stringify({ schemaVersion: 5, projects: [{ id: 'project-a', findings: ['verified'] }] });
    localStorage.setItem('embedkit.build-analysis-records', evidence);
    persistAiConfig({ schemaVersion: 3, provider: 'local', model: 'model-a', apiKey: '', localProfiles: {} });
    clearStoredAiConfig();
    expect(localStorage.getItem('embedkit.build-analysis-records')).toBe(evidence);
  });
});
