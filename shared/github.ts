import { z } from 'zod';

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '날짜는 YYYY-MM-DD 형식으로 입력해주세요.').refine(s => !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s, '유효한 날짜를 입력해주세요.');
export const githubInputSchema = z.object({
  url: z.string().max(2000), username: z.string().regex(/^[a-z\d](?:[a-z\d-]{0,38})$/i, '본인의 GitHub 사용자명을 입력해주세요.'),
  branch: z.string().max(200).default(''), since: z.union([date, z.literal('')]).default(''), until: z.union([date, z.literal('')]).default(''),
}).superRefine((value, ctx) => {
  if (value.since && value.until && value.since > value.until) ctx.addIssue({ code: 'custom', message: '시작일은 종료일보다 늦을 수 없습니다.' });
  try { parseRepositoryUrl(value.url); } catch (e) { ctx.addIssue({ code: 'custom', message: (e as Error).message }); }
});
export type GitHubInput = z.infer<typeof githubInputSchema>;
export function parseRepositoryUrl(value: string) {
  let url: URL;
  try { url = new URL(value); } catch { throw new Error('https://github.com/소유자/저장소 형식의 링크를 입력해주세요.'); }
  if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'github.com' || url.port || url.username || url.password)
    throw new Error('현재는 github.com의 HTTPS 저장소 링크를 지원합니다.');
  const parts = url.pathname.replace(/\/$/, '').split('/').filter(Boolean);
  if (parts.length !== 2 || !/^[\w.-]+$/.test(parts[0]) || !/^[\w.-]+$/.test(parts[1]) || ['.', '..'].includes(parts[1]))
    throw new Error('파일·프로필 링크 대신 저장소 첫 화면의 URL을 입력해주세요. 브랜치는 별도로 지정할 수 있어요.');
  const repo = parts[1].replace(/\.git$/, '');
  if (!repo || ['.', '..'].includes(repo)) throw new Error('저장소 이름을 확인해주세요.');
  return { owner: parts[0], repo, url: `https://github.com/${parts[0]}/${repo}` };
}
export type GitHubReport = {
  repository: string; url: string; username: string; branch: string; since: string; until: string; collectedAt: string;
  metrics: { personalCommits: number; teamCommits: number; commitShare: number | null; authoredPRs: number; mergedPRs: number; reviewEvents: number; reviewedPRs: number; authoredIssues: number; additions: number; deletions: number; filesChanged: number };
  coverage: { commitsScanned: number; commitPagesComplete: boolean; detailsLoaded: number; matchingCommits: number; prsScanned: number; prPagesComplete: boolean; reviewPRsScanned: number; issuesScanned: number; issuePagesComplete: boolean; unlinkedAuthors: number; excludedMergeCommits: number; excludedBots: number; unavailable: string[] };
  areas: { name: string; files: string[] }[];
  records: { type: 'commit' | 'pr' | 'review' | 'issue'; title: string; url: string; date: string; details?: string }[];
  warnings: string[];
};
const count = z.number().int().nonnegative();
export const githubReportSchema: z.ZodType<GitHubReport> = z.object({
  repository: z.string().max(300), url: z.string().url().max(2000), username: z.string().max(100), branch: z.string().max(200),
  since: z.string().max(10), until: z.string().max(10), collectedAt: z.string().max(100),
  metrics: z.object({ personalCommits: count, teamCommits: count, commitShare: z.number().min(0).max(100).nullable(), authoredPRs: count, mergedPRs: count, reviewEvents: count, reviewedPRs: count, authoredIssues: count, additions: count, deletions: count, filesChanged: count }),
  coverage: z.object({ commitsScanned: count, commitPagesComplete: z.boolean(), detailsLoaded: count, matchingCommits: count, prsScanned: count, prPagesComplete: z.boolean(), reviewPRsScanned: count, issuesScanned: count, issuePagesComplete: z.boolean(), unlinkedAuthors: count, excludedMergeCommits: count, excludedBots: count, unavailable: z.array(z.string()).default([]) }),
  areas: z.array(z.object({ name: z.string().max(100), files: z.array(z.string().max(2000)).max(3600) })).max(10),
  records: z.array(z.object({ type: z.enum(['commit', 'pr', 'review', 'issue']), title: z.string().max(500), url: z.string().url().max(2000), date: z.string().max(100), details: z.string().max(10000).optional() })).max(1000),
  warnings: z.array(z.string().max(2000)).max(50),
});
