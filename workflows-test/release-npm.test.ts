// Runs the steps of release-npm.yml as written, with a fake gh. Run: `mise run test`.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, test } from 'node:test';

import { gitFixtureEnv } from './git-fixture.ts';
import { stepScript } from './step.ts';

const WORKFLOW = 'release-npm.yml';
const root = mkdtempSync(path.join(tmpdir(), 'release-npm-'));
after(() => rmSync(root, { recursive: true, force: true }));

const bin = path.join(root, 'bin');
mkdirSync(bin);
// The fake gh records each argument, including newlines in the release notes.
writeFileSync(path.join(bin, 'gh'), '#!/usr/bin/env bash\nprintf "%s\\0" "$@" >>"$FAKE_CALLS"\n', { mode: 0o755 });

const changelogNotes = '\n### Added\n- Render `$(printf literal)` and "quotes".';

/** Runs a step as GitHub runs a bash `run:`, in `cwd`, and returns its exit status, output, outputs and gh calls. */
const runStep = (name: string, cwd: string, env: Record<string, string>) => {
  const dir = mkdtempSync(path.join(root, 'run-'));
  const files = { GITHUB_OUTPUT: 'output', FAKE_CALLS: 'calls' };
  for (const file of Object.values(files)) {
    writeFileSync(path.join(dir, file), '');
  }
  const result = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', stepScript(WORKFLOW, name)], {
    cwd,
    env: {
      ...gitFixtureEnv,
      PATH: `${bin}${path.delimiter}${gitFixtureEnv.PATH}`,
      GITHUB_REPOSITORY: 'o/r',
      ...Object.fromEntries(Object.entries(files).map(([key, file]) => [key, path.join(dir, file)])),
      ...env,
    },
    encoding: 'utf8',
  });
  const output = readFileSync(path.join(dir, 'output'), 'utf8');
  const multiline = /^notes<<([^\n]+)\n([\s\S]*?)\n\1$/m.exec(output);
  const outputs = Object.fromEntries(output.replace(multiline?.[0] ?? '', '').split('\n').filter(Boolean).map((line) => {
    const [key, value] = line.split(/=(.*)/s);
    return [key, value] as const;
  }));
  if (multiline) {
    outputs.notes = multiline[2];
  }
  const calls = readFileSync(path.join(dir, 'calls'), 'utf8').split('\0').slice(0, -1);
  return { status: result.status, stdout: result.stdout, outputs, calls };
};

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: gitFixtureEnv }).trim();

const writePackage = (dir: string, name: string, version: string): void => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, version }));
};

void describe('Pick the version', () => {
  const repo = path.join(root, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  writePackage(repo, '@o/tool', '1.0.0');
  writePackage(path.join(repo, 'packages/viewer'), '@o/viewer', '1.0.0');
  writePackage(path.join(repo, 'packages/editor'), '@o/editor', '0.1.0');
  writePackage(path.join(repo, 'packages/missing'), '@o/missing', '1.0.0');
  writePackage(path.join(repo, 'packages/draft'), '@o/draft', '1.0.0');
  writeFileSync(path.join(repo, 'packages/viewer/CHANGELOG.md'),
    `## [Unreleased]\n- Upcoming.\n\n## [1.0.0] - 2026-12-27\n${changelogNotes}\n\n## [0.9.0]\n- Older.\n`);
  writeFileSync(path.join(repo, 'packages/draft/CHANGELOG.md'), '## [Unreleased]\n- Upcoming.\n');
  git(repo, 'add', '.');
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'first');
  const first = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'tag', 'v1.0.0');
  git(repo, 'tag', 'editor-v0.1.0');
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'second');
  const head = git(repo, 'rev-parse', 'HEAD');

  const pick = (env: Record<string, string> = {}) =>
    runStep('Pick the version', repo, {
      GITHUB_REF: 'refs/heads/main',
      GITHUB_REF_NAME: 'main',
      DEFAULT_BRANCH: 'main',
      GITHUB_SHA: head,
      PACKAGE_DIR: '.',
      ...env,
    });

  void test('tags the package in the repo root v<version>', () => {
    const { status, outputs } = pick({ GITHUB_SHA: first });
    assert.equal(status, 0);
    assert.deepEqual(outputs, { name: '@o/tool', version: '1.0.0', tag: 'v1.0.0', release: 'false' });
  });

  void test('releases a package in a folder under its name without the scope as the prefix', () => {
    const { status, outputs } = pick({ PACKAGE_DIR: 'packages/viewer' });
    assert.equal(status, 0);
    assert.deepEqual(outputs, { name: '@o/viewer', version: '1.0.0', tag: 'viewer-v1.0.0', release: 'true', notes: changelogNotes });
  });

  void test('fails before releasing a package without a changelog', () => {
    const { status, stdout, outputs } = pick({ PACKAGE_DIR: 'packages/missing' });
    assert.equal(status, 1);
    assert.match(stdout, /::error::Missing packages\/missing\/CHANGELOG\.md/);
    assert.equal(outputs.release, undefined);
  });

  void test('fails before releasing a version without changelog notes', () => {
    const { status, stdout, outputs } = pick({ PACKAGE_DIR: 'packages/draft' });
    assert.equal(status, 1);
    assert.match(stdout, /::error::packages\/draft\/CHANGELOG\.md has no notes for 1\.0\.0/);
    assert.equal(outputs.release, undefined);
  });

  void test('skips a version tagged on another commit, with a warning that names the folder', () => {
    const { status, stdout, outputs } = pick({ PACKAGE_DIR: 'packages/editor' });
    assert.equal(status, 0);
    assert.equal(outputs.release, 'false');
    assert.match(
      stdout,
      new RegExp(`^::warning::editor-v0\\.1\\.0 is already released from ${first.slice(0, 7)}, .* packages/editor/package\\.json\\.$`, 'm'),
    );
  });

  void test('fails on a branch that is not the default one', () => {
    const { status, stdout } = pick({ GITHUB_REF: 'refs/heads/feature', GITHUB_REF_NAME: 'feature' });
    assert.equal(status, 1);
    assert.match(stdout, /^::error::A release comes from main, not from feature$/m);
  });

  for (const dir of ['../repo', 'packages/../..', '/etc', '-x', 'packages/none', '']) {
    void test(`fails on package-dir «${dir}»`, () => {
      const { status, stdout, outputs } = pick({ PACKAGE_DIR: dir });
      assert.equal(status, 1);
      assert.match(stdout, /is no folder of the repo with a package\.json/);
      assert.deepEqual(outputs, {});
    });
  }
});

void describe('Check the tarball', () => {
  const check = (tarballs: Record<string, { name: string; version: string }>) => {
    const cwd = mkdtempSync(path.join(root, 'publish-'));
    for (const [file, manifest] of Object.entries(tarballs)) {
      const staging = mkdtempSync(path.join(root, 'pack-'));
      writePackage(path.join(staging, 'package'), manifest.name, manifest.version);
      mkdirSync(path.join(cwd, 'package'), { recursive: true });
      execFileSync('tar', ['-czf', path.join(cwd, 'package', file), '-C', staging, 'package']);
    }
    return runStep('Check the tarball', cwd, { NAME: '@o/viewer', VERSION: '0.2.0' });
  };

  void test('passes the one tarball of the package being released', () => {
    const { status, outputs } = check({ 'o-viewer-0.2.0.tgz': { name: '@o/viewer', version: '0.2.0' } });
    assert.equal(status, 0);
    assert.deepEqual(outputs, { path: './package/o-viewer-0.2.0.tgz' });
  });

  void test('fails on a tarball of another package', () => {
    const { status, stdout } = check({ 'o-tool-0.2.0.tgz': { name: '@o/tool', version: '0.2.0' } });
    assert.equal(status, 1);
    assert.match(stdout, /^::error::The tarball holds @o\/tool 0\.2\.0, not @o\/viewer 0\.2\.0$/m);
  });

  void test('fails on two tarballs', () => {
    const manifest = { name: '@o/viewer', version: '0.2.0' };
    const { status, stdout } = check({ 'a.tgz': manifest, 'b.tgz': manifest });
    assert.equal(status, 1);
    assert.match(stdout, /left 2 tarballs in the package's folder, not one/);
  });
});

void describe('Tag the release', () => {
  void test('creates the Release under the tag the version job picked', () => {
    const { status, calls } = runStep('Tag the release', root, {
      GITHUB_SHA: 'abc123',
      NAME: '@o/viewer',
      TAG: 'viewer-v0.2.0',
      VERSION: '0.2.0',
      RELEASE_NOTES: changelogNotes,
    });
    assert.equal(status, 0);
    assert.deepEqual(calls, [
      'release', 'create', 'viewer-v0.2.0', '--repo', 'o/r', '--target', 'abc123', '--title', 'viewer-v0.2.0',
      '--notes', `${changelogNotes}\n\nhttps://www.npmjs.com/package/@o/viewer/v/0.2.0`,
    ]);
  });
});
