import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inputFilter } from '../release-policy/inputs.mts';

import { newFixture, released, unreleased } from './release-fixture.ts';

const api = {paths: ['apps/api/', 'go.work'], dependsOn: ['client'], changelog: 'apps/api/CHANGELOG.md'};
const web = {paths: ['apps/web/src/'], changelog: 'apps/web/CHANGELOG.md'};
const client = {paths: ['packages/client/'], exclude: ['packages/client/test/'], dependsOn: ['common']};
const common = {paths: ['packages/common/', 'go.work.sum'], exclude: ['packages/common/README.md']};
const graph = {api, web, client, common};
const options = {
  json: JSON.stringify(graph),
  changelog: api.changelog,
  files: ['CHANGELOG.md', api.changelog, web.changelog, 'apps/api/go.mod', 'apps/web/package.json',
    'packages/client/Cargo.toml', 'packages/common/VERSION'],
  rootIndex: '- [Server](./apps/api/CHANGELOG.md)\n- [Web client](apps/web/CHANGELOG.md)',
};

void test('a release tracks its own and transitive inputs with exact files and directory boundaries', () => {
  const paths = ['apps/api/server.go', 'apps/api2/server.go', 'go.work', 'go.work.bak', 'go.work.sum',
    'packages/client/src.rs', 'packages/client/test/data', 'packages/common/README.md', 'packages/common/source',
    'apps/web/src/main.ts', 'apps/web/docs/guide'];
  assert.deepEqual(paths.filter(inputFilter(options)),
    ['apps/api/server.go', 'go.work', 'go.work.sum', 'packages/client/src.rs', 'packages/common/source']);
  assert.deepEqual(paths.filter(inputFilter({...options, changelog: web.changelog})), ['apps/web/src/main.ts']);
});

void test('a shared input can be included by another dependency despite a local exclusion', () => {
  const json = JSON.stringify({...graph, api: {...api, dependsOn: ['client', 'common'], exclude: ['packages/']}});
  assert.equal(inputFilter({...options, json})('packages/common/source'), true);
});

void test('a single release needs no root index', () => {
  const json = JSON.stringify({web});
  const accepts = inputFilter({json, files: [web.changelog], changelog: web.changelog, rootIndex: ''});
  assert.equal(accepts('apps/web/src/file'), true);
});

void test('invalid release input declarations fail before any path is matched', () => {
  for (const change of [
    [], 1, {paths: []}, {paths: 'apps/api/'}, {paths: [1]}, {paths: ['a', 'a']},
    {...api, exclude: null}, {...api, dependsOn: ['client', 'client']}, {...api, changelog: 42},
    {...api, excludes: []}, {...api, changelog: web.changelog},
    ...['', '.', '..', '/root', './source', 'a//b', 'src/../', 'a\\b', 'src/*', 'src\n'].map(path => ({paths: [path]})),
  ]) {
    const json = JSON.stringify({...graph, api: change});
    assert.throws(() => inputFilter({...options, json}), /Invalid|Duplicate/);
  }
  for (const json of ['{', '[]', 'null']) {
    assert.throws(() => inputFilter({...options, json}));
  }
  for (const json of ['{"api":{"paths":["a"],"paths":["b"]}}', '{"api":{},"api":{"paths":["b"]}}']) {
    assert.throws(() => inputFilter({...options, json}), /Duplicate/);
  }
});

void test('all releases and internal inputs must form a connected dependency graph from release roots', () => {
  for (const [change, error] of [
    [{web: {...web, dependsOn: ['missing']}}, /Unknown dependency/],
    [{common: {...common, dependsOn: ['client']}}, /cycle/],
    [{unused: {paths: ['unused/']}}, /unused/],
  ] as const) {
    const json = JSON.stringify({...graph, ...change});
    assert.throws(() => inputFilter({...options, json}), error);
  }
  assert.throws(() => inputFilter({...options, changelog: 'unknown.md'}), /Unknown changelog/);
});

void test('the root index must link every declared journal and no missing journals', () => {
  for (const rootIndex of ['', '[Server](apps/api/CHANGELOG.md)', options.rootIndex + '\n[Old](gone/CHANGELOG.md)']) {
    assert.throws(() => inputFilter({...options, rootIndex}), /CHANGELOG.md/);
  }
  for (const missing of ['CHANGELOG.md', web.changelog]) {
    const files = options.files.filter(path => path !== missing);
    assert.throws(() => inputFilter({...options, files}), /CHANGELOG.md/);
  }
});

void test('broad paths cannot absorb new application or package roots', () => {
  const json = JSON.stringify({...graph, web: {...web, paths: [...web.paths, 'apps/', 'packages/']}});
  for (const marker of ['apps/new/VERSION', 'packages/new/src/go.mod', 'apps/new/package.json', 'packages/new/Cargo.toml']) {
    assert.throws(() => inputFilter({...options, json, files: [...options.files, marker]}), /new/);
  }
});

void test('tag-only projects enforce scoped entries and reject a broken release link', (t) => {
  const repo = newFixture(t);
  const env = {VERSION_PATH: '', INPUT_MAP: 'map.json'};
  repo.put('map.json', JSON.stringify({actions: {paths: ['src/'], changelog: 'CHANGELOG.md'}}));
  const scoped = repo.commit('map.json');
  assert.equal(repo.run({env}).status, 0);
  repo.put('src/app.ts', 'new');
  repo.commit();
  assert.equal(repo.run({env, base: scoped}).status, 1);
  assert.equal(repo.run({env, base: scoped, labels: ['без записи']}).status, 0);
  repo.put('CHANGELOG.md', unreleased);
  const base = repo.commit();
  repo.put('CHANGELOG.md', released.replace('...v1.2.12', '...v1.2.13'));
  repo.commit();
  assert.match(repo.run({env, base}).text, /comparison links/);
  repo.put('CHANGELOG.md', released);
  repo.commit();
  const push = repo.run({env, base, event: 'push'});
  assert.equal(push.status, 0, push.text);
  assert.match(push.outputs, /release-version=1.2.12/);
});

void test('changing an exclusion cannot hide an input removed in the same PR', (t) => {
  const repo = newFixture(t);
  const env = {INPUT_MAP: 'map.json'};
  const map = (path: string) => JSON.stringify({actions: {paths: [path], changelog: 'CHANGELOG.md'}});
  repo.put('map.json', map('src/'));
  const base = repo.commit('map.json');
  repo.put('map.json', map('new/'));
  repo.git('rm', 'src/app.ts');
  repo.git('add', 'map.json');
  repo.commitIndex();
  assert.match(repo.run({env, base}).text, /Add an Unreleased/);
});

void test('npm checks the manifest and lock without reusing CI for a script change', (t) => {
  const repo = newFixture(t);
  const env = {VERSION_PATH: 'package.json'};
  const write = (version: string) => {
    repo.put('package.json', JSON.stringify({version}));
    repo.put('package-lock.json', JSON.stringify({version, packages: {'': {version}}}));
  };
  write('1.2.11');
  repo.put('CHANGELOG.md', unreleased);
  const base = repo.commit('package.json', 'package-lock.json');
  repo.put('package.json', JSON.stringify({version: '1.2.11', scripts: {build: 'build'}}));
  repo.commit('package.json');
  const changed = repo.run({env, base, labels: ['без записи'], verified: base});
  assert.equal(changed.status, 0, changed.text);
  assert.doesNotMatch(changed.outputs, /verified-base/);
  repo.git('reset', '--hard', base);
  repo.put('CHANGELOG.md', released);
  repo.put('package.json', JSON.stringify({version: '1.2.12'}));
  repo.commit('package.json');
  assert.match(repo.run({env, base}).text, /package-lock.json/);
  write('1.2.12');
  repo.commit('package-lock.json');
  const release = repo.run({env, base, event: 'push'});
  assert.equal(release.status, 0, release.text);
  assert.match(release.outputs, /release-version=1.2.12/);
});

void test('registering a new version source never publishes it', t => {
  const repo = newFixture(t);
  const env = {INPUT_MAP: 'map.json', CHANGELOG_PATH: 'apps/new/CHANGELOG.md'};
  repo.put('map.json', JSON.stringify({app: {paths: ['apps/new/'], changelog: env.CHANGELOG_PATH}}));
  repo.put(env.CHANGELOG_PATH, '## [Unreleased]\n');
  repo.put('apps/new/VERSION', '1.0.0');
  repo.put('apps/new/package.json', '{"version":"1.0.0"}');
  repo.commit('apps', 'map.json');
  for (const name of ['VERSION', 'package.json']) {
    const inputs = {...env, VERSION_PATH: 'apps/new/' + name};
    assert.match(repo.run({env: inputs}).text, /Add an Unreleased/);
    assert.equal(repo.run({env: inputs, labels: ['без записи']}).status, 0);
    const result = repo.run({event: 'push', env: inputs});
    assert.equal(result.status, 0, result.text);
    assert.equal(result.outputs, 'release=false\n');
  }
});
