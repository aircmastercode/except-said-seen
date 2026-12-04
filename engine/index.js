// The EXPECT engine: pure functions, no dependencies, no network, no keys.
//
//   parseUtterance(text)        what was said  -> structured expectations
//   new World(events)           what was seen  -> a queryable timeline
//   analyze(session, opts)      said vs seen   -> verdicts, steps to reproduce, summary
//   toMarkdown(analysis)        a GitHub-ready issue
//   toPlaywright(analysis)      a failing test

export { parseUtterance, describeExpectation, makeTarget } from './parse.js';
export { World, failedRequest, pathOf } from './world.js';
export { evaluate, canon, compareString } from './evaluate.js';
export { analyze, headlineOf, estimateSpeechMs, GRACE_MS } from './analyze.js';
export { resolve, resolveGroup, makeScene, kindStrength } from './resolve.js';
export { buildSteps, describeAction, triggerPhrase } from './steps.js';
export { labelOf, nameOf, humanize } from './describe.js';
export { toMarkdown } from './report-md.js';
export { toPlaywright } from './export-playwright.js';
export { toApiTest, toCurl } from './export-api-test.js';
export { describeCall, serviceOf, SERVICES } from './services.js';
export { parseBody, maskSecrets, maskHeaders, softFailure, projectResponse, projectCall, projectObservation } from './wire.js';

import { toPlaywright as browserTest } from './export-playwright.js';
import { toApiTest as serviceTest } from './export-api-test.js';
/** The test for a recording: a browser test for a page, a request test for a service. */
export function toTest(analysis, opts) {
  return analysis && analysis.surface === 'wire' ? serviceTest(analysis, opts) : browserTest(analysis, opts);
}
