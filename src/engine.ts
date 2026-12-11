/**
 * 翻訳エンジン（Translator）の組み立て。
 *
 * 接続先 URL と API キーは**環境変数からだけ**読む。ツールの引数では受け取らない。
 * 引数で接続先を変えられると、LLM が読んだ文書の中の指示などによって、
 * DEEPL_API_KEY（Authorization ヘッダー）と翻訳対象の本文が任意の URL へ送られるため。
 */
import { DeeplHttpTranslator, LlmTranslator, type Glossary, type Translator } from './translate.js';

export type EngineName = 'deepl' | 'llm';

/** 環境変数の読み取り元（テストで差し替える）。 */
export type EngineEnv = Record<string, string | undefined>;

export function makeTranslator(
  engine: EngineName,
  glossary?: Glossary,
  env: EngineEnv = process.env,
): Translator {
  if (engine === 'llm') {
    const model = env.LLM_MODEL;
    if (!model) throw new Error('engine=llm だが LLM_MODEL が未設定です');
    return new LlmTranslator({
      model,
      baseUrl: env.LLM_BASE_URL,
      apiKey: env.LLM_API_KEY,
      jsonMode: env.LLM_JSON_MODE !== 'false',
      glossary,
    });
  }
  const key = env.DEEPL_API_KEY;
  if (!key) throw new Error('engine=deepl だが DEEPL_API_KEY が未設定です');
  // DEEPL_API_URL 未設定なら、キー末尾の ":fx" で Free/Pro を自動判定する（DeeplHttpTranslator 側）。
  const apiUrl = env.DEEPL_API_URL?.trim() || undefined;
  return new DeeplHttpTranslator(key, apiUrl, glossary);
}
