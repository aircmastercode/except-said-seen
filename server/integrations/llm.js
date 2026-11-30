// Optional: when the rule-based parser cannot turn a sentence into a check, ask a language
// model to rephrase it - and only to rephrase it.
//
// The model never sees the page and never decides a verdict. Its output is fed back through
// the same deterministic parser and evaluator as anything typed by hand, so a wrong rewrite
// can at worst produce a check the user sees and can edit; it cannot invent what was "seen".
//
// Works with any OpenAI-compatible endpoint (OpenAI, Groq, Together, a local Ollama).
// Needs LLM_API_KEY. Without it this feature is simply off.

import { parseUtterance } from '../../engine/index.js';

export function llmStatus(config) {
  if (!config.llmApiKey) {
    return { status: 'key not set', needsKey: true, env: 'LLM_API_KEY', note: 'Optional. EXPECT parses and judges expectations without any model. Set LLM_API_KEY to have unusual phrasings rewritten into a checkable form.' };
  }
  return { status: 'ready', needsKey: true, model: config.llmModel, note: 'Used only to rephrase sentences the parser could not read. Verdicts never come from the model.' };
}

const SYSTEM = [
  'You rewrite what a software tester said into plain expectations that a rule-based checker can read.',
  'Output one expectation per line, each in the form: <thing on the page> should <be | say | show | contain | be visible | be disabled | ...> <value>.',
  'Use the tester\'s own words for the thing. Keep numbers as digits. Do not add anything that was not said. Do not explain.',
  'If the sentence is not an expectation about how the app should behave, output exactly: NONE'
].join(' ');

/**
 * @returns {Promise<string|null>} a rewritten sentence the parser understands, or null
 */
export async function rewriteExpectation(config, text, { vocabulary = [] } = {}) {
  if (!config.llmApiKey) return null;
  let res;
  try {
    res = await fetch(`${config.llmBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${config.llmApiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: config.llmModel,
        temperature: 0,
        max_tokens: 160,
        messages: [
          { role: 'system', content: SYSTEM + (vocabulary.length ? ` Names used in this app: ${vocabulary.slice(0, 60).join(', ')}.` : '') },
          { role: 'user', content: text }
        ]
      }),
      signal: AbortSignal.timeout(15000)
    });
  } catch {
    return null;
  }
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  const out = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (typeof out !== 'string' || /^\s*NONE\s*$/i.test(out)) return null;
  const lines = out.split('\n').map((l) => l.replace(/^[-*\d.\s]+/, '').trim()).filter(Boolean).slice(0, 4);
  // Keep only lines the deterministic parser can actually read.
  const good = lines.filter((l) => /\bshould\b/i.test(l) && parseUtterance(l).expectations.some((e) => e.kind !== 'note'));
  return good.length ? good.join('. ') : null;
}
