import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ChecksUnavailable, GhGitHubReader, WatcherQueryError, parsePullRequest } from './watch-pr/github.ts';

const exec = promisify(execFile);
const fields = [
  'mergeable', 'mergeStateStatus', 'reviewDecision', 'headRefOid', 'headRefName',
  'baseRefName', 'baseRefOid', 'state', 'mergedAt', 'isDraft',
];
// Ask GraphQL directly so the SHA fields are available even on gh versions
// whose `gh pr view --json` command does not expose baseRefOid.
const snapshotQuery = `
query PstackPullRequestSnapshot($owner: String!, $repo: String!, $pr: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $pr) {
      ${fields.join("\n      ")}
    }
  }
}`;

async function readPullRequest(context) {
  let stdout;
  try {
    ({ stdout } = await exec('gh', ['api', 'graphql',
      '-f', `query=${snapshotQuery}`,
      '-f', `owner=${context.owner}`,
      '-f', `repo=${context.repo}`,
      '-F', `pr=${context.number}`], {
      encoding: 'utf8', timeout: 15_000, windowsHide: true,
    }));
  } catch (error) {
    const detail = error.stderr?.trim().split(/\r?\n/, 1)[0]?.slice(0, 240);
    throw new WatcherQueryError({ kind: 'command-exit', retryable: true,
      code: Number.isInteger(error.code) ? error.code : -1,
      detail: detail || (error.killed ? 'The GitHub PR snapshot timed out.' : `gh api graphql could not run (${error.code ?? 'unknown error'}).`),
    });
  }
  let response;
  try {
    response = JSON.parse(stdout);
  } catch {
    throw new WatcherQueryError({ kind: 'json-parse', retryable: true, detail: 'The GitHub PR snapshot returned invalid JSON.' });
  }
  const snapshot = response?.data?.repository?.pullRequest;
  return { ...parsePullRequest(snapshot, context), baseRefOid: snapshot.baseRefOid };
}

// The upstream reader's check APIs read the moving PR rather than a supplied
// commit. Reject a poll if any of its check/history reads crosses a changed PR.
export class VerifiedGitHubReader {
  #observed = new WeakMap();

  constructor({ delegate = new GhGitHubReader(), readFacts = readPullRequest } = {}) {
    this.delegate = delegate;
    this.readFacts = readFacts;
  }

  originRepo() {
    return this.delegate.originRepo();
  }

  currentPr(pr) {
    return this.delegate.currentPr(pr);
  }

  openPullRequests(repository) {
    return this.delegate.openPullRequests(repository);
  }

  async pullRequest(context) {
    const observed = await this.readFacts(context);
    if (observed.state === 'OPEN' && (!observed.headRefOid || !observed.baseRefOid)) {
      throw new ChecksUnavailable(`GitHub did not report the head and base commits of PR #${context.number}.`);
    }
    this.#observed.set(context, observed);
    const { baseRefOid: _, ...facts } = observed;
    return facts;
  }

  reviewThreadPage(context, after) {
    return this.delegate.reviewThreadPage(context, after);
  }

  async #confirm(context) {
    const observed = this.#observed.get(context);
    const current = await this.readFacts(context);
    if (!observed || fields.some((key) => current[key] !== observed[key])) {
      throw new ChecksUnavailable(`PR #${context.number} changed while reading its review or checks; take a fresh snapshot.`);
    }
    return observed;
  }

  async checksFastPath(context) {
    const result = await this.delegate.checksFastPath(context);
    // If the fast path cannot supply data, the first fallback page verifies it.
    if (result.kind === 'checks' && result.checks.length > 0) {
      await this.#confirm(context);
    }
    return result;
  }

  async checkRollupPage(context, after) {
    const result = await this.delegate.checkRollupPage(context, after);
    await this.#confirm(context);
    return result;
  }

  async commitRollups(context) {
    const result = await this.delegate.commitRollups(context);
    const observed = await this.#confirm(context);
    if (!result.some(({ oid }) => oid === observed.headRefOid)) {
      throw new ChecksUnavailable(`GitHub has not reported commit history for PR #${context.number} at ${observed.headRefOid}.`);
    }
    return result;
  }
}
