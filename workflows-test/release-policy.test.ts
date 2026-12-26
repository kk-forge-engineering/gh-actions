import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { stepScript } from './step.ts';

const initial = '# Changelog\n\n## [Unreleased]\n\n[Unreleased]: https://example.test/owner/repo/compare/v1.2.11...HEAD\n';
const entry = '- Protect client identities.\n  Rotate the keys.';
const unreleased = initial.replace('## [Unreleased]\n', `## [Unreleased]\n\n### Security\n${entry}\n`);
const released = initial.replace('## [Unreleased]\n', `## [Unreleased]\n\n## [1.2.12] - 2026-12-03\n\n### Security\n${entry}\n`)
  .replace('v1.2.11...HEAD', 'v1.2.12...HEAD') + '[1.2.12]: https://example.test/owner/repo/compare/v1.2.11...v1.2.12\n';
const script = stepScript('release-policy.yml', 'Check release metadata');

const fixture = (t: { after: (cleanup: () => void) => void }) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'release-policy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  const put = (name: string, value: string) => {
    const file = path.join(dir, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, value, { mode: name.startsWith('bin/') ? 0o755 : 0o644 });
  };
  const commitIndex = () => {
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'test');
    return git('rev-parse', 'HEAD');
  };
  const commit = (...paths: string[]) => {
    git('add', '-A', '--', 'VERSION', 'CHANGELOG.md', 'src', ...paths);
    return commitIndex();
  };
  git('init', '-qb', 'main');
  put('VERSION', '1.2.11\n');
  put('CHANGELOG.md', initial);
  put('src/app.ts', 'old\n');
  const prior = commit();
  git('tag', 'v1.2.11');
  put('bin/gh', '#!/usr/bin/env bash\nif [[ $* == *"/releases?"* ]]; then echo v1.2.11; exit; fi\n[[ $* == *"branch=main"* && $* == *"event=push"* && $* == *"head_sha=$EXPECTED_BASE"* ]] || exit 1\nprintf "%s\\n" "${VERIFIED:-}"\n');
  put('bin/curl', '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >>"$RUNNER_TEMP/calls"\n[[ $* != *"/git/refs"* || ${REF_CONFLICT:-} != true ]] || exit 22\nif [[ $* == *"/releases/tags/"* ]]; then printf 404; fi\n');
  put('bin/docker', [
    '#!/usr/bin/env bash',
    'printf "docker %s\\n" "$*" >>"$RUNNER_TEMP/calls"',
    'digest=$(printf "sha256:%064d" 1)',
    'case "$*" in',
    '  *"{{json .Image}}"*) jq -nc --arg sha "${IMAGE_SHA:-$GITHUB_SHA}" --arg version "${IMAGE_VERSION:-$VERSION}" \'{config:{Labels:{"org.opencontainers.image.revision":$sha,"org.opencontainers.image.version":$version}}}\' ;;',
    '  *"{{.Manifest.Digest}}"*) echo "${REGISTRY_DIGEST:-$digest}" ;;',
    '  "buildx imagetools inspect $MISSING_IMAGE") echo "not found"; exit 1 ;;',
    '  "buildx build "*) printf \'{\\n  "containerimage.digest": "%s"\\n}\\n\' "$digest" >"${!#}" ;;',
    '  "buildx create"*|"buildx imagetools inspect"*) exit 0 ;;',
    '  *) exit 65 ;;',
    'esac',
  ].join('\n'));
  const run = (options: {
    base?: string; event?: 'push' | 'pull_request'; labels?: string[]; verified?: string;
    script?: string; env?: Record<string, string>;
  } = {}) => {
    const base = options.base ?? prior;
    const event = options.event ?? 'pull_request';
    put('event', JSON.stringify({ before: base, pull_request: { base: { sha: base }, labels: options.labels?.map((name) => ({name})) } }));
    put('out', '');
    put('summary', '');
    put('calls', '');
    const result = spawnSync('/usr/bin/env', ['bash', '-c', options.script ?? script], {
      cwd: dir, encoding: 'utf8', env: {
        ...process.env, PATH: `${dir}/bin${path.delimiter}${process.env.PATH}`,
        GITHUB_EVENT_NAME: event, GITHUB_EVENT_PATH: path.join(dir, 'event'),
        GITHUB_SHA: git('rev-parse', 'HEAD'), GITHUB_REF: 'refs/heads/main', DEFAULT_BRANCH: 'main',
        GITHUB_OUTPUT: path.join(dir, 'out'), GITHUB_STEP_SUMMARY: path.join(dir, 'summary'),
        GITHUB_SERVER_URL: 'https://example.test', GITHUB_REPOSITORY: 'owner/repo', VERSION_PATH: 'VERSION', CHANGELOG_PATH: 'CHANGELOG.md',
        CI_WORKFLOW: 'ci.yml', TAG_PREFIX: '',
        VERIFIED: options.verified ?? '', EXPECTED_BASE: base, EVENT_BASE: base,
        VERIFIED_BASE: options.verified ?? '', RUNNER_TEMP: dir, GITHUB_API_URL: 'https://api.example.test',
        ...options.env,
      },
    });
    return { status: result.status, text: result.stdout + result.stderr,
      outputs: readFileSync(path.join(dir, 'out'), 'utf8'), summary: readFileSync(path.join(dir, 'summary'), 'utf8'),
      calls: readFileSync(path.join(dir, 'calls'), 'utf8') };
  };
  return { git, put, commit, commitIndex, run, prior, read: (file: string) => readFileSync(path.join(dir, file), 'utf8') };
};

void test('an ordinary source PR needs an entry or its explicit label, then main reports unreleased code', (t) => {
  const repo = fixture(t);
  repo.put('src/app.ts', 'new\n');
  repo.commit();
  const missing = repo.run();
  assert.equal(missing.status, 1);
  assert.match(missing.text, /Add an Unreleased entry/);
  assert.equal(repo.run({labels: ['без записи']}).status, 0);
  repo.git('reset', '--soft', repo.prior);
  repo.put('CHANGELOG.md', unreleased);
  repo.commit();
  const pr = repo.run();
  assert.equal(pr.status, 0, pr.text);
  const main = repo.run({event: 'push'});
  assert.equal(main.status, 0, main.text);
  assert.match(main.summary, /есть невыпущенные изменения с v1\.2\.11/);
  assert.doesNotMatch(main.outputs, /release=true/);
});

void test('tracked docs, workflows, tests and fixtures count wherever they are kept', (t) => {
  const repo = fixture(t);
  repo.put('Dockerfile', 'FROM scratch\nCOPY README.md /README.md\nCOPY fixtures/example.json /example.json\n');
  repo.put('README.md', 'Packaged instructions\n');
  repo.put('fixtures/example.json', '{}\n');
  const base = repo.commit('Dockerfile', 'README.md', 'fixtures');
  repo.git('tag', '-f', 'v1.2.11', base);
  for (const file of [
    'README.md', '.github/workflows/release.yml', 'src/server_test.go', 'src/widget.unit.test.ts',
    'fixtures/example.json', 'other/VERSION', 'other/CHANGELOG.md', 'support notes\nnext line.txt',
  ]) {
    repo.put(file, 'changed\n');
    repo.commit(file);
    const pr = repo.run({base});
    assert.equal(pr.status, 1, file);
    assert.match(pr.text, /Add an Unreleased entry/, file);
    assert.equal(repo.run({base, labels: ['без записи']}).status, 0, file);
    const main = repo.run({base, event: 'push', verified: base});
    assert.equal(main.status, 0, main.text);
    assert.match(main.summary, /есть невыпущенные изменения с v1\.2\.11/, file);
    assert.doesNotMatch(main.outputs, /verified-base=/, file);
    repo.git('reset', '--hard', base);
  }
});

void test('deletions, mode changes, gitlinks and both sides of metadata renames count', (t) => {
  const repo = fixture(t);
  repo.put('README.md', 'Packaged instructions\n');
  const base = repo.commit('README.md');
  repo.git('config', 'diff.ignoreSubmodules', 'all');
  for (const args of [
    ['rm', 'README.md'],
    ['update-index', '--chmod=+x', 'README.md'],
    ['update-index', '--add', '--cacheinfo', `160000,${base},dep`],
    ['mv', '-f', 'README.md', 'CHANGELOG.md'],
    ['mv', '-f', 'CHANGELOG.md', 'README.md'],
  ]) {
    repo.git(...args);
    // git add would reset the staged executable bit to the mode of the file on disk.
    repo.commitIndex();
    const pr = repo.run({base});
    assert.equal(pr.status, 1, args.join(' '));
    assert.match(pr.text, /Add (an Unreleased entry|the Unreleased section)/, args.join(' '));
    repo.git('reset', '--hard', base);
  }
});

void test('only the configured nested metadata paths qualify for CI reuse', (t) => {
  const repo = fixture(t);
  const env = {VERSION_PATH: 'apps/backend/VERSION', CHANGELOG_PATH: 'CHANGELOG.md'};
  repo.put(env.VERSION_PATH, '1.2.11\n');
  const base = repo.commit(env.VERSION_PATH);
  repo.put(env.CHANGELOG_PATH, unreleased);
  repo.commit();
  const metadata = repo.run({base, verified: base, env});
  assert.equal(metadata.status, 0, metadata.text);
  assert.match(metadata.outputs, new RegExp(`verified-base=${base}`));
  repo.git('reset', '--hard', base);
  repo.put('VERSION', '1.2.12\n');
  repo.commit();
  const otherVersion = repo.run({base, verified: base, env});
  assert.equal(otherVersion.status, 1, otherVersion.text);
  assert.match(otherVersion.text, /Add an Unreleased entry/);
  assert.equal(otherVersion.outputs, 'release=false\n');
});

void test('an unsuccessful diff never proves a clean tree, even after partial output', (t) => {
  const repo = fixture(t);
  repo.put('CHANGELOG.md', unreleased);
  repo.commit();
  repo.put('bin/git', [
    '#!/usr/bin/env bash',
    'if [[ $1 == diff && $* == *"$FAIL_COMPARISON"* ]]; then',
    '  printf "CHANGELOG.md\\0"',
    '  exit 2',
    'fi',
    'exec /usr/bin/env PATH="${PATH#*:}" git "$@"',
  ].join('\n'));
  for (const [event, comparison] of [['pull_request', repo.prior], ['push', 'refs/tags/v1.2.11']] as const) {
    const result = repo.run({event, verified: repo.prior, env: {FAIL_COMPARISON: comparison}});
    assert.equal(result.status, 1, result.text);
    assert.match(result.text, /Could not compare release paths/);
    assert.equal(result.outputs, 'release=false\n');
  }
});

void test('a release moves notes, reuses an exact green base, and refuses a tag on another commit', (t) => {
  const repo = fixture(t);
  repo.put('CHANGELOG.md', unreleased);
  const base = repo.commit();
  repo.put('VERSION', '1.2.12\n');
  repo.put('CHANGELOG.md', released.replace('[Unreleased]:', ' $&'));
  const head = repo.commit();
  const unverified = repo.run({base, event: 'push', verified: repo.prior});
  assert.equal(unverified.status, 0, unverified.text);
  assert.doesNotMatch(unverified.outputs, /verified-base=/);
  const verified = repo.run({base, event: 'push', verified: base});
  assert.equal(verified.status, 0, verified.text);
  assert.match(verified.outputs, new RegExp(`verified-base=${base}`));
  assert.equal(verified.summary, `Verified CI for ${base}.\n`);
  assert.match(verified.outputs, /release=true/);
  assert.match(verified.outputs, /release-version=1\.2\.12/);
  repo.git('tag', 'v1.2.12', head);
  assert.equal(repo.run({base, event: 'push'}).status, 0);
  repo.git('tag', '-f', 'v1.2.12', base);
  const collision = repo.run({base, event: 'push'});
  assert.equal(collision.status, 1);
  assert.match(collision.text, /v1\.2\.12 already points to another commit/);
});

void test('a release must move entries after a reference definition', (t) => {
  const repo = fixture(t);
  repo.put('CHANGELOG.md', unreleased + '\n- Fix the timeout.\n');
  const base = repo.commit();
  repo.put('VERSION', '1.2.12\n');
  repo.put('CHANGELOG.md', released);
  repo.commit();
  const result = repo.run({base, event: 'push'});
  assert.equal(result.status, 1, result.text);
  assert.equal(result.outputs, 'release=false\n');
});

void test('comparison links can have Markdown titles', (t) => {
  const repo = fixture(t);
  repo.put('VERSION', '1.2.12\n');
  repo.put('CHANGELOG.md', released.replace('...HEAD', '...HEAD "Upcoming changes"').trimEnd() + ' "Release notes"\n');
  repo.commit();
  const result = repo.run({event: 'push'});
  assert.equal(result.status, 0, result.text);
  assert.match(result.outputs, /release=true/);
});

void test('a version bump and a source change cannot share a release PR', (t) => {
  const repo = fixture(t);
  repo.put('VERSION', '1.2.12\n');
  repo.put('CHANGELOG.md', released);
  repo.put('src/app.ts', 'mixed\n');
  repo.commit();
  const mixed = repo.run();
  assert.equal(mixed.status, 1);
  assert.match(mixed.text, /Raise VERSION in a separate PR/);
});

void test('CI rechecks the exact diff before reusing its base', (t) => {
  const repo = fixture(t);
  const proof = stepScript('ci.yml', 'Verify the metadata-only comparison');
  repo.put('CHANGELOG.md', unreleased);
  const base = repo.prior;
  repo.commit();
  const accepted = repo.run({base, verified: base, script: proof});
  assert.equal(accepted.status, 0, accepted.text);
  assert.match(accepted.outputs, new RegExp(`base=${base}`));
  repo.put('src/app.ts', 'changed\n');
  repo.commit();
  assert.equal(repo.run({base, verified: base, script: proof}).outputs, '');
});

void test('image release uses the approved version, extracts its notes and refuses a late tag conflict', (t) => {
  const repo = fixture(t);
  repo.put('VERSION', '1.2.12\n');
  repo.put('CHANGELOG.md', released);
  const head = repo.commit();
  const env = { VERSION: '1.2.12', APPROVED_VERSION: '1.2.12', TAG: 'v1.2.12', IS_DEV: 'false', RAISE_VERSION: 'Raise the version', GITHUB_TOKEN: 'test-token' };
  const free = stepScript('release-image.yml', 'Check the version is still free');
  const wrongVersion = repo.run({script: free, env: {...env, APPROVED_VERSION: '1.2.13'}});
  assert.equal(wrongVersion.status, 1);
  assert.match(wrongVersion.text, /did not use the version approved/);
  const notes = repo.run({script: stepScript('release-image.yml', 'Read the approved release notes'), env});
  assert.equal(notes.status, 0, notes.text);
  assert.equal(repo.read('changelog-notes').trim(), `### Security\n${entry}`);
  const publish = stepScript('release-image.yml', 'Publish the release');
  const late = repo.run({script: publish, env: {...env, REFS: 'dr.example/image:1.2.12', REF_CONFLICT: 'true'}});
  assert.equal(late.status, 1);
  assert.match(late.text, /Could not reserve v1\.2\.12/);
  assert.doesNotMatch(late.calls, /\/releases/);
  repo.git('tag', 'v1.2.12', head);
  const pending = repo.run({script: free, env});
  assert.equal(pending.status, 0, pending.text);
  assert.match(pending.outputs, /reconcile=true/);
  const resumed = repo.run({script: publish, env: {...env, REFS: 'dr.example/image:1.2.12', RECONCILE: 'true'}});
  assert.equal(resumed.status, 0, resumed.text);
  assert.match(resumed.calls, /\/releases/);
  assert.doesNotMatch(resumed.calls, /\/git\/refs/);
  repo.put('src/app.ts', 'after an incomplete release\n');
  repo.commit();
  const main = repo.run({base: head, event: 'push'});
  assert.match(main.summary, /есть невыпущенные изменения с v1\.2\.11/);
  assert.match(main.summary, /Release v1\.2\.12 has a tag but no published GitHub Release/);
});

void test('a strict retry reuses only images with the exact revision, version and a registry digest', (t) => {
  const repo = fixture(t);
  const script = stepScript('release-image.yml', 'Build and push');
  const env = { VERSION: '1.2.11', IS_PRIVATE: 'false', IS_DEV: 'false', CHANGELOG_PATH: 'CHANGELOG.md',
    IMAGES: 'test-image . Dockerfile', RAISE_VERSION: 'Raise the version' };
  const retry = repo.run({script, env});
  assert.equal(retry.status, 0, retry.text);
  assert.match(retry.outputs, /refs=dr\.kk-forge\.com\/test-image:1\.2\.11/);
  assert.match(retry.text, /Verified existing/);
  assert.doesNotMatch(retry.calls, /buildx build/);
  for (const [key, value] of [['IMAGE_VERSION', '1.2.10'], ['REGISTRY_DIGEST', 'sha256:bad']]) {
    const rejected = repo.run({script, env: {...env, [key]: value}});
    assert.equal(rejected.status, 1);
    assert.equal(rejected.outputs, '');
  }
  const wrong = repo.run({script, env: {...env, IMAGE_SHA: 'another-commit', RECONCILE: 'true'}});
  assert.equal(wrong.status, 1);
  assert.match(wrong.text, /does not belong to/);
});

void test('image release excludes fork PRs before scheduling the version job', () => {
  const workflow = readFileSync(new URL('../.github/workflows/release-image.yml', import.meta.url), 'utf8');
  const job = workflow.split('\n  version:\n')[1].split('\n  release:')[0];
  assert.equal(job.split('\n').find(line => line.startsWith('    if:'))?.trim(),
    'if: ${{ !github.event.pull_request || github.event.pull_request.head.repo.full_name == github.repository }}');
  assert.ok(job.includes(`runs-on: \${{ github.event.repository.private && fromJSON('["self-hosted","swarm"]') || 'ubuntu-26.04' }}`));
});

for (const [reason, changelog] of [
  ['duplicate Unreleased label', released.replace('[Unreleased]:', '## [1.2.11]\n\n   [unreleased]: /old\n$&')],
  ['stale Unreleased link', released.replace('v1.2.12...HEAD', 'v1.2.11...HEAD')],
  ['wrong release comparison', released.replace('v1.2.11...v', 'v1.2.10...v')],
  ['first line left in Unreleased', released.replace('## [Unreleased]', '## [Unreleased]\n\n- Protect client identities.')],
  ['deleted continuation', released.replace('  Rotate the keys.', '')],
  ['notes after links', released + '- More instructions.\n'],
] as const) {
  void test(`rejects a release with ${reason}`, (t) => {
    const repo = fixture(t);
    repo.put('CHANGELOG.md', unreleased);
    const base = repo.commit();
    repo.put('VERSION', '1.2.12\n');
    repo.put('CHANGELOG.md', changelog);
    repo.commit();
    const result = repo.run({base, event: 'push'});
    assert.equal(result.status, 1, result.text);
    assert.equal(result.outputs, 'release=false\n');
  });
}

void test('a partial retry builds only the missing image and returns both references in order', (t) => {
  const repo = fixture(t);
  const script = stepScript('release-image.yml', 'Build and push');
  const env = {
    VERSION: '1.2.11', IS_PRIVATE: 'false', IS_DEV: 'false', CHANGELOG_PATH: 'CHANGELOG.md',
    IMAGES: 'api . api/Dockerfile\nweb frontend docker/web', MISSING_IMAGE: 'dr.kk-forge.com/web:1.2.11',
    SHOULD_USE_GHA_CACHE: 'false', RAISE_VERSION: 'Raise the version',
  };
  const retry = repo.run({script, env});
  assert.equal(retry.status, 0, retry.text);
  assert.equal(retry.outputs, 'refs=dr.kk-forge.com/api:1.2.11 dr.kk-forge.com/web:1.2.11\n');
  assert.deepEqual(retry.calls.split('\n').filter(line => line.startsWith('docker buildx build')), [
    'docker buildx build frontend --file docker/web --platform linux/amd64 --push --provenance=false ' +
    '--tag dr.kk-forge.com/web:1.2.11 --label org.opencontainers.image.version=1.2.11 ' +
    `--label org.opencontainers.image.revision=${repo.prior} --label org.opencontainers.image.source=https://example.test/owner/repo ` +
    `--metadata-file ${repo.git('rev-parse', '--show-toplevel')}/build.json`,
  ]);
  const mismatch = repo.run({script, env: {...env, REGISTRY_DIGEST: 'sha256:' + 'a'.repeat(64)}});
  assert.equal(mismatch.status, 1);
  assert.equal(mismatch.outputs, '');
});
