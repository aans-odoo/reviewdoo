import { describe, expect, it, vi } from 'vitest';
import { matchChecklists, type MatchableChecklist } from './checklistMatcher.js';
import { GetChecklistsInputSchema, makeGetChecklistsHandler } from './getChecklistsTool.js';
import { makeInitHandler } from './initTool.js';
import { validateVersionRange, compareVersions, versionFromBranch } from '../utils/checklistVersions.js';

const rule: MatchableChecklist = { id: '1', description: 'Rule', severity: 'minor', category: '', scope: 'code', languages: ['javascript'], filePatterns: [], references: [], minVersion: '17.0', maxVersion: '19.0' };
describe('Odoo version scope', () => {
  it('uses inclusive bounds for every scope and preserves unknown-version calls', () => {
    for (const scope of ['code', 'comment', 'general', 'commit_message'] as const) {
      const rules = [{ ...rule, scope }];
      for (const version of ['17.0', '18.0', 'saas-18.2', '19.0', undefined]) expect(matchChecklists(rules, ['a.js'], [], version)).toHaveLength(1);
      for (const version of ['16.0', 'saas-19.1', '20.0', 'master']) expect(matchChecklists(rules, ['a.js'], [], version)).toHaveLength(0);
    }
  });
  it('supports unbounded and single-release ranges without bypassing file matching', () => {
    expect(matchChecklists([{ ...rule, minVersion: null }], ['a.js'], [], '16.0')).toHaveLength(1);
    expect(matchChecklists([{ ...rule, maxVersion: null }], ['a.js'], [], '20.0')).toHaveLength(1);
    expect(matchChecklists([{ ...rule, minVersion: null, maxVersion: null }], ['a.js'], [], '1.0')).toHaveLength(1);
    expect(matchChecklists([{ ...rule, minVersion: '19.0' }], ['a.js'], [], '18.0')).toHaveLength(0);
    expect(matchChecklists([rule], ['a.py'], [], '18.0')).toHaveLength(0);
  });
  it('validates ranges and tool versions', () => {
    for (const value of [19, 0, -1, 1.5, '19', '19.1', 'saas-19.0', 'saas-19.01', 'main', 'fix-19.0-widget', 'masterish', 'saas-19.1.2']) {
      expect(validateVersionRange({ minVersion: value })).toBeTruthy();
      expect(GetChecklistsInputSchema.safeParse({ files: ['a.js'], version: value }).success).toBe(false);
    }
    expect(validateVersionRange({ minVersion: '19.0', maxVersion: '17.0' })).toBeTruthy();
    expect(validateVersionRange({ minVersion: null, maxVersion: '19.0' })).toBeNull();
  });
  it('passes version through and labels restrictions in tool output', async () => {
    const find = vi.fn(async () => matchChecklists([rule], ['a.js'], [], '19.0'));
    const result = await makeGetChecklistsHandler({ findChecklistsForFiles: find })({ files: ['a.js'], version: '19.0' });
    expect(find).toHaveBeenCalledWith(['a.js'], undefined, '19.0');
    expect(result.content[0]).toMatchObject({ text: expect.stringContaining('Odoo 17.0–19.0 inclusive') });
  });
  it('returns custom init prompts as-is and includes version scoping in the default', async () => {
    const custom = await makeInitHandler(async () => 'Custom workflow')();
    expect(custom.content[0]).toMatchObject({ text: 'Custom workflow' });
    const fallback = await makeInitHandler(async () => '')();
    expect(fallback.content[0]).toMatchObject({ text: expect.stringContaining('## Odoo branch version scoping') });
  });
});

it('orders release branches numerically and keeps master ahead of releases', () => {
  const ordered = ['18.0', 'saas-18.2', '19.0', 'saas-19.1', 'saas-19.2', 'saas-19.10', '20.0', 'master'];
  expect([...ordered].reverse().sort(compareVersions)).toEqual(ordered);
  expect(compareVersions('master', 'master')).toBe(0);
  expect(validateVersionRange({ minVersion: 'master', maxVersion: '20.0' })).toBeTruthy();
  expect(matchChecklists([{ ...rule, minVersion: 'master', maxVersion: 'master' }], ['a.js'], [], 'master')).toHaveLength(1);
  expect(matchChecklists([{ ...rule, minVersion: 'master', maxVersion: 'master' }], ['a.js'], [], '20.0')).toHaveLength(0);
});
it('extracts only deterministic feature branch prefixes', () => {
  for (const [branch, version] of [
    ['saas-19.1-fix-form-aans', 'saas-19.1'],
    ['20.0-add-new-snippet-panj', '20.0'],
    ['master-new-builder-ptpu', 'master'],
    ['master', 'master'], ['19.0', '19.0'],
  ]) {
    expect(versionFromBranch(branch)).toBe(version);
    expect(GetChecklistsInputSchema.parse({ files: ['a.js'], version: branch }).version).toBe(version);
  }
  for (const branch of ['fix-form-aans', 'fix-20.0-panj', 'masterpiece', 'saas-19.1.2-fix', 'HEAD', 'origin/19.0']) {
    expect(versionFromBranch(branch)).toBeUndefined();
  }
});
