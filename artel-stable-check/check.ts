// Node 24 runs this file as it is, so the action needs no build and no dependencies.
import { appendFileSync, readFileSync } from 'node:fs';

const { INPUT_PROJECT, INPUT_TOKEN, GITHUB_SHA = '', GITHUB_OUTPUT = '' } = process.env;

const askArtel = async (version: string): Promise<boolean> => {
  if (!INPUT_TOKEN) throw new Error('The secret ARTEL_RELEASE_READ_TOKEN is empty');
  const url = new URL(`https://artel-api.kk-forge.com/v1/projects/${INPUT_PROJECT}/web-release-check`);
  url.search = new URLSearchParams({ version, commit_hash: GITHUB_SHA }).toString();
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${INPUT_TOKEN}` },
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  }).catch((error: Error) => {
    // The message of an invalid header quotes the token, so only the error's name goes to the log.
    throw new Error(`Artel did not answer: ${error.name}`);
  });
  if (!response.ok) throw new Error(`Artel answered HTTP ${response.status}`);
  const answer = await response.json().catch(() => null);
  if (answer?.eligible === true && Object.keys(answer).length === 1) return true;
  if (answer?.eligible === false && answer.reason === 'no_matching_stable_iteration') return false;
  throw new Error('Artel gave an unexpected answer');
};

try {
  const { version } = JSON.parse(readFileSync('apps/web/package.json', 'utf8'));
  const stable = await askArtel(version);
  appendFileSync(GITHUB_OUTPUT, `version=${stable ? version : ''}\n`);
  console.log(
    stable
      ? `Artel accepted ${version} at this commit as stable`
      : `::notice::No release: Artel has no stable iteration of ${version} at this commit. Once it does, rerun this run.`,
  );
} catch (error) {
  console.log(`::error::${(error as Error).message}`);
  process.exitCode = 1;
}
