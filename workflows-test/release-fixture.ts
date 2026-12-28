import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gitFixtureEnv } from './git-fixture.ts';

export const initial = '# Changelog\n\n## [Unreleased]\n\n[Unreleased]: https://example.test/owner/repo/compare/v1.2.11...HEAD\n';
export const entry = '- Protect client identities.';
export const unreleased = initial.replace('## [Unreleased]\n', `## [Unreleased]\n\n### Security\n${entry}\n`);
export const released = initial.replace('## [Unreleased]\n', `## [Unreleased]\n\n## [1.2.12] - 2026-12-03\n\n### Security\n${entry}\n`)
  .replace('v1.2.11...HEAD', 'v1.2.12...HEAD') + '[1.2.12]: https://example.test/owner/repo/compare/v1.2.11...v1.2.12\n';

const policy = path.resolve(import.meta.dirname, '../release-policy/main.mts');

export const newFixture = (t: { after: (cleanup: () => void) => void }) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'release-policy-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: gitFixtureEnv }).trim();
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
    script?: string; env?: NodeJS.ProcessEnv;
  } = {}) => {
    const base = options.base ?? prior;
    const event = options.event ?? 'pull_request';
    put('event', JSON.stringify({ before: base, pull_request: { base: { sha: base }, labels: options.labels?.map((name) => ({name})) } }));
    put('out', '');
    put('summary', '');
    put('calls', '');
    const [command, ...args] = options.script === undefined
      ? [process.execPath, policy]
      : ['/usr/bin/env', 'bash', '-c', options.script];
    const result = spawnSync(command, args, {
      cwd: dir, encoding: 'utf8', env: {
        ...gitFixtureEnv, PATH: `${dir}/bin${path.delimiter}${gitFixtureEnv.PATH}`,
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
