import { spawnSync } from 'node:child_process';
import { createHash, createPublicKey } from 'node:crypto';
import { lstatSync, readdirSync } from 'node:fs';
import { posix } from 'node:path';

class Invalid extends Error {}

function requireValid(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Invalid(message);
  }
}

function parse(text: string): unknown {
  // JSON.parse keeps only the last duplicate. Count fields outside string values too.
  let fields = 0;
  const value: unknown = JSON.parse(text, (_name: string, part: unknown) => {
    if (part && typeof part === 'object' && !Array.isArray(part)) {
      fields += Object.keys(part).length;
    }
    return part;
  });
  const keys = text.replace(/"(?:[^"\\]|\\.)*"/gu, '').split(':').length - 1;
  requireValid(fields === keys, 'Duplicate JSON field');
  return value;
}

function expectedIDs(text: string) {
  const channels = parse(text);
  requireValid(Array.isArray(channels) && channels.length, 'Expected a nonempty channel list');
  const expected = new Map<string, string>();
  const ids = new Set<string>();
  for (const channel of channels as unknown[]) {
    requireValid(channel && typeof channel === 'object' && 'cws_item_id' in channel &&
      'zips' in channel && Object.keys(channel).length === 2, 'Each channel needs cws_item_id and zips');
    const { cws_item_id: id, zips } = channel;
    requireValid(typeof id === 'string' && /^[a-p]{32}$/u.test(id), 'Invalid Chrome Web Store ID');
    requireValid(!ids.has(id), 'Repeated Chrome Web Store ID');
    ids.add(id);
    requireValid(Array.isArray(zips) && zips.length, 'Each channel needs at least one ZIP');
    for (const name of zips as unknown[]) {
      requireValid(typeof name === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.-]*\.[zZ][iI][pP]$/u.test(name), 'Invalid ZIP name');
      requireValid(!expected.has(name), 'Repeated ZIP name');
      expected.set(name, id);
    }
  }
  return expected;
}

function unzip(directory: string, args: string[], limit: number) {
  const result = spawnSync('/usr/bin/unzip', args, {
    cwd: directory, env: { LANG: 'C.UTF-8' }, maxBuffer: limit, timeout: 10000,
  });
  requireValid(!result.error && result.status === 0, 'Cannot read ZIP within size and time limits');
  return new TextDecoder('utf-8', { fatal: true }).decode(result.stdout);
}

function checkEntry(name: string) {
  // Match Artel's rejection of names that can alias manifest.json after extraction.
  requireValid(!name.startsWith('/') && !/[\\:]/u.test(name) &&
    !name.split('/').some(part => part !== '.' && /[. ]$/u.test(part)), 'Ambiguous archive path');
  return posix.normalize(name).toLowerCase() === 'manifest.json';
}

function extensionID(directory: string, file: string) {
  const entries = unzip(directory, ['-Z', '-1', file], 8 * 1024 * 1024).split('\n');
  const manifests = entries.filter(checkEntry);
  requireValid(manifests.length === 1 && manifests[0] === 'manifest.json', 'Expected a single root manifest.json');
  const metadata = unzip(directory, ['-Z', '-s', file, 'manifest.json'], 4096);
  requireValid(!/^l/mu.test(metadata), 'Manifest must not be a symbolic link');
  const manifest = parse(unzip(directory, ['-p', file, 'manifest.json'], 1024 * 1024));
  requireValid(manifest && typeof manifest === 'object' && 'key' in manifest &&
    typeof manifest.key === 'string', 'Missing manifest key');
  const der = Buffer.from(manifest.key, 'base64');
  requireValid(der.toString('base64') === manifest.key, 'Invalid base64 public key');
  const format = { type: 'spki', format: 'der' } as const;
  const key = createPublicKey({ ...format, key: der });
  requireValid(key.export(format).equals(der), 'Expected a single DER public key');
  return createHash('sha256').update(der).digest('hex').slice(0, 32)
    .replace(/[0-9a-f]/gu, digit => String.fromCharCode(97 + Number.parseInt(digit, 16)));
}

export function check(directory: string, channels: string) {
  const expected = expectedIDs(channels);
  requireValid(lstatSync(directory).isDirectory(), 'Expected a ZIP directory');
  const entries = readdirSync(directory, { withFileTypes: true });
  requireValid(entries.length === expected.size && entries.every(e => e.isFile() && expected.has(e.name)),
    'ZIP directory must match the channel list exactly');
  for (const [file, id] of expected) {
    requireValid(extensionID(directory, file) === id, file + ': manifest key does not match the Artel channel');
  }
}

if (import.meta.main) {
  try {
    check(process.env.INPUT_DIRECTORY ?? '', process.env.INPUT_CHANNELS ?? '');
  } catch (error) {
    process.stderr.write((error instanceof Invalid ? error.message : 'Invalid channel data or ZIP') + '\n');
    process.exitCode = 1;
  }
}
