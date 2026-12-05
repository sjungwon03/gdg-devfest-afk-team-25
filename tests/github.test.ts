import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importGitHub } from '../server/github';
import { githubInputSchema, parseRepositoryUrl } from '../shared/github';
import { inputSchema, toMarkdown } from '../shared/model';
import { extractiveAnalysis } from '../server/analysis';

const sha = (c: string) => c.repeat(40);
const date = '2026-12-05T12:00:00Z';
function commit(c: string, login: string | null, parents = 1, type = 'User') {
  return { sha: sha(c), html_url: `https://github.com/team/project/commit/${sha(c)}`, author: login ? { login, type } : null,
    committer: { login: 'different-committer' }, commit: { message: 'feat: improve login flow', author: { date }, committer: { date } }, parents: Array.from({ length: parents }, () => ({ sha: 'parent' })) };
}
const fixtureCommits = () => [commit('a', 'Alice'), commit('b', 'bob'), commit('c', null), commit('d', 'Alice', 2), commit('e', 'dependabot[bot]', 1, 'Bot')];
const input = { url: 'https://github.com/team/project', username: 'alice', branch: '', since: '2026-12-01', until: '2026-12-31' };
async function withGitHub<T>(fn: () => Promise<T>, options: { more?: boolean; failDetail?: boolean; private?: boolean; noMatch?: boolean; failPR?: boolean } = {}) {
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (value: unknown) => {
    const url = new URL(String(value)); assert.equal(url.origin, 'https://api.github.com'); calls.push(url.pathname + url.search);
    let body: unknown; let status = 200;
    const headers = new Headers({ 'Content-Type': 'application/json' });
    if (url.pathname === '/repos/team/project') body = { full_name: 'team/project', default_branch: 'main', private: !!options.private };
    else if (url.pathname.endsWith('/commits')) { body = options.noMatch ? [commit('b', 'bob')] : fixtureCommits(); if (options.more) headers.set('Link', '<https://api.github.com/next>; rel="next"'); }
    else if (url.pathname.includes('/commits/')) { if (options.failDetail) { status = 500; body = {}; } else body = { ...commit('a', 'alice'), stats: { additions: 20, deletions: 3 }, files: [{ filename: 'src/pages/Login.tsx', additions: 12, deletions: 2 }, { filename: 'tests/login.test.ts', additions: 8, deletions: 1 }] }; }
    else if (url.pathname.endsWith('/pulls')) {
      if (options.failPR) { status = 403; body = {}; } else body = [{ number: 1, title: 'Improve login flow', body: 'Removed optional fields after testing.', user: { login: 'ALICE' }, created_at: date, merged_at: date, base: { ref: 'main' } }, { number: 2, title: 'Backend fix', user: { login: 'bob' }, created_at: date, merged_at: null, base: { ref: 'main' } }];
    } else if (url.pathname.endsWith('/reviews')) body = [{ id: 10, user: { login: 'alice' }, submitted_at: date, state: 'APPROVED', body: 'Checked input validation' }, { id: 11, user: { login: 'alice' }, submitted_at: null, state: 'PENDING', body: 'draft' }];
    else if (url.pathname.endsWith('/issues')) body = [{ number: 3, title: 'Input issue', user: { login: 'alice' }, created_at: date, body: 'Reproduction steps' }, { number: 1, title: 'This is a PR', user: { login: 'alice' }, created_at: date, pull_request: {} }];
    else throw new Error(`Unexpected GitHub endpoint ${url.pathname}`);
    return new Response(JSON.stringify(body), { status, headers });
  }) as typeof fetch;
  try { return { result: await fn(), calls }; } finally { globalThis.fetch = original; }
}
test('repository URL validation blocks arbitrary hosts, credentials, traversal and non-repository links', () => {
  assert.equal(parseRepositoryUrl('https://github.com/team/project.git/').url, input.url);
  for (const url of ['http://github.com/team/project', 'https://github.com.evil.test/team/project', 'https://user:secret@github.com/team/project', 'https://127.0.0.1/team/project', 'https://github.com/team/project/pull/1', 'https://github.com/team']) assert.throws(() => parseRepositoryUrl(url));
  assert.equal(githubInputSchema.safeParse({ ...input, since: '2026-02-30' }).success, false);
  assert.equal(githubInputSchema.safeParse({ ...input, since: '2026-12-31', until: '2026-12-01' }).success, false);
});
test('activity counts use author login, exclude merges and bots, and keep an identical team denominator', async () => {
  const { result: { report: r, sources } } = await withGitHub(() => importGitHub(input));
  assert.equal(r.metrics.personalCommits, 1); assert.equal(r.metrics.teamCommits, 3); assert.equal(r.metrics.commitShare, 33.3);
  assert.equal(r.coverage.excludedMergeCommits, 1); assert.equal(r.coverage.excludedBots, 1); assert.equal(r.coverage.unlinkedAuthors, 1);
  assert.equal(r.metrics.additions, 20); assert.equal(r.metrics.filesChanged, 2);
  assert.equal(r.metrics.authoredPRs, 1); assert.equal(r.metrics.mergedPRs, 1); assert.equal(r.metrics.authoredIssues, 1);
  assert.equal(r.metrics.reviewEvents, 2); assert.equal(r.metrics.reviewedPRs, 2);
  assert.deepEqual(r.areas.map(a => a.name).sort(), ['테스트·품질 관리', '화면·사용자 경험']);
  inputSchema.parse({ context: { title: 'test', type: '팀 프로젝트', url: input.url }, sources, answers: [] });
});
test('pagination ceiling is disclosed, duplicate commit SHAs are not double counted', async () => {
  const { result: { report: r }, calls } = await withGitHub(() => importGitHub(input), { more: true });
  assert.equal(calls.filter(c => c.includes('/commits?')).length, 2);
  assert.equal(r.coverage.commitPagesComplete, false); assert.equal(r.metrics.personalCommits, 1);
  assert.ok(r.warnings.some(w => w.includes('최신 200건')));
});
test('missing detailed data remains partial instead of inventing file/line metrics', async () => {
  const { result: { report: r } } = await withGitHub(() => importGitHub(input), { failDetail: true, failPR: true });
  assert.equal(r.metrics.personalCommits, 1); assert.equal(r.coverage.detailsLoaded, 0); assert.equal(r.metrics.filesChanged, 0);
  assert.equal(r.coverage.prPagesComplete, false); assert.ok(r.warnings.some(w => w.includes('PR 수집 실패')));
  assert.ok(r.coverage.unavailable.includes('pulls')); assert.ok(r.coverage.unavailable.includes('details'));
});
test('no matching commits does not assert no contribution; zero denominator yields no percentage', async () => {
  const { result: { report: r } } = await withGitHub(() => importGitHub(input), { noMatch: true });
  assert.equal(r.metrics.personalCommits, 0); assert.ok(r.warnings.some(w => w.includes('기여가 없다는 뜻은 아니며')));
});
test('private repositories are not imported using the server operators token', async () => {
  await assert.rejects(() => withGitHub(() => importGitHub(input), { private: true }), /공개 저장소만/);
});
test('imported task evidence and exact quantitative scope survive Markdown export without a Gemini key', async () => {
  const { result: { sources, report } } = await withGitHub(() => importGitHub(input));
  const context = { title: 'Login project', type: '팀 프로젝트' as const, url: input.url };
  const analysis = extractiveAnalysis({ context, sources, answers: [] });
  const output = toMarkdown(analysis, context, sources, [], 'extractive');
  assert.ok(output.includes('GitHub 활동 집계')); assert.ok(output.includes('33.3%')); assert.ok(output.includes('개인 1') || output.includes('개인 커밋: 1'));
  assert.ok(output.includes('프로젝트의 전체 기여율')); assert.ok(output.includes(report.url));
  assert.ok(analysis.claims.some(c => c.category === 'role' && c.basis === 'unconfirmed'));
});
