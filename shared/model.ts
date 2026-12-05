import { z } from 'zod';
import { githubReportSchema } from './github';

export const sourceKinds = ['과제 안내', '초안', '최종 결과물', '피드백', '개인 메모', 'GitHub 협업 기록', '기타'] as const;
export const sourceSchema = z.object({
  id: z.string().min(1).max(100), name: z.string().min(1).max(150),
  kind: z.enum(sourceKinds), content: z.string().min(1).max(30000),
  isExample: z.boolean().optional(),
  url: z.string().url().max(2000).optional(),
  github: githubReportSchema.optional(),
});
export const contextSchema = z.object({
  title: z.string().max(150), url: z.string().max(2000),
  type: z.enum(['해커톤', '대학 수업', '팀 프로젝트']),
});
export const questionSchema = z.object({
  id: z.string().max(100), kind: z.enum(['role', 'decision', 'verification', 'understanding']),
  text: z.string().min(1).max(600), reason: z.string().max(800),
  sourceId: z.string().max(100).optional(), quote: z.string().max(1200).optional(),
});
export const answerSchema = z.object({
  question: questionSchema, text: z.string().max(5000), skipped: z.boolean(),
});
export const claimSchema = z.object({
  id: z.string().max(100), category: z.enum(['role', 'action', 'decision', 'result', 'learning']),
  text: z.string().min(1).max(2500),
  evidence: z.array(z.object({ sourceId: z.string().max(100), quote: z.string().min(1).max(1500) })).max(4),
  basis: z.enum(['source', 'self', 'unconfirmed']),
});
export const analysisSchema = z.object({
  title: z.string().min(1).max(200), summary: z.string().max(1500),
  claims: z.array(claimSchema).min(1).max(10),
  questions: z.array(questionSchema).min(1).max(4),
  uncertainties: z.array(z.string().max(600)).max(8),
});
export const inputSchema = z.object({
  context: contextSchema, sources: z.array(sourceSchema).min(1).max(8),
  answers: z.array(answerSchema).max(2).default([]),
}).superRefine((data, ctx) => {
  if (data.sources.reduce((n, s) => n + s.content.length, 0) > 100000)
    ctx.addIssue({ code: 'custom', message: '전체 자료는 100,000자 이내로 줄여주세요.' });
  if (new Set(data.sources.map(s => s.id)).size !== data.sources.length)
    ctx.addIssue({ code: 'custom', message: '자료 ID가 중복되었습니다.' });
  if (data.context.url && !safeUrl(data.context.url))
    ctx.addIssue({ code: 'custom', message: '프로젝트 링크는 http 또는 https 주소를 입력해주세요.' });
});
export type Source = z.infer<typeof sourceSchema>;
export type Context = z.infer<typeof contextSchema>;
export type Question = z.infer<typeof questionSchema>;
export type Answer = z.infer<typeof answerSchema>;
export type Claim = z.infer<typeof claimSchema>;
export type Analysis = z.infer<typeof analysisSchema>;
export type AnalysisInput = z.infer<typeof inputSchema>;
export type AnalysisResponse = { analysis: Analysis; mode: 'gemini' | 'extractive'; model?: string; citationWarnings: number };
export const categoryNames: Record<Claim['category'], string> = {
  role: '내 담당 범위', action: '문제와 행동', decision: '선택과 이유', result: '확인한 결과', learning: '배운 점',
};
export const basisNames: Record<Claim['basis'], string> = {
  source: '원문 연결', self: '본인 진술', unconfirmed: '추가 확인 필요',
};
export function safeUrl(value: string) {
  try { const url = new URL(value); return ['http:', 'https:'].includes(url.protocol) ? url.href : null; }
  catch { return null; }
}
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
export function validateEvidence(analysis: Analysis, sources: Source[]) {
  let warnings = 0;
  const claims = analysis.claims.map((claim, i) => {
    const evidence = claim.evidence.filter(e => {
      const source = sources.find(s => s.id === e.sourceId);
      const valid = !!source && norm(e.quote).length >= 8 && norm(source.content).includes(norm(e.quote));
      if (!valid) warnings++;
      return valid;
    });
    // A matching excerpt establishes traceability, not authorship or truth.
    return { ...claim, id: `claim-${i + 1}`, evidence,
      basis: claim.basis === 'self' || (claim.basis === 'source' && !evidence.length) ? 'unconfirmed' as const : claim.basis };
  });
  const questions = analysis.questions.map((q, i) => {
    const source = sources.find(s => s.id === q.sourceId);
    const valid = source && q.quote && norm(q.quote).length >= 8 && norm(source.content).includes(norm(q.quote));
    if (q.quote && !valid) warnings++;
    return { ...q, id: `question-${i + 1}`, sourceId: valid ? q.sourceId : undefined, quote: valid ? q.quote : undefined };
  });
  return { analysis: { ...analysis, claims, questions,
    uncertainties: warnings ? [...analysis.uncertainties, '일부 인용이 원문과 일치하지 않아 제거했습니다. 관련 문장은 직접 확인해주세요.'].slice(0, 8) : analysis.uncertainties }, warnings };
}
export function toMarkdown(analysis: Analysis, context: Context, sources: Source[], answers: Answer[], mode: AnalysisResponse['mode'], edited: string[] = []) {
  const md = (s: string) => s.replace(/[<>]/g, '').replace(/\r/g, '');
  const parts = [`# ${md(analysis.title)}`, `> ${md(analysis.summary)}`,
    `- 활동 유형: ${context.type}`, `- 정리 방식: ${mode === 'gemini' ? 'Gemini 기반 초안 · 사용자 검토 필요' : '자료 발췌 체험 · AI 분석 아님'}`];
  if (sources.some(s => s.isExample)) parts.push('- 체험용 가상 자료 포함: 실제 사용자 성과가 아닙니다.');
  if (safeUrl(context.url)) parts.push(`- 프로젝트: ${safeUrl(context.url)}`);
  for (const claim of analysis.claims) {
    parts.push(`\n## ${categoryNames[claim.category]}`, md(claim.text),
      `상태: ${basisNames[claim.basis]}${edited.includes(claim.id) ? ' · 사용자 수정(연결된 원문과 재대조 필요)' : ''}`);
    for (const e of claim.evidence) {
      const source = sources.find(s => s.id === e.sourceId);
      if (source) parts.push(`근거: ${md(source.name)}${source.url && safeUrl(source.url) ? ` · ${safeUrl(source.url)}` : ''}\n> ${md(e.quote).replace(/\n/g, '\n> ')}`);
    }
  }
  parts.push('\n## 더 확인할 것', ...analysis.uncertainties.map(s => `- ${md(s)}`));
  const unanswered = analysis.questions.filter(q => !answers.some(a => a.question.kind === q.kind));
  if (unanswered.length) parts.push('\n## 아직 답하지 않은 질문', ...unanswered.map(q => `- ${md(q.text)}\n  질문 이유: ${md(q.reason)}`));
  if (answers.length) {
    parts.push('\n## 확인 대화');
    for (const a of answers) parts.push(`\n**질문:** ${md(a.question.text)}`, `**답변:** ${a.skipped ? '아직 확인하지 못함' : md(a.text)}`);
  }
  parts.push('\n## 원본 자료', ...sources.map(s => `- ${md(s.name)} (${s.kind})`),
    '\n※ 원문 연결은 자료에 해당 문구가 있다는 뜻이며 개인 기여나 주장의 진실성을 검증하지 않습니다. 본인 진술과 미확인 내용을 구분해 사용하세요.');
  for (const s of sources.filter(s => s.github)) {
    const r = s.github!;
    const quantity = (section: string, n: number, unit: string) => r.coverage.unavailable?.includes(section) ? '조회 불가' : `${n}${unit}`;
    parts.push('\n## GitHub 활동 집계', `- 저장소: ${r.url}\n- 대상 계정: ${md(r.username)}\n- 브랜치: ${md(r.branch)}\n- 기간(UTC): ${md(r.since || '제한 없음')} ~ ${md(r.until || '제한 없음')}\n- 수집 시각: ${md(r.collectedAt)}`,
      `- 수집 범위 내 개인 커밋: ${r.metrics.personalCommits} / 팀 커밋 ${r.metrics.teamCommits} (${r.metrics.commitShare === null ? '비율 계산 불가' : r.metrics.commitShare + '%'})\n- 작성 PR ${quantity('pulls', r.metrics.authoredPRs, '건')}, 그중 병합 ${quantity('pulls', r.metrics.mergedPRs, '건')}\n- 리뷰 제출 ${quantity('reviews', r.metrics.reviewEvents, '회')} / PR ${quantity('reviews', r.metrics.reviewedPRs, '건')}\n- 작성 이슈 ${quantity('issues', r.metrics.authoredIssues, '건')}`,
      r.coverage.unavailable?.includes('details') ? '- 커밋 상세 정보 조회 실패: 변경량·파일 수 확인 불가' : `- 상세 수집한 커밋 ${r.coverage.detailsLoaded}건에서 +${r.metrics.additions} / -${r.metrics.deletions}줄, 고유 변경 파일 ${r.metrics.filesChanged}개`,
      `- 팀 커밋 조회 ${r.coverage.commitsScanned}건 · PR 조회 ${r.coverage.prsScanned}건 · 리뷰 대상 PR ${r.coverage.reviewPRsScanned}건 · 이슈 조회 ${r.coverage.issuesScanned}건`,
      ...r.warnings.map(w => `- 제한: ${md(w)}`),
      '\n※ 커밋 비중과 변경 줄 수는 코드 활동 지표이며 프로젝트의 전체 기여율·품질·개인 역량을 뜻하지 않습니다. 역할은 기록에서 추정한 후보이며 본인 확인이 필요합니다.');
    if (r.records.length) parts.push('\n## GitHub 작업 근거 링크', ...r.records.filter(record => safeUrl(record.url)).map(record => `- [${md(record.type)}] ${md(record.title)} · ${md(record.date)}\n  ${safeUrl(record.url)}`));
  }
  return parts.join('\n\n');
}
