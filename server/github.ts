import { randomUUID } from 'node:crypto';
import { githubInputSchema, parseRepositoryUrl, type GitHubInput, type GitHubReport } from '../shared/github';
import type { Source } from '../shared/model';
import { ProviderError } from './analysis';

type User = { login: string; type?: string } | null;
type Commit = { sha: string; html_url: string; author: User; commit: { message: string; author?: { date: string }; committer?: { date: string } }; parents: { sha: string }[]; stats?: { additions: number; deletions: number }; files?: { filename: string; status: string; additions: number; deletions: number }[] };
type Pull = { number: number; title: string; body: string | null; html_url: string; user: User; created_at: string; updated_at: string; merged_at: string | null; base: { ref: string } };
type Issue = { number: number; title: string; body: string | null; html_url: string; user: User; created_at: string; pull_request?: unknown };
type Review = { id: number; html_url: string; user: User; submitted_at: string | null; state: string; body: string };
type Page<T> = { data: T; more: boolean };
const same = (a: string | undefined, b: string) => a?.toLowerCase() === b.toLowerCase();
const isBot = (u: User) => u?.type === 'Bot' || /\[bot\]$/i.test(u?.login ?? '');

async function github<T>(endpoint: string, signal: AbortSignal): Promise<Page<T>> {
  const headers: Record<string, string> = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'Ownwhy-experience-importer' };
  if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  let response: Response;
  try { response = await fetch(`https://api.github.com${endpoint}`, { headers, signal, redirect: 'error' }); }
  catch (error) {
    if (signal.aborted) throw new ProviderError('GITHUB_TIMEOUT', 'GitHub 수집 시간이 초과됐습니다. 잠시 후 다시 시도해주세요.', 504);
    throw new ProviderError('GITHUB_NETWORK', 'GitHub에 연결하지 못했습니다. 서버 네트워크를 확인해주세요.');
  }
  if (response.status === 409) return { data: [] as T, more: false }; // Empty repository.
  if (!response.ok) {
    if (response.status === 404) throw new ProviderError('GITHUB_NOT_FOUND', '저장소 또는 브랜치를 찾을 수 없습니다. 공개 저장소 링크와 브랜치를 확인해주세요.', 404);
    if (response.status === 401) throw new ProviderError('GITHUB_AUTH', '서버의 GitHub 토큰이 유효하지 않습니다.', 503);
    if (response.status === 403 || response.status === 429) throw new ProviderError('GITHUB_LIMIT', 'GitHub 조회 한도 또는 접근 권한 문제로 수집하지 못했습니다. 잠시 후 재시도하거나 서버의 GITHUB_TOKEN을 설정해주세요.', 429);
    throw new ProviderError('GITHUB_API', 'GitHub 기록을 읽지 못했습니다. 잠시 후 다시 시도해주세요.');
  }
  return { data: await response.json() as T, more: /rel="next"/.test(response.headers.get('link') ?? '') };
}
function inferAreas(files: string[]): GitHubReport['areas'] {
  const groups: Record<string, string[]> = {};
  for (const file of files) {
    const area = /(^|\/)(test|tests|__tests__|e2e)(\/|\.)|\.(test|spec)\./i.test(file) ? '테스트·품질 관리' :
      /(^|\/)(\.github|docker|infra|deploy|terraform|k8s)(\/|\.)|(^|\/)Dockerfile|docker-compose/i.test(file) ? '배포·자동화' :
      /(^|\/)(docs|documentation)\/|\.(md|mdx|rst)$/i.test(file) ? '문서화' :
      /(^|\/)(server|api|backend|services)\/|\.(sql|prisma)$/i.test(file) ? '서버·데이터 처리' :
      /(^|\/)(components|pages|app|frontend|client)\/|\.(tsx|jsx|css|scss|vue|svelte)$/i.test(file) ? '화면·사용자 경험' : '구현·설정';
    (groups[area] ??= []).push(file);
  }
  return Object.entries(groups).map(([name, files]) => ({ name, files: files.slice(0, 50).map(f => f.slice(0, 1000)) }));
}
const clip = (s: string | null | undefined, n: number) => (s ?? '').slice(0, n);

export async function importGitHub(raw: GitHubInput): Promise<{ sources: Source[]; report: GitHubReport }> {
  const input = githubInputSchema.parse(raw);
  const parsed = parseRepositoryUrl(input.url);
  const root = `/repos/${encodeURIComponent(parsed.owner)}/${encodeURIComponent(parsed.repo)}`;
  const signal = AbortSignal.timeout(50000);
  const repo = (await github<{ full_name: string; default_branch: string; private: boolean }>(root, signal)).data;
  // Shared anonymous experience must not import a private repository through the server operator's token.
  if (repo.private) throw new ProviderError('GITHUB_PRIVATE', '현재는 공개 저장소만 지원합니다. 비공개 자료는 권한을 확인한 뒤 필요한 텍스트만 직접 추가해주세요.', 403);
  const branch = input.branch.trim() || repo.default_branch;
  const warnings = [
    '커밋 비중은 수집한 동일 브랜치·기간의 일반 커밋 중 계정이 연결된 author 기준입니다. 프로젝트 전체 기여율이 아닙니다.',
    'merge 커밋과 봇 커밋은 커밋 비중에서 제외합니다. 공동 작성자 트레일러·다른 이메일·다른 브랜치의 기여와 오프라인 작업은 합산하지 않습니다.',
    '작성 PR·이슈는 생성일, 리뷰는 제출일, 커밋은 커미터 시각(UTC)을 기준으로 기간을 적용합니다. 리뷰는 최근 조회한 PR 중 최대 6개를 확인한 표본입니다.',
    '역할 후보는 변경 파일 경로에 따른 분류이며 분야별 경로 목록은 최대 50개입니다. 실제 담당 역할·결정 이유·성과는 본인 확인이 필요합니다.',
  ];
  const unavailable: string[] = [];
  const within = (date: string | undefined | null) => !!date && Number.isFinite(Date.parse(date)) && (!input.since || Date.parse(date) >= Date.parse(`${input.since}T00:00:00Z`)) && (!input.until || Date.parse(date) <= Date.parse(`${input.until}T23:59:59.999Z`));
  const commitParams = new URLSearchParams({ sha: branch, per_page: '100' });
  if (input.since) commitParams.set('since', `${input.since}T00:00:00Z`);
  if (input.until) commitParams.set('until', `${input.until}T23:59:59Z`);
  const commitPage = await github<Commit[]>(`${root}/commits?${commitParams}`, signal);
  let commits = commitPage.data, commitsMore = commitPage.more;
  if (commitsMore) {
    const second = await github<Commit[]>(`${root}/commits?${commitParams}&page=2`, signal);
    commits = [...commits, ...second.data]; commitsMore = second.more;
  }
  commits = [...new Map(commits.map(c => [c.sha, c])).values()];
  const timeCommits = commits.filter(c => within(c.commit.committer?.date ?? c.commit.author?.date));
  const team = timeCommits.filter(c => c.parents.length <= 1 && !isBot(c.author));
  const personal = team.filter(c => same(c.author?.login, input.username));
  if (commitsMore) warnings.push('커밋은 최신 200건까지만 조회했습니다. 개인 수와 팀 분모 모두 이 표본 안의 값입니다. 기간을 좁히면 더 정확한 범위를 얻을 수 있습니다.');
  if (!personal.length) warnings.push('수집 범위에서 해당 author 계정의 일반 커밋을 찾지 못했습니다. 기여가 없다는 뜻은 아니며 계정·브랜치·기간·이메일 연결을 확인해주세요.');
  async function optionalPage<T>(endpoint: string, label: string): Promise<Page<T[]>> {
    try { return await github<T[]>(endpoint, signal); }
    catch (e) { unavailable.push(label === 'PR' ? 'pulls' : 'issues'); warnings.push(`${label} 수집 실패: ${e instanceof Error ? e.message : '조회 불가'}. 해당 수치는 전체 집계로 해석하지 마세요.`); return { data: [], more: true }; }
  }
  const [prPage, issuePage] = await Promise.all([
    optionalPage<Pull>(`${root}/pulls?state=all&sort=updated&direction=desc&per_page=50&base=${encodeURIComponent(branch)}`, 'PR'),
    optionalPage<Issue>(`${root}/issues?state=all&sort=created&direction=desc&per_page=100`, '이슈'),
  ]);
  if (prPage.more) warnings.push('PR은 최근 업데이트된 50건까지만 조회했습니다. 오래된 PR은 빠질 수 있습니다.');
  if (issuePage.more) warnings.push('이슈 API는 최근 생성된 100건(PR 포함)까지만 조회했습니다. 오래된 이슈는 빠질 수 있습니다.');
  const personalPRs = prPage.data.filter(p => same(p.user?.login, input.username) && within(p.created_at));
  const personalIssues = issuePage.data.filter(i => !i.pull_request && same(i.user?.login, input.username) && within(i.created_at));
  const details: Commit[] = [];
  for (let i = 0; i < Math.min(personal.length, 12); i += 3) {
    const results = await Promise.allSettled(personal.slice(i, Math.min(i + 3, 12)).map(c => github<Commit>(`${root}/commits/${encodeURIComponent(c.sha)}`, signal)));
    for (const r of results) { if (r.status === 'fulfilled') details.push(r.value.data); else warnings.push('일부 커밋의 변경 파일·줄 수를 읽지 못했습니다. 상세 집계는 성공한 커밋만 포함합니다.'); }
  }
  if (personal.length > 12) warnings.push('변경 줄 수와 파일 경로는 최근 개인 커밋 중 최대 12건의 상세 정보만 합산했습니다. 전체 커밋의 변경량이 아닙니다.');
  if (details.some(c => (c.files?.length ?? 0) >= 300)) warnings.push('큰 커밋의 변경 파일은 API 첫 페이지(최대 300개)만 포함합니다. 파일 목록은 일부일 수 있습니다.');
  const reviewTargets = prPage.data.slice(0, 6);
  let reviewPRsScanned = 0;
  const reviews: { review: Review; pr: Pull }[] = [];
  const reviewPages = await Promise.allSettled(reviewTargets.map(p => github<Review[]>(`${root}/pulls/${p.number}/reviews?per_page=100`, signal)));
  reviewPages.forEach((page, i) => {
    if (page.status === 'rejected') { warnings.push('일부 PR 리뷰를 조회하지 못했습니다. 리뷰 수는 성공한 조회의 하한값입니다.'); return; }
    reviewPRsScanned++;
    if (page.value.more) warnings.push('일부 PR 리뷰는 100건을 초과하여 첫 페이지만 집계했습니다.');
    for (const review of page.value.data) if (review.state !== 'PENDING' && same(review.user?.login, input.username) && within(review.submitted_at)) reviews.push({ review, pr: reviewTargets[i] });
  });
  if (personal.length && !details.length) unavailable.push('details');
  if (unavailable.includes('pulls') || (reviewTargets.length && !reviewPRsScanned)) unavailable.push('reviews');
  const files = [...new Set(details.flatMap(c => c.files?.map(f => f.filename) ?? []))];
  const report: GitHubReport = {
    repository: repo.full_name, url: parsed.url, username: input.username, branch, since: input.since, until: input.until, collectedAt: new Date().toISOString(),
    metrics: { personalCommits: personal.length, teamCommits: team.length, commitShare: team.length ? Math.round(personal.length / team.length * 1000) / 10 : null,
      authoredPRs: personalPRs.length, mergedPRs: personalPRs.filter(p => p.merged_at && (!input.until || p.merged_at <= `${input.until}T23:59:59Z`)).length,
      reviewEvents: reviews.length, reviewedPRs: new Set(reviews.map(r => r.pr.number)).size, authoredIssues: personalIssues.length,
      additions: details.reduce((n, c) => n + (c.stats?.additions ?? 0), 0), deletions: details.reduce((n, c) => n + (c.stats?.deletions ?? 0), 0), filesChanged: files.length },
    coverage: { commitsScanned: commits.length, commitPagesComplete: !commitsMore, detailsLoaded: details.length, matchingCommits: personal.length,
      prsScanned: prPage.data.length, prPagesComplete: !prPage.more, reviewPRsScanned, issuesScanned: issuePage.data.length, issuePagesComplete: !issuePage.more,
      unlinkedAuthors: team.filter(c => !c.author?.login).length, excludedMergeCommits: timeCommits.filter(c => c.parents.length > 1).length, excludedBots: timeCommits.filter(c => isBot(c.author)).length, unavailable },
    areas: inferAreas(files),
    records: [
      ...personal.map(c => ({ type: 'commit' as const, title: clip(c.commit.message.split('\n')[0], 200), url: `${parsed.url}/commit/${c.sha}`, date: c.commit.committer?.date ?? c.commit.author?.date ?? '',
        details: clip(details.find(d => d.sha === c.sha)?.files?.slice(0, 15).map(f => `${f.filename} (+${f.additions} / -${f.deletions})`).join('\n'), 5000) })),
      ...personalPRs.map(p => ({ type: 'pr' as const, title: `#${p.number} ${clip(p.title, 200)}`, url: `${parsed.url}/pull/${p.number}`, date: p.created_at, details: clip(p.body, 1000) })),
      ...reviews.map(({ review: r, pr }) => ({ type: 'review' as const, title: `PR #${pr.number} 리뷰 · ${r.state}`, url: `${parsed.url}/pull/${pr.number}#pullrequestreview-${r.id}`, date: r.submitted_at!, details: clip(r.body, 700) })),
      ...personalIssues.map(i => ({ type: 'issue' as const, title: `#${i.number} ${clip(i.title, 200)}`, url: `${parsed.url}/issues/${i.number}`, date: i.created_at, details: clip(i.body, 700) })),
    ], warnings: [...new Set(warnings)],
  };
  const sources: Source[] = [];
  const summary = [
    `GitHub 협업 기록: ${report.repository}`, `대상 계정: ${report.username}`, `브랜치: ${branch}`, `기간(UTC): ${input.since || '제한 없음'} ~ ${input.until || '제한 없음'}`, `수집 시각: ${report.collectedAt}`,
    `수집 범위 내 개인 일반 커밋 ${personal.length}건 / 팀 일반 커밋 ${team.length}건. 커밋 비중 ${report.metrics.commitShare === null ? '계산 불가' : report.metrics.commitShare + '%'}. 프로젝트 전체 기여율이 아님.`,
    `수집 범위 내 작성 PR ${unavailable.includes('pulls') ? '조회 불가' : personalPRs.length + '건'}, 병합 ${unavailable.includes('pulls') ? '조회 불가' : report.metrics.mergedPRs + '건'}. 리뷰 제출 ${unavailable.includes('reviews') ? '조회 불가' : reviews.length + '회'}. 작성 이슈 ${unavailable.includes('issues') ? '조회 불가' : personalIssues.length + '건'}.`,
    unavailable.includes('details') ? '커밋 상세 조회에 실패하여 변경 줄 수와 파일 수는 확인할 수 없습니다.' : `상세 조회 개인 커밋 ${details.length}건에서 추가 ${report.metrics.additions}줄 / 삭제 ${report.metrics.deletions}줄, 고유 변경 파일 ${files.length}개. 변경량은 품질이나 전체 기여율을 뜻하지 않음.`,
    `조회 범위: 팀 커밋 ${commits.length}건, PR ${prPage.data.length}건, 리뷰 대상 PR ${reviewPRsScanned}건, 이슈 API ${issuePage.data.length}건.`,
    `파일 경로 기반 역할 후보(본인 확인 필요): ${report.areas.map(a => `${a.name}: ${a.files.slice(0, 6).join(', ')}`).join('; ') || '변경 파일을 확인하지 못해 역할을 추정하지 않음'}`,
    ...report.warnings.map(w => `수집 한계: ${w}`),
  ].join('\n');
  sources.push({ id: randomUUID(), name: `GitHub ${report.username} 활동 집계`, kind: 'GitHub 협업 기록', content: summary.slice(0, 29000), url: parsed.url, github: report });
  // Keep source URLs and record text together. Bounded pages are explicit in the summary.
  let chunk = ''; let chunkNumber = 1;
  let recordsAdded = 0;
  for (const r of report.records) {
    const record = `[${r.type}] ${r.title}\n기록 URL: ${r.url}\n시각: ${r.date}\n${r.details || ''}\n\n`;
    if (chunk.length + record.length > 24000) {
      sources.push({ id: randomUUID(), name: `GitHub 작업 기록 ${chunkNumber++}`, kind: 'GitHub 협업 기록', content: chunk, url: parsed.url }); chunk = '';
      if (sources.length >= 3) break;
    }
    chunk += record; recordsAdded++;
  }
  if (chunk && sources.length < 4) sources.push({ id: randomUUID(), name: `GitHub 작업 기록 ${chunkNumber}`, kind: 'GitHub 협업 기록', content: chunk, url: parsed.url });
  if (recordsAdded < report.records.length) {
    report.warnings.push(`AI용 원문에는 개인 기록 ${report.records.length}개 중 ${recordsAdded}개만 포함합니다. 전체 수집 기록과 집계 범위를 함께 확인하세요.`);
    sources[0].content += `\n수집 한계: ${report.warnings.at(-1)}`;
  }
  return { sources, report };
}
