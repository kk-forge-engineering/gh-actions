// Runs the action's file as GitHub runs it, in its own process, with a fake fetch. Run: `mise run test`.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const TOKEN = 'synthetic-artel-token';
const SHA = 'a'.repeat(40);
const root = mkdtempSync(path.join(tmpdir(), 'artel-stable-check-'));
after(() => rmSync(root, { recursive: true, force: true }));
mkdirSync(path.join(root, 'apps/web'), { recursive: true });
writeFileSync(path.join(root, 'apps/web/package.json'), '{ "version": "1.2.3" }');

/** Runs the check against a fake fetch, whose body `fetchBody` sees the request as `url` and `options`. */
const check = (fetchBody: string, token = TOKEN) => {
  const output = path.join(root, 'output');
  writeFileSync(output, '');
  const fake = `globalThis.fetch = async (url, options) => { ${fetchBody} };`;
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ['--import', `data:text/javascript,${encodeURIComponent(fake)}`, fileURLToPath(new URL('check.ts', import.meta.url))],
    {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, INPUT_PROJECT: '42', INPUT_TOKEN: token, GITHUB_SHA: SHA, GITHUB_OUTPUT: output },
    },
  );
  assert.doesNotMatch(stdout + stderr, new RegExp(TOKEN));
  return { status, stdout, output: readFileSync(output, 'utf8') };
};
const answer = (body: string, status = 200): string => `return new Response(${JSON.stringify(body)}, { status: ${status} });`;

test('asks Artel about this project, version and commit, and passes a stable iteration', () => {
  const url = `https://artel-api.kk-forge.com/v1/projects/42/web-release-check?version=1.2.3&commit_hash=${SHA}`;
  const { status, output } = check(`return Response.json({
    eligible: url.href === '${url}' && options.headers.Authorization === 'Bearer ' + process.env.INPUT_TOKEN
      && options.redirect === 'error'
      && options.signal instanceof AbortSignal,
  });`);
  assert.deepEqual({ status, output }, { status: 0, output: 'version=1.2.3\n' });
});

test('stays green without a stable iteration', () => {
  const { status, stdout, output } = check(answer('{"eligible":false,"reason":"no_matching_stable_iteration"}'));
  assert.deepEqual({ status, output }, { status: 0, output: 'version=\n' });
  assert.match(stdout, /no stable iteration of 1\.2\.3/);
});

for (const [name, fetchBody, message, token] of [
  ['an empty token', answer('{"eligible":true}'), /ARTEL_RELEASE_READ_TOKEN is empty/, ''],
  ['a refused token', answer(TOKEN, 401), /HTTP 401/],
  ['a server error', answer(TOKEN, 500), /HTTP 500/],
  ['no connection', 'throw new TypeError(options.headers.Authorization);', /did not answer: TypeError/],
  ['a body that is not JSON', answer(TOKEN), /unexpected answer/],
  ['a truthy eligible', answer('{"eligible":"true"}'), /unexpected answer/],
  ['a yes with a reason against it', answer('{"eligible":true,"reason":"no_matching_stable_iteration"}'), /unexpected answer/],
  ['an unknown reason', answer(`{"eligible":false,"reason":"${TOKEN}"}`), /unexpected answer/],
] as [string, string, RegExp, string?][]) {
  test(`fails on ${name}`, () => {
    const { status, stdout, output } = check(fetchBody, token);
    assert.deepEqual({ status, output }, { status: 1, output: '' });
    assert.match(stdout, message);
  });
}
