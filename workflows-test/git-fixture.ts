import { execFileSync } from 'node:child_process';

export const gitFixtureEnv: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' };
const localGitVariables = execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' });
for (const name of localGitVariables.trim().split('\n')) {
  delete gitFixtureEnv[name];
}
