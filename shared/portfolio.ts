import { safeUrl, type Analysis, type Claim, type Context, type Source, type AnalysisResponse } from './model';

export const portfolioSections: { category: Claim['category']; title: string; placeholder: string }[] = [
  { category: 'role', title: '담당 역할', placeholder: '직접 담당한 범위와 팀원과 공동으로 진행한 부분을 확인해주세요.' },
  { category: 'action', title: '주요 수행 업무', placeholder: '구현하거나 설계·테스트한 구체적인 내용을 추가해주세요.' },
  { category: 'decision', title: '문제 해결과 의사결정', placeholder: '어떤 문제가 있었고, 어떤 대안 중 무엇을 왜 선택했는지 보완해주세요.' },
  { category: 'result', title: '결과와 정량 활동', placeholder: '실제로 확인한 결과나 측정 기록을 추가해주세요.' },
  { category: 'learning', title: '배운 점과 다음 개선', placeholder: '이번 작업에서 직접 배운 점과 다음에 바꿀 점을 적어주세요.' },
];
export function toPortfolioMarkdown(analysis: Analysis, context: Context, sources: Source[], mode: AnalysisResponse['mode']) {
  const clean = (text: string) => text.replace(/[<>]/g, '').replace(/\r/g, '');
  const parts = [`# ${clean(context.title || analysis.title)}`, `> ${clean(analysis.title)}`, '\n## 프로젝트 개요'];
  parts.push(mode === 'gemini' ? clean(analysis.summary) : `‘${clean(context.title || analysis.title)}’의 작업 기록을 바탕으로 작성한 포트폴리오 초안입니다. 현재는 원문 발췌 기반이며 문장의 다듬기와 개인 역할 확인이 필요합니다.`);
  parts.push(`- 활동 유형: ${context.type}`);
  if (safeUrl(context.url)) parts.push(`- 프로젝트 링크: ${safeUrl(context.url)}`);
  if (sources.some(s => s.isExample)) parts.push('- 체험용 가상 자료로 만든 예시입니다. 실제 성과로 사용하지 마세요.');
  for (const section of portfolioSections) {
    parts.push(`\n## ${section.title}`);
    const claims = analysis.claims.filter(c => c.category === section.category);
    if (!claims.length) parts.push(`[보완 필요] ${section.placeholder}`);
    for (const claim of claims) parts.push(`${claim.basis === 'unconfirmed' ? '[본인 확인 필요] ' : ''}${clean(claim.text)}`);
  }
  const report = sources.find(s => s.github)?.github;
  if (report) {
    const m = report.metrics, unavailable = report.coverage.unavailable ?? [];
    parts.push('\n## GitHub 활동 요약', `대상: ${clean(report.username)} · ${clean(report.branch)} 브랜치 · ${report.since || '시작 제한 없음'} ~ ${report.until || '종료 제한 없음'} (UTC)`,
      `- 수집 범위 내 개인 커밋 ${m.personalCommits}건 / 팀 일반 커밋 ${m.teamCommits}건`,
      `- 작성 PR: ${unavailable.includes('pulls') ? '조회 불가' : m.authoredPRs + '건 (병합 ' + m.mergedPRs + '건)'}`,
      `- 리뷰: ${unavailable.includes('reviews') ? '조회 불가' : m.reviewEvents + '회 / PR ' + m.reviewedPRs + '건'}`,
      `- 변경 파일: ${unavailable.includes('details') ? '조회 불가' : '상세 조회한 개인 커밋 ' + report.coverage.detailsLoaded + '건에서 고유 파일 ' + m.filesChanged + '개'}`,
      `- 조회 표본: 팀 커밋 ${report.coverage.commitsScanned}건 · PR ${report.coverage.prsScanned}건 · 리뷰 대상 PR ${report.coverage.reviewPRsScanned}건 · 이슈 ${report.coverage.issuesScanned}건`,
      ...report.warnings.map(warning => `- 수집 제한: ${clean(warning)}`),
      '※ 위 수치는 수집 범위 내 활동 지표입니다. 커밋 수나 변경량을 프로젝트 전체 기여율·품질로 해석하지 않습니다.');
  }
  const urls = new Set<string>();
  for (const claim of analysis.claims) for (const evidence of claim.evidence) {
    const source = sources.find(s => s.id === evidence.sourceId);
    if (source?.url && safeUrl(source.url)) urls.add(safeUrl(source.url)!);
  }
  for (const record of report?.records.slice(0, 8) ?? []) if (safeUrl(record.url)) urls.add(safeUrl(record.url)!);
  if (urls.size) parts.push('\n## 작업 근거', ...Array.from(urls).map(url => `- ${url}`));
  parts.push('\n## 제출 전 확인', ...analysis.uncertainties.map(s => `- ${clean(s)}`), '- 개인 역할·결과 수치와 최종 표현은 제출 전에 직접 검토해주세요.');
  return parts.join('\n\n');
}
