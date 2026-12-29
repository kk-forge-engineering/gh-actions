import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { check } from '../extension-id/main.mts';

// Fixed synthetic public keys keep the expected IDs independent of the action.
const keyA = 'MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQD2Hn4/uSqE3Yh/ciI8xNfLtB/6WBCkgGOs'
  + 'E84b0khakYGFa8/35jMvr5N3X9nNN6LODWxOPOwSBWK4e0+hwDrmfRzvL3bSqhyw97vlRzrB'
  + '2OFEuDERr/BPun+ZqUlmUNqULMSqh+A47tSsXMXal35yi08xeAqmWN9GuGWwY1UT7wIDAQAB';
const keyB = 'MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCnLTd3Hwmsff5v7x3m6RgihnUmqOfOKZfw'
  + 'C5wudqMjHQWN5rBkvoBnvnqyJ6aV21p3MwAsnpjnCwoa3T511cEV4uVPfrlwERXaxhqqLk7i'
  + 'o8UO2XIqwB24A4bfBL7t8AWNtw0lhWMdBZMglUszAmQKNjrPxPxEuPwitSkoxPp2vwIDAQAB';
const a = {cws_item_id: 'icdjiamkihhaahkhaflamobnfaimheoi', zips: ['a.zip', 'a-alt.zip']};
const b = {cws_item_id: 'cneldiikggnfnkccmahkifimcepkaoad', zips: ['b.zip']};
const channels = JSON.stringify([a, b]);

function newSubmission(t: TestContext) {
  const root = mkdtempSync(path.join(tmpdir(), 'extension-id-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const dir = path.join(root, 'submission');
  mkdirSync(dir);
  const add = (archive: string, {body, name = 'manifest.json'}: {body: string; name?: string}) => {
    const source = path.join(root, name);
    writeFileSync(source, body);
    execFileSync('/usr/bin/zip', ['-q', path.join(dir, archive), name], {cwd: root});
    rmSync(source);
  };
  for (const archive of a.zips) {
    add(archive, {body: JSON.stringify({key: keyA})});
  }
  add('b.zip', {body: JSON.stringify({key: keyB})});
  return {dir, add};
}

void test('every ZIP matches its own channel, including a second build', t => {
  const {dir, add} = newSubmission(t);
  check(dir, channels);
  add('a-alt.zip', {body: JSON.stringify({key: keyB})});
  assert.throws(() => check(dir, channels));
});

void test('the action reads its inputs and fails the job for a mismatched key', t => {
  const {dir, add} = newSubmission(t);
  const run = () => spawnSync(process.execPath, [path.resolve(import.meta.dirname, '../extension-id/main.mts')], {
    env: {PATH: process.env.PATH, INPUT_DIRECTORY: dir, INPUT_CHANNELS: channels},
    timeout: 10_000, encoding: 'utf8',
  });
  const valid = run();
  assert.equal(valid.status, 0, valid.stderr);
  add('b.zip', {body: JSON.stringify({key: keyA})});
  const invalid = run();
  assert.equal(invalid.status, 1, invalid.stderr);
});

void test('an unlisted archive or a missing archive fails the check', t => {
  const {dir, add} = newSubmission(t);
  add('extra.zip', {body: JSON.stringify({key: keyA})});
  assert.throws(() => check(dir, channels));
  rmSync(path.join(dir, 'extra.zip'));
  rmSync(path.join(dir, 'b.zip'));
  assert.throws(() => check(dir, channels));
});

void test('a symlink to a matching ZIP cannot stand in for a submission', t => {
  const {dir} = newSubmission(t);
  const alternate = path.join(dir, 'a-alt.zip');
  rmSync(alternate);
  symlinkSync('a.zip', alternate);
  assert.throws(() => check(dir, channels));
});

void test('every channel needs a store ID and a unique set of ZIPs', t => {
  const {dir} = newSubmission(t);
  for (const invalid of [
    [a, {own_extension_id: b.cws_item_id, zips: b.zips}],
    [a, {...b, cws_item_id: ''}],
    [a, {...b, cws_item_id: a.cws_item_id}],
    [a, {...b, zips: []}],
    [a, {...b, zips: [...b.zips, 'a.zip']}],
    [{...a, zips: [...a.zips, 'a.zip']}, b],
  ]) {
    assert.throws(() => check(dir, JSON.stringify(invalid)));
  }
  for (const file of [...a.zips, ...b.zips]) {
    rmSync(path.join(dir, file));
  }
  assert.throws(() => check(dir, '[]'));
});

void test('case folding cannot admit a non-ASCII ZIP name', t => {
  const {dir, add} = newSubmission(t);
  rmSync(path.join(dir, 'b.zip'));
  add('ſ.zip', {body: JSON.stringify({key: keyB})});
  assert.throws(() => check(dir, JSON.stringify([a, {...b, zips: ['ſ.zip']}])), /Invalid ZIP name/);
});

void test('a non-ZIP file cannot be submitted', t => {
  const {dir} = newSubmission(t);
  writeFileSync(path.join(dir, 'b.zip'), 'not an archive');
  assert.throws(() => check(dir, channels));
});

for (const name of ['MANIFEST.JSON', 'manifest.json.']) {
  void test(`a second root manifest named ${name} is ambiguous`, t => {
    const {dir, add} = newSubmission(t);
    add('b.zip', {name, body: JSON.stringify({key: keyB})});
    assert.throws(() => check(dir, channels));
  });
}

void test('malformed manifests and missing, invalid or duplicate keys fail the check', t => {
  const {dir, add} = newSubmission(t);
  for (const body of [
    `{"key":"${keyB}","number":NaN}`, '{', '{}', '{"key":"!"}', '{"key":"YQ=="}',
    `{"key":"${keyA}","key":"${keyB}"}`,
  ]) {
    add('b.zip', {body});
    assert.throws(() => check(dir, channels));
  }
});
