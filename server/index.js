#!/usr/bin/env node
// EXPECT - Said ≠ Seen.  Start with:  node server/index.js   (or: docker compose up)

import { loadConfig } from './config.js';
import { createExpect } from './app.js';

const config = loadConfig();
config.targetExplicit = Boolean(process.env.EXPECT_TARGET && process.env.EXPECT_TARGET.trim());
config.inDocker = process.env.EXPECT_IN_DOCKER === '1';

const log = (msg) => { if (!config.quiet) console.log(`[expect] ${msg}`); };
const app = createExpect(config, { log });

app.start().then(() => {
  const host = 'localhost';
  const lines = [
    '',
    '  EXPECT - Said ≠ Seen',
    '',
    `  Studio      http://${host}:${config.port}`,
    `  Demo shop   http://${host}:${config.port}/shop/   (the app under test, with real bugs)`
  ];
  lines.push(`  Your app    http://app.${host}:${config.port}   (any other app, proxied with the recorder added)`);
  lines.push('');
  lines.push(`  Voice       Wispr Flow dictation, browser microphone or typing - no key needed`);
  lines.push(`  Wispr API   ${config.wisprApiKey ? 'ready' : 'key not set (optional: WISPR_API_KEY)'}`);
  lines.push(`  LLM assist  ${config.llmApiKey ? `ready (${config.llmModel})` : 'key not set (optional: LLM_API_KEY)'}`);
  lines.push(`  X-ray       ${app.state.maps.demo ? `${app.state.maps.demo.files.size} source files of the demo shop scanned` : 'no source scanned'}`);
  lines.push('');
  if (!config.quiet) console.log(lines.join('\n'));
}).catch((err) => {
  console.error(`[expect] could not start: ${err.message}`);
  process.exit(1);
});

let stopping = false;
const shutdown = () => {
  if (stopping) return;
  stopping = true;
  app.stop().finally(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
