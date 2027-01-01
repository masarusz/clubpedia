#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { register as fetchTests } from './fetch.test.mjs';
import { register as mutationTests } from './mutation.test.mjs';
import { register as dataTests } from './data.test.mjs';
import { register as uiTests } from './ui.test.mjs';
import { register as serveTests } from './serve.test.mjs';
import { register as lazykidTests } from './lazykid.test.mjs';
import { register as refreshCleanupTests } from './refresh-cleanup.test.mjs';
import { register as guardTests } from './guard.test.mjs';
import { register as phase2eTests } from './phase2e.test.mjs';
import { register as fixTests } from './fixes.test.mjs';
import { register as matchSourceTests } from './match-sources.test.mjs';
import { register as topScorerTests } from './top-scorer-checks.mjs';
import { register as renderedStandingsTests } from './rendered-standings.test.mjs';

const ROOT = resolve(import.meta.dirname, '..');
// A failed preflight aborts the suite before any assertion can inspect stale
// generated data.  Later determinism/mutation checks operate on this build.
process.stdout.write(execFileSync(process.execPath, [resolve(ROOT, 'tools/build-data.mjs')], { cwd: ROOT, encoding: 'utf8' }));

const checks = [];
const test = (name, run) => checks.push({ name, run });
const describe = (value) => JSON.stringify(value);
const equal = (actual, expected, context = '') => {
  if (!Object.is(actual, expected)) throw new Error(`${context ? `${context}: ` : ''}expected ${describe(expected)}, got ${describe(actual)}`);
};
const deepEqual = (actual, expected, context = '') => {
  if (!isDeepStrictEqual(actual, expected)) throw new Error(`${context ? `${context}: ` : ''}expected ${describe(expected)}, got ${describe(actual)}`);
};

fetchTests(test, equal, deepEqual);
renderedStandingsTests(test, equal, deepEqual);
dataTests(test, equal, deepEqual);
phase2eTests(test, equal, deepEqual);
fixTests(test, equal, deepEqual);
matchSourceTests(test, equal, deepEqual);
topScorerTests(test, equal, deepEqual);
uiTests(test, equal, deepEqual);
serveTests(test, equal, deepEqual);
lazykidTests(test, equal);
guardTests(test, equal, deepEqual);
refreshCleanupTests(test);
mutationTests(test, equal);

let passed = 0;
let failed = 0;
for (const check of checks) {
  try {
    await check.run();
    console.log(`ok - ${check.name}`);
    passed += 1;
  } catch (error) {
    console.log(`not ok - ${check.name} - ${error.stack ?? error.message}`);
    failed += 1;
  }
}
console.log(`${passed} passed, ${failed} failed`);
if (failed) process.exitCode = 1;
