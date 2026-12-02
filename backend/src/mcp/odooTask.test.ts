import { describe, it, expect, vi } from 'vitest';
import { KEY_NOT_SET_MESSAGE, htmlToMd, makeFetchTaskHandler, parseTaskRef, type FetchFn } from './odooTask.js';

const SETTINGS = { apiKey: 'secret-key', baseUrl: 'https://www.odoo.com' };

describe('parseTaskRef', () => {
  it('accepts ids and task URLs', () => {
    expect(parseTaskRef('5992080')).toEqual({ id: 5992080, origin: null });
    expect(parseTaskRef('task-42')).toEqual({ id: 42, origin: null });
    expect(parseTaskRef('https://www.odoo.com/odoo/project/974/tasks/123')).toEqual({ id: 123, origin: 'https://www.odoo.com' });
    expect(parseTaskRef('https://x.odoo.com/web#id=7&model=project.task')).toEqual({ id: 7, origin: 'https://x.odoo.com' });
  });

  it('rejects anything else', () => {
    expect(() => parseTaskRef('hello')).toThrow('Not a task id or URL');
    expect(() => parseTaskRef('https://www.odoo.com/odoo/res.partner/3')).toThrow('Could not find a task id');
  });
});

describe('htmlToMd', () => {
  it('converts common markup and collects images', () => {
    const { text, images } = htmlToMd(
      '<h2>Goal</h2><p>Do <b>this</b> &amp; <a href="https://x.io">that</a></p><ol><li>one</li><li>two</li></ol><img src="/web/image/9" alt="shot">'
    );
    expect(text).toBe('#### Goal\n\nDo **this** & that (https://x.io)\n\n1. one\n2. two\n[image: shot /web/image/9]');
    expect(images).toEqual(['/web/image/9']);
  });
});

/** Fake JSON-2 server: answers by model/method from a small fixture. */
function fakeOdoo(): { fetchFn: FetchFn; calls: string[] } {
  const calls: string[] = [];
  const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const [model, method] = String(url).split('/json/2/')[1]!.split('/');
    calls.push(`${model}.${method}`);
    expect((init!.headers as Record<string, string>).Authorization).toBe('bearer secret-key');
    const body = JSON.parse(String(init!.body));
    const reply = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
    if (method === 'fields_get') {
      return reply(model === 'ir.attachment' ? { raw: {} } : { name: { type: 'char' }, description: { type: 'html' } });
    }
    if (model === 'project.task') return reply([{ id: 5, name: 'Fix it', description: '<p>See <img src="/web/image/11"></p>' }]);
    if (model === 'mail.message') return reply([{ id: 1, body: '<p>note</p>', author_id: [3, 'Ann'], attachment_ids: [] }]);
    if (method === 'search') return reply([]);
    if (model === 'ir.attachment' && body.fields.includes('raw')) return reply([{ id: 11, raw: 'aGk=' }]);
    if (model === 'ir.attachment') return reply([{ id: 11, name: 'shot.png', mimetype: 'image/png', file_size: 2, type: 'binary' }]);
    return reply([]);
  }) as unknown as FetchFn;
  return { fetchFn, calls };
}

describe('odoo_fetch_task handler', () => {
  it('returns the task as Markdown with its images inline', async () => {
    const { fetchFn } = fakeOdoo();
    const result = await makeFetchTaskHandler(async () => SETTINGS, fetchFn)({ task: '5' });
    expect(result.isError).toBeUndefined();
    const [text, image] = result.content as any[];
    expect(text.text).toContain('# Task 5: Fix it');
    expect(text.text).toContain('Ann');
    expect(text.text).toContain('- 11: shot.png (image/png, 0 KB) (image included below)');
    expect(image).toEqual({ type: 'image', data: 'aGk=', mimeType: 'image/png' });
  });

  it('skips attachments when asked', async () => {
    const { fetchFn, calls } = fakeOdoo();
    const result = await makeFetchTaskHandler(async () => SETTINGS, fetchFn)({ task: '5', attachments: false });
    expect(result.content).toHaveLength(1);
    expect(calls.some((c) => c.startsWith('ir.attachment'))).toBe(false);
  });

  it('refuses URLs on another host without calling Odoo', async () => {
    const { fetchFn, calls } = fakeOdoo();
    const result = await makeFetchTaskHandler(async () => SETTINGS, fetchFn)({ task: 'https://evil.example/odoo/project.task/5' });
    expect(result.isError).toBe(true);
    expect((result.content[0] as any).text).toContain('Refused');
    expect(calls).toEqual([]);
  });

  it('reports a bad key without leaking it', async () => {
    const fetchFn = (async () => new Response('{"message":"bad"}', { status: 401 })) as unknown as FetchFn;
    const result = await makeFetchTaskHandler(async () => SETTINGS, fetchFn)({ task: '5' });
    expect(result.isError).toBe(true);
    expect((result.content[0] as any).text).toContain('401 Unauthorized');
    expect((result.content[0] as any).text).not.toContain('secret-key');
  });
  it('returns an error asking for the key when none is saved, without calling Odoo', async () => {
    const fetchFn = vi.fn() as unknown as FetchFn;
    const result = await makeFetchTaskHandler(async () => null, fetchFn)({ task: '5' });
    expect(result.isError).toBe(true);
    expect((result.content as any[])[0].text).toBe(`Error: ${KEY_NOT_SET_MESSAGE}`);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
