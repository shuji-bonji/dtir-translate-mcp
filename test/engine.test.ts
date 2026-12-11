/**
 * vitest spec — makeTranslator の接続先は環境変数からだけ決まる。
 * translate_dtir の引数（apiUrl）で接続先を変えられないことの裏付け。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeTranslator } from '../src/engine.js';

function stubFetch() {
  const calls: { url: string; auth: string | null }[] = [];
  const fn = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({ url: String(url), auth: headers.get('authorization') });
    const n = new URLSearchParams(String(init?.body ?? '')).getAll('text').length;
    return new Response(JSON.stringify({ translations: Array.from({ length: n }, () => ({ text: 't' })) }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', fn);
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('makeTranslator (deepl)', () => {
  it('Free キー（:fx）で DEEPL_API_URL 未設定なら api-free.deepl.com へ送る', async () => {
    const calls = stubFetch();
    const t = makeTranslator('deepl', undefined, { DEEPL_API_KEY: 'k:fx' });
    await t.translateBatch(['a'], { targetLang: 'en-GB' });
    expect(calls).toEqual([{ url: 'https://api-free.deepl.com/v2/translate', auth: 'DeepL-Auth-Key k:fx' }]);
  });

  it('Pro キーで DEEPL_API_URL 未設定なら api.deepl.com へ送る', async () => {
    const calls = stubFetch();
    const t = makeTranslator('deepl', undefined, { DEEPL_API_KEY: 'k' });
    await t.translateBatch(['a'], { targetLang: 'en-GB' });
    expect(calls[0].url).toBe('https://api.deepl.com/v2/translate');
  });

  it('DEEPL_API_URL を設定すれば、その URL へ送る（末尾スラッシュは除く）', async () => {
    const calls = stubFetch();
    const t = makeTranslator('deepl', undefined, { DEEPL_API_KEY: 'k', DEEPL_API_URL: 'https://proxy.example/' });
    await t.translateBatch(['a'], { targetLang: 'en-GB' });
    expect(calls[0].url).toBe('https://proxy.example/v2/translate');
  });

  it('DEEPL_API_URL が空文字なら未設定と同じ扱い', async () => {
    const calls = stubFetch();
    const t = makeTranslator('deepl', undefined, { DEEPL_API_KEY: 'k:fx', DEEPL_API_URL: '  ' });
    await t.translateBatch(['a'], { targetLang: 'en-GB' });
    expect(calls[0].url).toBe('https://api-free.deepl.com/v2/translate');
  });

  it('DEEPL_API_KEY が無ければ投げる', () => {
    expect(() => makeTranslator('deepl', undefined, {})).toThrow(/DEEPL_API_KEY/);
  });
});

describe('makeTranslator (llm)', () => {
  it('LLM_MODEL が無ければ投げる', () => {
    expect(() => makeTranslator('llm', undefined, {})).toThrow(/LLM_MODEL/);
  });
});
