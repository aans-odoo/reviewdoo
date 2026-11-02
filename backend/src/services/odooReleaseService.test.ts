import { afterEach, describe, expect, it, vi } from 'vitest';
import { nextRelease, parseRunbot } from './odooReleaseService.js';
import { renderInitPrompt } from './initPromptService.js';
import { makeGetChecklistsHandler } from '../mcp/getChecklistsTool.js';

afterEach(() => vi.unstubAllGlobals());
const fixture = { master: { commits: [{ repo: 'odoo' }, { repo: 'community' }] }, '20.0': { commits: [{ repo: 'enterprise' }, { repo: 'odoo' }] }, 'saas-19.4': {} };
describe('stable Odoo releases', () => {
  it('handles major/minor transitions and configurable release counts', () => {
    expect(nextRelease('20.0', 4)).toBe('saas-20.1');
    expect(nextRelease('saas-20.3', 4)).toBe('saas-20.4');
    expect(nextRelease('saas-20.4', 4)).toBe('21.0');
    expect(nextRelease('saas-20.4', 5)).toBe('saas-20.5');
    expect(nextRelease('saas-20.10', 10)).toBe('21.0');
  });
  it('parses actual Runbot shape, deduplicates repositories and ignores master', () => {
    expect(parseRunbot(fixture)).toMatchObject({ nextRelease: 'saas-20.1', repositories: ['community', 'enterprise'], versions: ['saas-19.4', '20.0'] });
    expect(() => parseRunbot({ master: {} })).toThrow();
    expect(() => parseRunbot(null)).toThrow();
  });
  it('renders only explicit tokens and resolves master before matching', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => fixture }));
    const result = await renderInitPrompt('Custom {{next_release}} {{repositories}}', true);
    expect(result.text).toContain('Custom saas-20.1 community, enterprise');
    expect(result.text).toBe('Custom saas-20.1 community, enterprise');
    expect(result.parts.map(part => part.text).join('')).toBe(result.text);
    const workflow = await renderInitPrompt('Before\n{{branch_confirmation}}\nAfter');
    expect(workflow.text).toContain('STOP before fetching');
    expect(workflow.text).toContain('saas-20.1');
    expect(workflow.text.endsWith('After')).toBe(true);
    expect(workflow.text).not.toContain('{{');
    const find = vi.fn().mockResolvedValue([]);
    await makeGetChecklistsHandler({ findChecklistsForFiles: find })({ files: ['a.js'], version: 'master' });
    expect(find).toHaveBeenCalledWith(['a.js'], undefined, 'saas-20.1');
  });
  it('does not silently use stale metadata on refresh failure', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    await expect(renderInitPrompt('{{next_release}}', true)).rejects.toThrow('offline');
  });
});

it('preserves token-free prompts verbatim without network access', async () => {
  const fetch = vi.fn().mockRejectedValue(new Error('offline'));
  vi.stubGlobal('fetch', fetch);
  const template = 'My workflow {{unknown_token}}';
  expect((await renderInitPrompt(template, true)).text).toBe(template);
  expect(fetch).not.toHaveBeenCalled();
});
