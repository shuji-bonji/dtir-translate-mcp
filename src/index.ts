#!/usr/bin/env node
/**
 * dtir-translate-mcp MCP server
 *
 * tool: translate_dtir — DTIR の translation を翻訳エンジンでバッチ充填して返す。
 * group(source言語)単位でまとめて呼ぶためコスト最小。translatable=false は不可触。
 *
 * エンジン選択（tool 引数 engine、なければ env で自動）:
 *  - 'deepl' : 要 env DEEPL_API_KEY。任意 DEEPL_API_URL（既定はキー末尾 ":fx" で Free/Pro を自動判定）
 *  - 'llm'   : 要 env LLM_MODEL（OpenAI 互換）。任意 LLM_BASE_URL / LLM_API_KEY / LLM_JSON_MODE
 *              例: クラウド = 既定 https://api.openai.com/v1、
 *                  ローカル = LLM_BASE_URL=http://localhost:11434/v1（Ollama）
 *
 * 接続先 URL はツール引数では受け取らない（env だけ）。engine.ts の注記を参照。
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { translateDtir, type BatchLimits, type Glossary } from './translate.js';
import { makeTranslator } from './engine.js';
import type { IRDocument } from '@shuji-bonji/doc-translation-ir';

const server = new McpServer({ name: 'dtir-translate-mcp', version: '0.0.1' });

/** エンジン別の既定サイズ上限（LLM はコンテキストが狭いので小さめ）。 */
const ENGINE_LIMIT_PRESET: Record<'deepl' | 'llm', BatchLimits> = {
  deepl: { maxItems: 50, maxChars: 120_000 },
  llm: { maxItems: 20, maxChars: 4_000 },
};

/** 明示引数 > エンジンプリセット。片方だけ指定ならもう片方はプリセット値。 */
function resolveLimits(
  engine: 'deepl' | 'llm',
  maxItems?: number,
  maxChars?: number,
): BatchLimits {
  const preset = ENGINE_LIMIT_PRESET[engine];
  return {
    maxItems: maxItems ?? preset.maxItems,
    maxChars: maxChars ?? preset.maxChars,
  };
}

server.tool(
  'translate_dtir',
  'DTIR の translatable セグメントを翻訳し translation を充填する。group(source言語)単位で' +
    'バッチ集約しコストを抑える。translatable=false は触らない。エンジンは DeepL かローカル/クラウドLLM。',
  {
    dtirJson: z.string().describe('reader が出力した DTIR(IRDocument) の JSON'),
    targetLang: z.string().optional().describe('翻訳先 BCP47（既定: dtir.language.target）'),
    engine: z
      .enum(['deepl', 'llm'])
      .optional()
      .describe('翻訳エンジン（既定: LLM_MODEL があれば llm、なければ deepl）'),
    glossaryJson: z
      .string()
      .optional()
      .describe(
        '用語集 Glossary の JSON（{target, bySource:{lang:[{source,target}]}, deeplIds?:{lang:id}}）。' +
          'LLM はプロンプト注入、DeepL は deeplIds の glossary_id を source 言語別に適用。',
      ),
    maxItems: z
      .number()
      .int()
      .positive()
      .optional()
      .describe('1バッチの最大セグメント数（既定 deepl=50 / llm=20）。長文の巨大バッチを防ぐ'),
    maxChars: z
      .number()
      .int()
      .positive()
      .optional()
      .describe('1バッチの最大合計文字数（既定 deepl=120000 / llm=4000）。セグメント境界は割らない'),
    inlineFormatting: z
      .enum(['collapse', 'runs'])
      .optional()
      .describe(
        '段内書式の扱い。collapse(既定)=先頭ランへ集約／runs=インラインタグ翻訳で' +
          'ラン別訳を復元し太字・色・リンクを保持（復元失敗時は自動で collapse）',
      ),
  },
  async (args) => {
    try {
      const engine = args.engine ?? (process.env.LLM_MODEL ? 'llm' : 'deepl');
      const glossary = args.glossaryJson
        ? (JSON.parse(args.glossaryJson) as Glossary)
        : undefined;
      const translator = makeTranslator(engine, glossary);
      const dtir = JSON.parse(args.dtirJson) as IRDocument;
      const { dtir: out, stats } = await translateDtir(dtir, translator, {
        targetLang: args.targetLang,
        engineName: engine,
        limits: resolveLimits(engine, args.maxItems, args.maxChars),
        inlineFormatting: args.inlineFormatting,
      });
      return { content: [{ type: 'text', text: JSON.stringify({ engine, stats, dtir: out }) }] };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return { isError: true, content: [{ type: 'text', text: `translate_dtir failed: ${msg}` }] };
    }
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error('dtir-translate-mcp MCP server running on stdio');
