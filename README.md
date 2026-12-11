# @shuji-bonji/dtir-translate-mcp

[日本語](./README.ja.md)

The MCP server for the pipeline's central stage: it fills DTIR's `translation` (and optionally `quality`).
It sits between `dtir-ooxml-reader-mcp` and `dtir-ooxml-writer-mcp`.

```mermaid
flowchart LR
  R["dtir-ooxml-reader-mcp"] -->|DTIR| T["dtir-translate-mcp<br/>translateDtir()"]
  T -->|"DTIR(translated)"| W["dtir-ooxml-writer-mcp"]
  T -. optional .-> X["xCOMET quality gate"]
```

## Design essentials

- **Batch translation per group (= source language).** Aggregated into one request **per language**, not per paragraph.
  → The direct answer to the original DeepL Bridges question, "calling per paragraph makes the cost explode."
- **Boundary preservation**: one request is a `text[]` array. Never concatenated. The returned array length must equal the input length (throws if it breaks).
- **Engine-independent**: the `Translator` abstraction. Swappable among `DeeplHttpTranslator` (HTTP, sends arrays per group) /
  `StaticMapTranslator` (pre-translated map) / your own LLM implementation.
- **Quality gate**: the `Evaluator` abstraction (xCOMET). It needs no lang, so only `source`/`translation` are passed.
- `translatable=false` is never touched.

## Real end-to-end (verified)

`test/pipeline-e2e.ts` feeds a translation map obtained from real DeepL (`test/fixtures/real-deepl-map.json`)
and produces a **real translated docx** through reader→translate→writer. Results:

| source (group)                         | translation (en-GB, real DeepL)           | xCOMET |
| -------------------------------------- | ----------------------------------------- | ------ |
| `Jaarverslag 2025` (nl)                | Annual report 2025                        | 1.00   |
| `Les résultats … prévisions.` (fr)     | First-quarter results exceed forecasts.   | 1.00   |
| `Die Produktion … automatisiert.` (de) | Production was fully automated in April.  | 0.98   |
| `Inhoudsopgave` (nl)                   | Table of contents                         | 1.00   |
| `Vertrouwelijk` (nl)                   | Confidential                              | 1.00   |
| `Overview 概要` (en)                   | Overview 概要 (treated as en, kanji kept) | 0.98   |

**translated=6 / batchCalls=4** (the 4 groups nl/fr/de/en) — per language, not per paragraph.
xCOMET average 0.993, 0 critical. The artifacts are in `demo/` (docx, pdf, translated.dtir.json).

## Usage

MCP tool `translate_dtir` (the engine is DeepL or a cloud/local LLM):

```jsonc
{ "dtirJson": "<reader-output DTIR>", "targetLang": "en-GB", "engine": "llm" }
// → { engine, stats:{translated,batchCalls,evaluated}, dtir:<translation filled> }
```

The engine comes from the `engine` argument, or is auto-selected from env when absent (llm if `LLM_MODEL` is set, otherwise deepl):

| engine        | Required env                 | Example                                                                    |
| ------------- | ---------------------------- | -------------------------------------------------------------------------- |
| `deepl`       | `DEEPL_API_KEY`              | optional `DEEPL_API_URL` (default: Free/Pro auto-detected from the `:fx` key suffix) |
| `llm` (cloud) | `LLM_MODEL`                  | `LLM_MODEL=gpt-4o-mini` (default baseUrl=OpenAI, `LLM_API_KEY`)            |
| `llm` (local) | `LLM_MODEL` + `LLM_BASE_URL` | `LLM_BASE_URL=http://localhost:11434/v1` (Ollama), `LLM_MODEL=qwen2.5:7b`  |

Endpoint URLs can only be set through environment variables, not through tool arguments. Accepting them as arguments would let the API key and the text being translated be sent to any URL the caller chooses.

## Translator implementations (swappable)

| Implementation        | Purpose                                                                                       |
| --------------------- | --------------------------------------------------------------------------------------------- |
| `DeeplHttpTranslator` | DeepL HTTP (aggregates per group with a `text[]` array)                                        |
| `LlmTranslator`       | **OpenAI-compatible** = works with both cloud and local. Structured output + **length guarantee + retry** |
| `StaticMapTranslator` | Pre-translated map (testing, reproduction)                                                     |

```ts
import {
  translateDtir,
  LlmTranslator,
} from '@shuji-bonji/dtir-translate-mcp/translate';
// Local LLM (Ollama) example
const t = new LlmTranslator({
  model: 'qwen2.5:7b',
  baseUrl: 'http://localhost:11434/v1',
});
const { dtir, stats } = await translateDtir(dtir, t, { targetLang: 'en-GB' });
```

`LlmTranslator` addresses the fact that LLMs tend to break the item count: it requests JSON of the form
`{"translations":[...]}` and **validates that the returned array length equals the input length, retrying to correct it**.
With weaker local models, combine it with the xCOMET quality gate (the re-translation loop lives in `dtir-docx-pipeline`).

## Error-handling policy

All Translators follow one and the same rule: **"preserve the length; if you cannot, throw (never fall back silently)."**

| Layer | Role |
| --- | --- |
| Translator implementations | Preserve the array length. `LlmTranslator` **retries to correct** an item-count mismatch and **throws once the retries are exhausted**; `DeeplHttpTranslator` throws on HTTP/response-shape errors (delegating to DeepL's array contract); `StaticMapTranslator` is always 1:1 |
| `translateDtir` (`runPass`) | **The checkpoint shared by every Translator.** After each batch, if it detects returned length ≠ input length, it throws a "boundary violation". Even if an implementation neglects its length guarantee, it is caught here |
| MCP boundary (`index.ts`) | Converted by try/catch into `isError:true`. Throw internally, isError outwardly |

The key point is that **falling back is not the Translator's responsibility**. Rather than settling for a short or broken
translation, it fails explicitly so that downstream can notice mistranslation slipping in. The only "fallback" is the collapse
when tag restoration fails in runs mode (a different axis — formatting fidelity — and fail-safe); it is not a fallback on the
item count. Keep to this policy (guarantee the length or throw) when adding a new Translator too.

## Handling group=null (undetermined language) segments

Segments whose language the reader could not determine (no explicit tag + detection failed + no default) get `group=null`.
They are aggregated under the `''` key, and **`sourceLang=null` = it is left to the engine's auto-detection**.
Note that undetermined segments of different actual languages **share a single batch**.

| Engine | Behaviour | glossary |
| --- | --- | --- |
| **DeepL** | Sends no `source_lang` and **auto-detects per text** (robust, little real harm) | **Not applied**, since source is required |
| **LLM** | Amounts to implicitly instructing "determine the language of each item yourself and translate it", so **quality depends on the prompt/model performance** | Only term pairs under `'*'` (source-independent) are applied. Per-language terms are dropped |

Practical implications:

- **With DeepL, group=null works with almost no trouble** (but fix the source if you want the glossary to take effect).
- **With an LLM, especially a weak local model, quality tends to be unstable when there is a lot of group=null.**
  The remedies are (a) improve the reader's language resolution to reduce group=null, (b) shore it up with the xCOMET quality gate + re-translation,
  or (c) declare the source language on the job side (`declared`).
- = **The fewer the group=null, the more stable the quality of the LLM path.** The reader's `language` resolution is exactly this upstream countermeasure.

## Connecting as an MCP server

Build (place `doc-translation-ir` next to it **at build time only**; at runtime it is a type-only dependency and not needed):

```sh
git clone https://github.com/shuji-bonji/doc-translation-ir.git
git clone https://github.com/shuji-bonji/dtir-translate-mcp.git
cd dtir-translate-mcp && npm install   # `prepare` auto-builds → dist/index.js (rebuild with npm run build)
```

### Claude Desktop (`claude_desktop_config.json`)

Change `env` to match the translation engine (put API keys **only in this config file**, never in the repository):

```jsonc
{
  "mcpServers": {
    "dtir-translate": {
      "command": "node",
      "args": ["/ABS/PATH/dtir-translate-mcp/dist/index.js"],
      "env": { "DEEPL_API_KEY": "your-deepl-key" },
      // cloud LLM: "env": { "LLM_MODEL": "gpt-4o-mini", "LLM_API_KEY": "sk-..." }
      // local LLM: "env": { "LLM_MODEL": "qwen2.5:7b", "LLM_BASE_URL": "http://localhost:11434/v1" }
    },
  },
}
```

### Claude Code

```sh
# DeepL
claude mcp add --env DEEPL_API_KEY=your-key dtir-translate -- node /ABS/PATH/dtir-translate-mcp/dist/index.js
# cloud LLM
claude mcp add -e LLM_MODEL=gpt-4o-mini -e LLM_API_KEY=sk-... dtir-translate -- node /ABS/PATH/dtir-translate-mcp/dist/index.js
# local LLM (Ollama)
claude mcp add -e LLM_MODEL=qwen2.5:7b -e LLM_BASE_URL=http://localhost:11434/v1 dtir-translate -- node /ABS/PATH/dtir-translate-mcp/dist/index.js
```

Provided tool: **`translate_dtir`** (DTIR → translation-filled DTIR; switch with `engine: deepl|llm`)

## Tests

- `npm test` — vitest (each Translator: DeepL/LLM/Static; batch aggregation count = number of language groups; boundary preservation;
  throws on length mismatch; the LLM's structured output + retry; quality filling). No real LLM is needed (fetch is mocked).

## Notes

- DeepL's official MCP `translate-text` takes a single text input. This package's `DeeplHttpTranslator` uses
  the HTTP API's `text[]` array input to bundle **one request per group**, keeping the cost down.
- The DTIR type depends on `@shuji-bonji/doc-translation-ir` (the shared contract).
