import { beforeEach, describe, expect, it } from 'vitest';
import { clearStoredAiApiKeys, loadStoredAiConfig, persistAiConfig } from './aiService';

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
});
