import { useState } from 'react';
import { Github, GitCommitHorizontal, GitPullRequest, MessageSquare, Code2, Link2, LoaderCircle, ChevronDown, ExternalLink } from 'lucide-react';
import { githubInputSchema, type GitHubReport } from '../shared/github';
import type { Source } from '../shared/model';

export function GitHubImport({ url, setUrl, disabled, onBusy, onImported, onError }: {
  url: string; setUrl: (url: string) => void; disabled: boolean;
  onBusy: (busy: boolean, controller?: AbortController) => void; onImported: (sources: Source[], report: GitHubReport) => void; onError: (message: string) => void;
}) {
  const [username, setUsername] = useState('');
  const [branch, setBranch] = useState('');
  const [since, setSince] = useState('');
  const [until, setUntil] = useState('');
  const [loading, setLoading] = useState(false);
  async function collect() {
    const parsed = githubInputSchema.safeParse({ url: url.trim(), username: username.trim(), branch, since, until });
    if (!parsed.success) return onError(parsed.error.issues[0]?.message || '입력 내용을 확인해주세요.');
    const abort = new AbortController(); const timer = setTimeout(() => abort.abort(), 55000);
    onError(''); setLoading(true); onBusy(true, abort);
    try {
      const response = await fetch('/api/github/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(parsed.data), signal: abort.signal });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'GitHub 기록을 불러오지 못했습니다.');
      onImported(data.sources, data.report);
    } catch (error) {
      onError(error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name) ? 'GitHub 수집 시간이 초과됐습니다. 입력은 유지되어 있으니 다시 시도해주세요.' : error instanceof Error ? error.message : 'GitHub 기록을 불러오지 못했습니다.');
    } finally { clearTimeout(timer); setLoading(false); onBusy(false); }
  }
  return <section className="panel github-import"><div className="section-heading"><span className="section-icon"><Github size={21}/></span><div><h2>링크에서 내 작업 경험 가져오기</h2><p>공개 저장소의 커밋·PR·리뷰·이슈를 실제로 읽어요.</p></div><span className="subtle-badge">GitHub</span></div>
    <label className="field-label" htmlFor="github-repo">GitHub 저장소 링크</label><div className="input-with-icon"><Link2 size={16}/><input id="github-repo" placeholder="https://github.com/소유자/저장소" value={url} disabled={disabled} onChange={e => setUrl(e.target.value)} maxLength={2000}/></div>
    <label className="field-label" htmlFor="github-user">기록을 정리할 내 GitHub 계정</label><input id="github-user" placeholder="예: Hypthon (프로필의 사용자명)" value={username} disabled={disabled} onChange={e => setUsername(e.target.value)} maxLength={39}/>
    <p className="field-help">저장소 소유자와 내가 작업한 계정은 다를 수 있어요. 계정 연결은 본인 인증을 뜻하지 않습니다.</p>
    <details className="github-options"><summary>브랜치·기간 지정 <ChevronDown size={15}/></summary><label className="field-label" htmlFor="github-branch">브랜치 <span>비워두면 기본 브랜치</span></label><input id="github-branch" placeholder="예: main, feat/my-work" value={branch} disabled={disabled} onChange={e => setBranch(e.target.value)} maxLength={200}/><div className="github-date-fields"><div><label className="field-label" htmlFor="github-since">시작일 (UTC)</label><input id="github-since" type="date" placeholder="YYYY-MM-DD" value={since} disabled={disabled} onChange={e => setSince(e.target.value)}/></div><div><label className="field-label" htmlFor="github-until">종료일 (UTC)</label><input id="github-until" type="date" placeholder="YYYY-MM-DD" value={until} disabled={disabled} onChange={e => setUntil(e.target.value)}/></div></div></details>
    <button className="button primary full" disabled={disabled || !url.trim() || !username.trim()} onClick={collect}>{loading ? <LoaderCircle size={17} className="spin"/> : <Github size={17}/>} {loading ? '실제 협업 기록 수집 중…' : '협업 기록 가져오기'}</button>
    <p className="field-help">커밋 수·변경 줄 수를 성과나 전체 기여율로 환산하지 않아요. 다른 서비스 링크는 현재 첨부만 지원합니다.</p>
  </section>;
}

export function GitHubActivity({ report: r }: { report: GitHubReport }) {
  const m = r.metrics;
  const [recordsOpen, setRecordsOpen] = useState(false);
  const unavailable = r.coverage.unavailable ?? [];
  return <section className="panel github-activity"><div className="section-heading"><span className="section-icon"><Github size={21}/></span><div><h2>GitHub에서 확인한 활동</h2><p>{r.repository} · {r.username}</p></div></div>
    <div className="github-scope"><span>브랜치 <strong>{r.branch}</strong></span><span>{r.since || '시작 제한 없음'} ~ {r.until || '종료 제한 없음'} · UTC</span></div>
    <div className="github-metrics">
      <div><GitCommitHorizontal size={18}/><strong>{m.personalCommits}<small>건</small></strong><span>개인 일반 커밋</span></div>
      <div><GitPullRequest size={18}/><strong>{unavailable.includes('pulls') ? '—' : m.authoredPRs}<small>건</small></strong><span>{unavailable.includes('pulls') ? 'PR 조회 불가' : `작성 PR · 병합 ${m.mergedPRs}건`}</span></div>
      <div><MessageSquare size={18}/><strong>{unavailable.includes('reviews') ? '—' : m.reviewEvents}<small>회</small></strong><span>{unavailable.includes('reviews') ? '리뷰 조회 불가' : `리뷰 제출 · PR ${m.reviewedPRs}건`}</span></div>
      <div><Code2 size={18}/><strong>{unavailable.includes('details') ? '—' : m.filesChanged}<small>개</small></strong><span>{unavailable.includes('details') ? '변경 파일 조회 불가' : '상세 조회한 고유 변경 파일'}</span></div>
    </div>
    <p className="github-share">수집 범위 내 커밋 비중 <strong>{m.commitShare === null ? '계산 불가' : `${m.commitShare}%`}</strong> <span>개인 {m.personalCommits} / 팀 {m.teamCommits}건 · 프로젝트 전체 기여율 아님</span></p>
    <p className="github-detail-scope">{unavailable.includes('details') ? '커밋 상세 조회 실패로 변경량을 확인하지 못했습니다.' : `변경량 +${m.additions.toLocaleString()} / -${m.deletions.toLocaleString()}줄: 개인 커밋 ${r.coverage.matchingCommits}건 중 상세 수집한 ${r.coverage.detailsLoaded}건의 합계입니다.`} 이슈 작성 {unavailable.includes('issues') ? '조회 불가' : m.authoredIssues + '건'}.</p>
    {r.areas.length > 0 && <div className="github-areas"><h3>변경 파일로 본 역할 후보 <span>본인 확인 필요</span></h3>{r.areas.map(a => <div key={a.name}><strong>{a.name}</strong><span>{a.files.slice(0, 3).join(' · ')}{a.files.length > 3 ? ` 외 ${a.files.length - 3}개` : ''}</span></div>)}</div>}
    <details className="github-records" onToggle={e => setRecordsOpen(e.currentTarget.open)}><summary>수집한 개인 작업 기록 {r.records.length}개 보기<ChevronDown size={15}/></summary>{recordsOpen && <>{!r.records.length && <p>현재 범위에서 해당 계정의 작업 기록을 찾지 못했어요. 계정·브랜치·기간을 확인해주세요.</p>}{r.records.map((record, i) => <a key={i} href={record.url} target="_blank" rel="noreferrer"><span className="subtle-badge">{record.type}</span><span><strong>{record.title}</strong><small>{record.date?.slice(0, 10)}</small></span><ExternalLink size={14}/></a>)}</>}</details>
    <details className="github-coverage"><summary>조회 범위와 해석 기준 확인<ChevronDown size={15}/></summary><p>팀 커밋 {r.coverage.commitsScanned}건{!r.coverage.commitPagesComplete ? ' (일부)' : ''} · PR {r.coverage.prsScanned}건{!r.coverage.prPagesComplete ? ' (일부)' : ''} · 리뷰 대상 PR {r.coverage.reviewPRsScanned}건 · 이슈 API {r.coverage.issuesScanned}건{!r.coverage.issuePagesComplete ? ' (일부)' : ''}</p><p>제외: merge 커밋 {r.coverage.excludedMergeCommits}건 · 봇 {r.coverage.excludedBots}건. 계정 미연결 작성자 커밋 {r.coverage.unlinkedAuthors}건은 팀 분모에 포함됩니다.</p><ul>{r.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul><p>수집 시각: {r.collectedAt}</p></details>
  </section>;
}
