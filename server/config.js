// Configuration comes from environment variables. Every one is optional: with none set the
// app starts, shows its main screen and runs the full record -> verdict -> report loop.

import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const int = (v, d) => {
  const n = Number.parseInt(v ?? '', 10);
  return Number.isFinite(n) && n >= 0 ? n : d;
};
const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : '');
// A key left at its .env.example placeholder is not a key.
const secret = (v) => (/^(?:your[-_ ]|change[-_ ]?me|replace[-_ ]|xxx+|<|\.\.\.)/i.test(str(v)) ? '' : str(v));

export function loadConfig(env = process.env) {
  const port = int(env.PORT, 3000);
  const proxyPort = int(env.PROXY_PORT, 3001);
  const shopPort = int(env.SHOP_PORT, 4000);
  return {
    version: '0.1.0',
    host: str(env.HOST) || '0.0.0.0',
    port,
    // Second port: a transparent proxy that serves any target app with the recorder injected.
    proxyPort,
    // Third port: the bundled demo shop on its own, exactly as a separate app would run.
    shopPort,
    // What the proxy points at until the studio is told otherwise.
    target: str(env.EXPECT_TARGET) || (shopPort ? `http://127.0.0.1:${shopPort}` : ''),
    dataDir: path.resolve(ROOT, str(env.DATA_DIR) || 'data'),
    // Which release of the demo shop to serve by default: 'buggy' (v1.4.2) or 'fixed' (v1.4.3).
    shopBuild: str(env.SHOP_BUILD) === 'fixed' ? 'fixed' : 'buggy',
    // Source code to X-ray for the demo target (any path inside the container works).
    xrayDir: path.resolve(ROOT, str(env.XRAY_DIR) || 'demo-shop'),
    // Optional integrations. Absent keys only switch the matching feature to "key not set".
    wisprApiKey: secret(env.WISPR_API_KEY),
    wisprApiUrl: str(env.WISPR_API_URL) || 'https://platform-api.wisprflow.ai/api/v1/dash/api',
    llmApiKey: secret(env.LLM_API_KEY) || secret(env.OPENAI_API_KEY),
    llmBaseUrl: (str(env.LLM_BASE_URL) || 'https://api.openai.com/v1').replace(/\/+$/, ''),
    llmModel: str(env.LLM_MODEL) || 'gpt-4o-mini',
    // Serverless hosts (Vercel, Lambda) run each request in a short-lived instance with no shared
    // memory or disk. A recording spans many requests, so it cannot work there.
    serverless: Boolean(str(env.VERCEL) || str(env.AWS_LAMBDA_FUNCTION_NAME)),
    // A copy on a public host (Render, Railway, Fly, Koyeb, or EXPECT_HOSTED=1). It records its
    // built-in shop. Fetching other sites on a visitor's behalf is switched off there: a public
    // server that fetches any address it is given is a way into its host's network.
    hosted: Boolean(str(env.EXPECT_HOSTED) || str(env.RENDER) || str(env.RAILWAY_ENVIRONMENT) || str(env.FLY_APP_NAME) || str(env.KOYEB_APP_NAME) || str(env.VERCEL) || str(env.AWS_LAMBDA_FUNCTION_NAME)),
    quiet: str(env.EXPECT_QUIET) === '1'
  };
}
