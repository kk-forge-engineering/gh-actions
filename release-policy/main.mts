import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { inputFilter } from './inputs.mts';

const {
  VERSION_PATH: versionPath = '', CHANGELOG_PATH: changelogPath = '', CI_WORKFLOW: workflow = '', INPUT_MAP: mapPath = '',
  TAG_PREFIX: prefix = '', DEFAULT_BRANCH: branch = '', GITHUB_EVENT_NAME: event,
  GITHUB_EVENT_PATH: eventPath = '', GITHUB_REPOSITORY: repository,
  GITHUB_OUTPUT: outputPath = '', GITHUB_STEP_SUMMARY: summaryPath = '',
} = process.env;

const output = (line: string) => appendFileSync(outputPath, line + '\n');
const summary = (line: string) => appendFileSync(summaryPath, line + '\n');
const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const isPackage = versionPath === 'package.json' || versionPath.endsWith('/package.json');
// GNU grep's UTF-8 space class excludes non-breaking spaces, unlike JavaScript's \s.
const isNote = (line: string) => /^- (?:\S|[\u00a0\u2007\u202f\ufeff])/u.test(line);

function requirePolicy(condition: boolean, message: string) {
  if (!condition) {
    throw new Error(message);
  }
}

function command(program: string, ...args: string[]) {
  const result = spawnSync(program, args, { encoding: 'utf8', maxBuffer: Infinity });
  if (result.error || result.status !== 0) {
    return undefined;
  }
  let end = result.stdout.length;
  while (end > 0 && result.stdout[end - 1] === '\n') {
    end--;
  }
  return result.stdout.slice(0, end);
}

function git(...args: string[]) {
  const value = command('git', ...args);
  if (value === undefined) {
    throw new Error('Could not read Git history with git ' + args.join(' '));
  }
  return value;
}

function validateInputs() {
  for (const path of [changelogPath, ...[mapPath, versionPath].filter(Boolean)]) {
    requirePolicy(path.split('/').every(part => /^[A-Za-z0-9_.-]+$/.test(part) && part !== '.' && part !== '..'),
      'Invalid metadata path');
  }
  requirePolicy(versionPath !== changelogPath && /^[A-Za-z0-9_.-]+\.ya?ml$/.test(workflow) &&
    /^([a-z0-9][a-z0-9._-]*)?$/.test(prefix), 'Invalid release policy inputs');
}

function filterAt(ref: string, json: string) {
  return inputFilter({
    json, changelog: changelogPath, isPrevious: ref !== process.env.GITHUB_SHA,
    files: git('ls-tree', '-rz', '--name-only', ref).split('\0').filter(Boolean),
    rootIndex: command('git', 'show', ref + ':CHANGELOG.md') ?? '',
  });
}

function changes(base: string, head: string) {
  // Count both ends of renames. A filename can contain newlines, and a failed diff can leave partial output.
  const paths = command('git', 'diff', '--no-renames', '--ignore-submodules=none', '--name-only', '-z', base, head, '--');
  if (paths === undefined) {
    throw new Error('Could not compare release paths');
  }
  const files = paths.split('\0').filter(Boolean);
  const isMetadata = (path: string) => (!isPackage && path === versionPath) || path === changelogPath;
  if (!mapPath) {
    return {files, isAffected: files.some(path => !isMetadata(path))};
  }
  const json = git('show', head + ':' + mapPath);
  const current = filterAt(head, json);
  // A PR can remove a dependency at the same time as it changes the former input.
  const prior = command('git', 'show', base + ':' + mapPath);
  const previous = prior && prior !== json && git('ls-tree', '--name-only', base, '--', changelogPath)
    ? filterAt(base, prior) : current;
  return {files, isAffected: files.some(path => !isMetadata(path) && (current(path) || previous(path)))};
}

function section(text: string, heading: string) {
  let isActive = false;
  return text.split('\n').filter(line => {
    if (line.startsWith('## ')) {
      isActive = line.split(/[ \t]+/)[1] === '[' + heading + ']';
      return false;
    }
    return isActive;
  });
}

function checkEntry(base: string, head: string) {
  const before = command('git', 'show', base + ':' + changelogPath) ?? '';
  const after = command('git', 'show', head + ':' + changelogPath) ?? '';
  requirePolicy(after.split('\n').includes('## [Unreleased]'), 'Add the Unreleased section or label this PR «без записи»');
  const entries = new Map<string, number>();
  for (const line of section(before, 'Unreleased')) {
    entries.set(line, (entries.get(line) ?? 0) + 1);
  }
  for (const line of section(after, 'Unreleased')) {
    if (!isNote(line)) {
      continue;
    }
    const count = entries.get(line);
    if (!count) {
      return;
    }
    entries.set(line, count - 1);
  }
  throw new Error('Add an Unreleased entry or label this PR «без записи»');
}

function checkNotes({base, head, version}: {base: string; head: string; version: string}) {
  const before = git('show', base + ':' + changelogPath);
  const after = git('show', head + ':' + changelogPath);
  requirePolicy(before !== after, 'The release PR must update CHANGELOG.md');
  const lines = after.split('\n');
  requirePolicy(lines.includes('## [Unreleased]'), 'Keep the Unreleased section');
  const hasDatedSection = lines.some(line => {
    const fields = line.split(/[ \t]+/).filter(Boolean);
    return fields.length === 4 && fields[0] === '##' && fields[1] === '[' + version + ']' &&
      fields[2] === '-' && /^\d{4}-\d{2}-\d{2}$/.test(fields[3]);
  });
  requirePolicy(hasDatedSection, 'Add the dated section for ' + version);
  const tag = prefix + 'v' + version;
  const compare = process.env.GITHUB_SERVER_URL + '/' + repository + '/compare/';
  const links = (text: string, name: string) => text.split('\n').filter(line => line.startsWith('[' + name + ']:'));
  const oldLink = links(before, 'Unreleased')[0] ?? '';
  const previous = oldLink.slice(('[Unreleased]: ' + compare).length, -'...HEAD'.length);
  const target = previous ? compare + previous + '...' + tag
    : process.env.GITHUB_SERVER_URL + '/' + repository + '/releases/tag/' + tag;
  requirePolicy((!previous || (oldLink === '[Unreleased]: ' + compare + previous + '...HEAD' &&
    previous.startsWith(prefix + 'v') && command('git', 'rev-parse', '--verify', 'refs/tags/' + previous + '^{commit}') !== undefined)) &&
    links(after, version).join() === '[' + version + ']: ' + target &&
    links(after, 'Unreleased').join() === '[Unreleased]: ' + compare + tag + '...HEAD', 'Update the changelog comparison links');
  const notes = new Set(section(after, version));
  requirePolicy([...notes].some(isNote), 'The release section needs notes');
  const unreleased = new Set(section(after, 'Unreleased'));
  for (const entry of section(before, 'Unreleased')) {
    if (entry.startsWith('- ')) {
      requirePolicy(notes.has(entry), 'Move all Unreleased entries into the release section');
      requirePolicy(!unreleased.has(entry), 'Remove the moved entries from Unreleased');
    }
  }
}

function reportChanges({head, tag, tagCommit}: {head: string; tag: string; tagCommit?: string}) {
  const releases = command('gh', 'api', '--paginate', 'repos/' + repository + '/releases?per_page=100',
    '--jq', '.[] | select(.draft == false and .prerelease == false and .published_at != null) | .tag_name');
  if (releases === undefined) {
    summary('Could not read published releases. Unreleased changes could not be checked.');
    return;
  }
  const published = new Set(releases.split('\n'));
  const tags = command('git', 'tag', '--merged', head, '--list', prefix + 'v*', '--sort=-version:refname') ?? '';
  const latest = tags.split('\n').find(name => semver.test(name.slice(prefix.length + 1)) && published.has(name));
  if (!latest) {
    summary('No published tag for this artifact.');
  } else if (changes('refs/tags/' + latest, head).isAffected) {
    summary('есть невыпущенные изменения с ' + latest);
  }
  if (tagCommit && !published.has(tag)) {
    summary('Release ' + tag + ' has a tag but no published GitHub Release.');
  }
}

function verifyBase(base: string) {
  const verified = command('gh', 'api', '--method', 'GET', 'repos/' + repository + '/actions/workflows/' + workflow + '/runs',
    '-f', 'branch=' + branch, '-f', 'event=push', '-f', 'head_sha=' + base, '-f', 'status=success',
    '--jq', '.workflow_runs[] | select(.conclusion == "success") | .head_sha');
  if (verified?.split('\n').includes(base)) {
    output('verified-base=' + base);
    summary('Metadata-only change. Reused CI for ' + base + '.');
  }
}

function readPackage(ref: string, path: string) {
  const data: unknown = JSON.parse(git('show', ref + ':' + path));
  if (!data || typeof data !== 'object' || !('version' in data) || typeof data.version !== 'string') {
    throw new Error('Missing version in ' + path);
  }
  return data;
}

function versionAt(ref: string) {
  if (!versionPath) {
    // A tag-only project records the intended version in the dated changelog heading.
    const text = command('git', 'show', ref + ':' + changelogPath) ?? '';
    return /^## \[(\d+\.\d+\.\d+)\] - /m.exec(text)?.[1] ?? '';
  }
  return isPackage ? String(readPackage(ref, versionPath).version) : git('show', ref + ':' + versionPath);
}

function checkPackage({base, head, version}: {base: string; head: string; version: string}) {
  const lock = versionPath.slice(0, -'package.json'.length) + 'package-lock.json';
  const paths = [versionPath];
  if (git('ls-tree', '--name-only', base, '--', lock)) {
    paths.push(lock);
  }
  for (const path of paths) {
    const expected = readPackage(base, path);
    expected.version = version;
    if (path === lock && 'packages' in expected) {
      const {packages} = expected;
      const root = packages && typeof packages === 'object' && '' in packages && packages[''];
      if (!root || typeof root !== 'object' || !('version' in root)) {
        throw new Error('Missing root version in ' + lock);
      }
      root.version = version;
    }
    requirePolicy(isDeepStrictEqual(expected, readPackage(head, path)), 'Only update the package version in ' + path);
  }
  return paths;
}

function check() {
  output('release=false');
  const head = git('rev-parse', 'HEAD');
  const isPr = event === 'pull_request';
  if (!isPr && !(event === 'push' && process.env.GITHUB_REF === 'refs/heads/' + branch)) {
    return;
  }
  const base = command('jq', '-er', isPr ? '.pull_request.base.sha' : '.before', eventPath);
  if (isPr) {
    requirePolicy(command('git', 'rev-parse', 'HEAD^1') === base, 'The checkout is not the PR merge result for its base');
  }
  if (!base || !/^[0-9a-f]{40}$/.test(base) || head !== process.env.GITHUB_SHA) {
    throw new Error('Release policy needs an exact base and checkout SHA');
  }
  if (base === '0'.repeat(40)) {
    return;
  }
  requirePolicy(command('git', 'cat-file', '-e', base + '^{commit}') !== undefined, 'The comparison commit is unavailable');
  validateInputs();
  const diff = changes(base, head);
  const isNewPart = Boolean(mapPath && versionPath && !git('ls-tree', '--name-only', base, '--', versionPath));
  const oldVersion = isNewPart ? '' : versionAt(base);
  const version = versionAt(head);
  const isInitialLog = !versionPath && !git('ls-tree', '--name-only', base, '--', changelogPath);
  const hasVersion = Boolean(versionPath || oldVersion || version);
  requirePolicy(!hasVersion || (semver.test(version) && (isNewPart || !versionPath && !oldVersion || semver.test(oldVersion))),
    'VERSION must contain one X.Y.Z line');
  const tag = prefix + 'v' + version;
  const tagCommit = command('git', 'rev-parse', '-q', '--verify', 'refs/tags/' + tag + '^{commit}');
  const isMetadata = diff.files.length > 0 && diff.files.every(path => path === changelogPath || (!isPackage && path === versionPath));
  if (version !== oldVersion && !isInitialLog && !isNewPart) {
    const paths = isPackage ? checkPackage({base, head, version}) : [versionPath];
    requirePolicy(diff.files.every(path => path === changelogPath || paths.includes(path)),
      'Raise VERSION in a separate PR with only VERSION and CHANGELOG.md');
    const previous = (oldVersion || '0.0.0').split('.');
    const current = version.split('.');
    const index = current.findIndex((part, i) => part !== previous[i]);
    requirePolicy(index >= 0 && BigInt(current[index]) > BigInt(previous[index]), 'VERSION must increase');
    requirePolicy(!tagCommit || tagCommit === head, 'Release tag ' + tag + ' already points to another commit');
    checkNotes({base, head, version});
    if (!isPr) {
      output('release=true');
      output('release-version=' + version);
    }
  } else if (!isPr && !versionPath) {
    const latest = git('tag', '--merged', head, '--list', prefix + 'v*', '--sort=-version:refname')
      .split('\n').find(name => semver.test(name.slice(prefix.length + 1)));
    if (latest && changes('refs/tags/' + latest, head).isAffected) {
      summary('есть невыпущенные изменения с ' + latest);
    }
  } else if (!isPr) {
    reportChanges({head, tag, tagCommit});
  } else if ((isNewPart || diff.isAffected) && !command('jq', '-e', 'any(.pull_request.labels[]?; .name == "без записи")', eventPath)) {
    checkEntry(base, head);
  }
  if (isMetadata && command('git', 'rev-parse', 'HEAD^1') === base) {
    verifyBase(base);
  }
}

try {
  check();
} catch (error) {
  const message = error instanceof Error ? error.message : 'Release policy failed';
  process.stderr.write('::error::' + message.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A') + '\n');
  process.exitCode = 1;
}
