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
