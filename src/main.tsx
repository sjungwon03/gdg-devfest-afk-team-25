import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowUpRight, BookOpen, Check, CheckCheck, ChevronDown, ChevronRight, CircleHelp, Clipboard, Clock3, Download, FileCheck2, FilePlus2, FileText, FolderOpen, Layers3, Link2, LoaderCircle, MessageCircle, MoreHorizontal, Pencil, Plus, Quote, RotateCcw, ShieldCheck, Sparkles, Upload, X } from 'lucide-react';
import { basisNames, categoryNames, safeUrl, sourceKinds, toMarkdown, type AnalysisResponse, type Answer, type Claim, type Context, type Question, type Source } from '../shared/model';
import { exampleContext, exampleSources } from '../shared/examples';
import { GitHubImport, GitHubActivity } from './GitHubImport';
import type { GitHubReport } from '../shared/github';
import { toPortfolioMarkdown } from '../shared/portfolio';
import './style.css';

type Step = 'sources' | 'interview' | 'result';
type Stored = { context: Context; sources: Source[]; result: AnalysisResponse | null; answers: Answer[]; step: Step; edited: string[] };
const blankContext: Context = { title: '', url: '', type: '해커톤' };
const storageKey = 'ownwhy-draft-v1';
function readSaved(): Stored | null {
  try {
    const data = JSON.parse(sessionStorage.getItem(storageKey) || 'null');
    if (data && data.version === 1 && Array.isArray(data.sources) && data.context && ['sources', 'interview', 'result'].includes(data.step)) return data;
  } catch { /* Browser storage can be unavailable. Work in memory. */ }
  return null;
}
async function api<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  const data = await response.json().catch(() => ({ error: '서버 응답을 읽지 못했습니다.' }));
  if (!response.ok) throw new Error(data.error || '요청을 처리하지 못했습니다.');
  return data;
}
function App() {
  const [saved] = useState(readSaved);
  const [context, setContext] = useState<Context>(saved?.context ?? blankContext);
  const [sources, setSources] = useState<Source[]>(saved?.sources ?? []);
  const [result, setResult] = useState<AnalysisResponse | null>(saved?.result ?? null);
  const [answers, setAnswers] = useState<Answer[]>(saved?.answers ?? []);
  const [step, setStep] = useState<Step>(saved?.step ?? 'sources');
  const [edited, setEdited] = useState<string[]>(saved?.edited ?? []);
  const [mode, setMode] = useState<'gemini' | 'extractive' | 'checking'>('checking');
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [busy, setBusy] = useState<'analysis' | 'answer' | 'upload' | 'github' | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [modal, setModal] = useState(false);
  const [sourceForm, setSourceForm] = useState({ name: '', kind: '개인 메모' as Source['kind'], content: '' });
  const [expandedSource, setExpandedSource] = useState<string | null>(null);
  const [evidenceSource, setEvidenceSource] = useState<{ id: string; quote?: string } | null>(null);
  const [answerText, setAnswerText] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [markdownOpen, setMarkdownOpen] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const controller = useRef<AbortController | null>(null);
  const uploadController = useRef<AbortController | null>(null);
  const inputSignature = useRef(JSON.stringify({ context, sources }));
  const current = result?.analysis.questions.find(q => !answers.some(a => a.question.kind === q.kind)) ?? result?.analysis.questions.find(q => !answers.some(a => a.question.text === q.text));
  const totalChars = sources.reduce((n, s) => n + s.content.length, 0);
  const example = sources.some(s => s.isExample);
  const source = sources.find(s => s.id === evidenceSource?.id);
  const githubReport = sources.find(s => s.github)?.github;
  function importedGitHub(additions: Source[], report: GitHubReport) {
    const retained = sources.filter(s => s.kind !== 'GitHub 협업 기록');
    if (retained.length + additions.length > 8 || retained.reduce((n, s) => n + s.content.length, 0) + additions.reduce((n, s) => n + s.content.length, 0) > 100000) {
      setError('기존 자료와 합쳐 수집 한도를 초과했습니다. 자료를 줄이거나 새 경험으로 시작해주세요.'); return;
    }
    setSources([...retained, ...additions]);
    setContext(old => ({ ...old, title: old.title || report.repository, url: report.url, type: '팀 프로젝트' }));
    setToast(`${report.username} 계정의 협업 기록을 실제로 수집했어요. 집계 범위를 확인해주세요.`);
  }

  useEffect(() => {
    const next = JSON.stringify({ context, sources });
    if (inputSignature.current !== next) {
      inputSignature.current = next;
      // Edited source material must never retain a card attributed to the old text.
      setResult(null); setAnswers([]); setEdited([]); setAnswerText(''); setEditing(null);
    }
  }, [context, sources]);

  useEffect(() => {
    fetch('/api/health').then(r => { if (!r.ok) throw new Error(); return r.json(); }).then(d => setMode(d.mode)).catch(() => setError('서버에 연결하지 못했습니다. 연결을 확인한 뒤 새로고침해주세요.'));
    return () => { controller.current?.abort(); uploadController.current?.abort(); };
  }, []);
  useEffect(() => {
    try { sessionStorage.setItem(storageKey, JSON.stringify({ version: 1, context, sources, result, answers, step, edited })); } catch { /* Keep working if storage is full. */ }
  }, [context, sources, result, answers, step, edited]);
  useEffect(() => { if (!toast) return; const timer = setTimeout(() => setToast(''), 4000); return () => clearTimeout(timer); }, [toast]);
  useEffect(() => {
    if (!busy) return;
    setSeconds(0); const timer = setInterval(() => setSeconds(s => s + 1), 1000);
    return () => clearInterval(timer);
  }, [busy]);
  useEffect(() => { if (!modal && !source && !markdownOpen) return;
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') { setModal(false); setEvidenceSource(null); setMarkdownOpen(false); } };
    document.addEventListener('keydown', handler); return () => document.removeEventListener('keydown', handler);
  }, [modal, source, markdownOpen]);

  function reset() {
    if (busy) return;
    if (sources.length && !window.confirm('현재 탭의 작업을 비우고 새로 시작할까요? 필요한 카드는 먼저 내보내주세요.')) return;
    controller.current?.abort(); setContext(blankContext); setSources([]); setResult(null); setAnswers([]); setStep('sources'); setEdited([]); setError(''); setAnswerText('');
  }
  function loadExample() {
    if (busy) return;
    if (sources.length && !window.confirm('현재 자료를 체험용 자료로 바꿀까요?')) return;
    setContext(exampleContext); setSources(exampleSources()); setResult(null); setAnswers([]); setEdited([]); setError(''); setExpandedSource(null);
    setToast('체험용 과제 안내·초안·피드백·최종본을 불러왔어요.');
  }
  function addText() {
    if (!sourceForm.name.trim() || !sourceForm.content.trim()) return;
    if (sources.length >= 8 || totalChars + sourceForm.content.length > 100000) return setError('자료는 최대 8개, 전체 100,000자까지 추가할 수 있습니다.');
    setSources(old => [...old, { ...sourceForm, id: crypto.randomUUID(), name: sourceForm.name.trim(), content: sourceForm.content.trim() }]);
    setModal(false); setSourceForm({ name: '', kind: '개인 메모', content: '' }); setError('');
  }
  async function upload(files: FileList | File[]) {
    if (busy || !files.length) return;
    const list = Array.from(files);
    if (list.length > 4 || sources.length + list.length > 8) return setError('한 번에 4개, 전체 8개의 자료까지 추가할 수 있습니다.');
    if (list.some(f => f.size > 5 * 1024 * 1024)) return setError('파일당 최대 5MB까지 올릴 수 있습니다.');
    if (list.some(f => !/\.(txt|md|csv|pdf|docx)$/i.test(f.name))) return setError('TXT, MD, CSV, PDF, DOCX 파일을 선택해주세요.');
    const form = new FormData(); list.forEach(f => form.append('files', f));
    const abort = new AbortController(); uploadController.current = abort;
    const timeout = setTimeout(() => abort.abort(), 45000);
    setBusy('upload'); setError('');
    try {
      const response = await fetch('/api/extract', { method: 'POST', body: form, signal: abort.signal });
      const data = await response.json(); if (!response.ok) throw new Error(data.error);
      const additions: Source[] = data.files.map((f: { name: string; content: string }) => ({ ...f, id: crypto.randomUUID(), kind: '기타' }));
      if (totalChars + additions.reduce((n, s) => n + s.content.length, 0) > 100000) throw new Error('전체 자료가 100,000자를 초과합니다. 필요한 부분만 추가해주세요.');
      setSources(old => [...old, ...additions]); setToast(`${additions.length}개 자료의 텍스트를 읽었어요. 자료 종류를 지정해주세요.`);
    } catch (e) { setError(e instanceof Error && e.name === 'AbortError' ? '파일 읽기가 취소되었거나 시간이 초과됐습니다.' : e instanceof Error ? e.message : '파일을 읽지 못했습니다.'); }
    finally { clearTimeout(timeout); setBusy(null); uploadController.current = null; if (fileRef.current) fileRef.current.value = ''; }
  }
  async function run(nextAnswers: Answer[] = []) {
    if (busy) return;
    if (!sources.length) return setError('자료를 하나 이상 추가하거나 예시 자료를 불러와주세요.');
    if (sources.some(s => !s.content.trim() || !s.name.trim())) return setError('자료 이름과 내용을 확인해주세요.');
    if (context.url && !safeUrl(context.url)) return setError('프로젝트 링크는 http 또는 https 주소를 입력해주세요.');
    const abort = new AbortController(); controller.current = abort;
    const timeout = setTimeout(() => abort.abort(), 55000);
    setBusy(nextAnswers.length ? 'answer' : 'analysis'); setError('');
    try {
      const data = await api<AnalysisResponse>('/api/analyze', { context, sources, answers: nextAnswers }, abort.signal);
      if (abort.signal.aborted) return;
      const preservedIds: string[] = [];
      // Keep manual corrections when a later interview answer regenerates the card.
      if (nextAnswers.length && result && edited.length) {
        const signature = (c: Claim) => `${c.category}:${c.evidence.map(e => e.sourceId).sort().join(',')}`;
        for (const old of result.analysis.claims.filter(c => edited.includes(c.id))) {
          const target = data.analysis.claims.find(c => signature(c) === signature(old));
          if (target) { target.text = old.text; target.evidence = old.evidence; target.basis = old.basis; preservedIds.push(target.id); }
          else { const id = `manual-${crypto.randomUUID()}`; data.analysis.claims.push({ ...old, id }); preservedIds.push(id); }
        }
      }
      setResult(data); setAnswers(nextAnswers); setEdited(preservedIds); setEditing(null); setAnswerText('');
      setStep(nextAnswers.length === 1 ? 'interview' : 'result');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e) { if (!abort.signal.aborted) setError(e instanceof Error ? e.message : '분석하지 못했습니다. 다시 시도해주세요.');
      else if (controller.current === abort) setError('분석이 취소되었거나 시간이 초과됐어요. 자료와 작성한 답변은 유지됩니다.'); }
    finally { clearTimeout(timeout); if (controller.current === abort) { setBusy(null); controller.current = null; } }
  }
  function submitAnswer(skipped = false) {
    if (!current || (!skipped && !answerText.trim())) return;
    run([...answers, { question: current, text: skipped ? '' : answerText.trim(), skipped }]);
  }
  function exportFile(includeEvidence = false) {
    if (!result) return;
    const blob = new Blob(['\ufeff' + (includeEvidence ? toMarkdown(result.analysis, context, sources, answers, result.mode, edited) : toPortfolioMarkdown(result.analysis, context, sources, result.mode))], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = url;
    a.download = `${result.analysis.title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').slice(0, 60) || '나의 경험'}-ownwhy.md`;
    a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); setToast(includeEvidence ? '원문과 확인 대화가 담긴 검토 기록을 내보냈어요.' : '포트폴리오 초안을 Markdown으로 내보냈어요.');
  }
  async function copyMarkdown() {
    if (!result) return;
    try { await navigator.clipboard.writeText(toPortfolioMarkdown(result.analysis, context, sources, result.mode)); setToast('Markdown을 복사했어요.'); }
    catch { setMarkdownOpen(true); }
  }
  function editClaim(id: string, text: string) {
    if (!result) return;
    setResult({ ...result, analysis: { ...result.analysis, claims: result.analysis.claims.map(c => c.id === id ? { ...c, text } : c) } });
    setEdited(old => old.includes(id) ? old : [...old, id]);
  }
  const stepNumber = step === 'sources' ? 0 : step === 'result' ? 1 : 2;
  const effectiveMode = result?.mode ?? mode;

  return <div className="app-shell">
    <aside className="sidebar">
      <a className="brand" href="/" onClick={e => { e.preventDefault(); if (!busy) setStep('sources'); }}><span className="brand-icon"><span>ω</span></span>ownwhy<span className="brand-period">.</span></a>
      <div className="workspace-tag"><span className="workspace-avatar">W</span><span>나의 워크스페이스<small>경험이 쌓이는 공간</small></span></div>
      <p className="nav-caption">WORKSPACE</p>
      <button className={`nav-item ${step === 'sources' ? 'active' : ''}`} onClick={() => !busy && setStep('sources')} disabled={!!busy}><FolderOpen size={18}/>경험 만들기<span className="nav-plus">+</span></button>
      <button className={`nav-item ${step === 'interview' ? 'active' : ''}`} onClick={() => setStep('interview')} disabled={!result || !!busy}><MessageCircle size={18}/>확인 대화{answers.length > 0 && <span className="nav-count">{answers.length}</span>}</button>
      <button className={`nav-item ${step === 'result' ? 'active' : ''}`} onClick={() => setStep('result')} disabled={!result || !!busy}><FileCheck2 size={18}/>나의 포트폴리오</button>
      <div className="sidebar-bottom"><div className="sidebar-note"><Quote size={22}/><p>결과물은 함께 만들어도,<br/>경험은 나의 것이니까.</p><span>MAKE IT YOUR STORY</span></div><div className="privacy-note"><ShieldCheck size={15}/><span>현재 탭에 임시 저장<br/><small>서버에는 기록을 저장하지 않아요</small></span></div></div>
    </aside>
    <div className="main-shell">
      <header className="topbar"><div className="breadcrumb"><span>워크스페이스</span><ChevronRight size={14}/><strong>{step === 'sources' ? '새로운 경험' : step === 'interview' ? '확인 대화' : '경험 카드'}</strong></div><div className="topbar-right"><span className={`mode-badge ${effectiveMode === 'gemini' ? 'ai' : ''}`}><span/>{effectiveMode === 'gemini' ? 'Gemini 연결' : effectiveMode === 'checking' ? '연결 확인 중' : '자료 발췌 체험'}</span><button className="icon-button" title="새 경험 시작" aria-label="새 경험 시작" onClick={reset} disabled={!!busy}><Plus size={19}/></button><span className="user-avatar">나</span></div></header>
      <main>
        <div className="page-heading"><div><div className="eyebrow"><span/>YOUR WORK. YOUR WHY.</div><h1>{step === 'sources' ? <>작업 기록만 넣으세요.<br/><span>포트폴리오로 만들어드릴게요.</span></> : step === 'interview' ? <>기록에 없는 이유를,<br/><span>나의 말로 채워볼까요?</span></> : <>다음 기회에 바로 꺼내 쓸<br/><span>나의 포트폴리오 초안이에요.</span></>}</h1><p>{step === 'sources' ? '작업 링크와 자료를 넣으면, 담당 역할과 수행 업무가 담긴 포트폴리오를 대신 작성해드려요.' : step === 'interview' ? '자료에서 찾은 이야기예요. 중요한 빈틈만 확인하고, 모르는 부분은 솔직하게 남겨도 괜찮아요.' : '확인한 사실과 남은 질문을 함께 가져가세요. 다음 포트폴리오의 시작점이 됩니다.'}</p></div><div className="time-pill"><Clock3 size={16}/><div>경험 하나부터<small>3분 체험을 목표로 설계했어요</small></div></div></div>
        <nav className="steps" aria-label="경험 정리 단계">{[{ title: '자료 모으기', sub: '흩어진 결과물 연결', icon: Layers3, step: 'sources' }, { title: '포트폴리오 완성', sub: '초안 확인과 Markdown', icon: FileCheck2, step: 'result' }, { title: '질문으로 보완', sub: '선택 사항 · 이유와 근거 확인', icon: MessageCircle, step: 'interview' }].map((s, i) => <button key={s.step} className={`step ${i === stepNumber ? 'current' : i < stepNumber ? 'complete' : ''}`} disabled={!!busy || (i > 0 && !result)} onClick={() => setStep(s.step as Step)}><span className="step-index">{i < stepNumber ? <Check size={17}/> : <s.icon size={18}/>}</span><span><strong>{s.title}</strong><small>{s.sub}</small></span>{i < 2 && <ChevronRight className="step-chevron" size={17}/>}</button>)}</nav>
        {error && <div className="alert error" role="alert"><CircleHelp size={18}/><span>{error}</span><button aria-label="오류 안내 닫기" onClick={() => setError('')}><X size={16}/></button></div>}
        {effectiveMode === 'extractive' && <div className="preview-notice"><CircleHelp size={15}/><span>지금은 원문 발췌 체험 모드예요. Gemini 키를 연결하면 자료 간 비교와 답변에 따른 질문을 AI가 생성합니다.</span></div>}
        {busy && <div className="loading-banner" role="status" aria-live="polite"><LoaderCircle className="spin" size={20}/><div><strong>{busy === 'github' ? 'GitHub의 실제 커밋·협업 기록을 수집하고 있어요' : busy === 'upload' ? '파일에서 텍스트를 읽고 있어요' : busy === 'answer' ? '답변을 반영하고 다음 빈틈을 살피고 있어요' : effectiveMode === 'gemini' ? '자료를 연결해 경험을 찾고 있어요' : '자료에서 경험의 단서를 발췌하고 있어요'}</strong><small>{seconds}초 경과 · {seconds > 20 ? '조금 더 걸리고 있어요. 자료와 작성한 답변은 유지됩니다.' : '원문에 없는 성과나 개인 역할은 만들지 않아요.'}</small></div><button className="button ghost small" onClick={() => { controller.current?.abort(); uploadController.current?.abort(); }}>취소</button></div>}
        {step === 'sources' ? <div className="workspace-grid">
          <div className="input-column">
            <section className="panel context-panel"><div className="section-heading"><span className="section-icon"><BookOpen size={19}/></span><div><h2>어떤 경험을 남길까요?</h2><p>활동 하나, 과제 하나부터 시작해보세요.</p></div><span className="optional-tag">선택 입력</span></div>
              <div className="type-picker">{(['해커톤', '대학 수업', '팀 프로젝트'] as Context['type'][]).map(t => <button key={t} disabled={!!busy} className={context.type === t ? 'selected' : ''} onClick={() => setContext({ ...context, type: t })}>{t}</button>)}</div>
              <label className="field-label" htmlFor="project-title">활동 이름</label><input id="project-title" value={context.title} maxLength={150} placeholder="예: HCI 수업 캠퍼스 길찾기 프로젝트" disabled={!!busy} onChange={e => setContext({ ...context, title: e.target.value })}/>
              <label className="field-label" htmlFor="project-link">결과물 링크 <span>선택</span></label><div className="input-with-icon"><Link2 size={16}/><input id="project-link" type="url" value={context.url} maxLength={2000} placeholder="https://github.com/팀/프로젝트" disabled={!!busy} onChange={e => setContext({ ...context, url: e.target.value })}/></div><p className="field-help">GitHub 저장소는 아래에서 협업 기록을 가져올 수 있어요. 다른 서비스 링크는 카드에 첨부됩니다.</p>
            </section>
            <GitHubImport url={context.url} setUrl={url => setContext({ ...context, url })} disabled={!!busy} onBusy={(value, abort) => { controller.current = abort ?? null; setBusy(value ? 'github' : null); }} onImported={importedGitHub} onError={setError}/>
            {githubReport && <GitHubActivity report={githubReport}/>}
            <section className="panel sources-panel"><div className="section-heading"><span className="section-icon"><Layers3 size={19}/></span><div><h2>흩어진 자료를 모아주세요</h2><p>초안과 최종본, 받은 피드백을 함께 넣으면 좋아요.</p></div><span className="source-count">{sources.length}<span> / 8</span></span></div>
              <div className={`dropzone ${dragging ? 'dragging' : ''}`} onDragOver={e => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={e => { e.preventDefault(); setDragging(false); upload(e.dataTransfer.files); }}><div className="upload-icon"><Upload size={24}/></div><h3>결과물 속에 경험의 단서가 있어요</h3><p>파일을 끌어놓거나, 텍스트를 직접 붙여넣으세요.</p><div className="drop-actions"><button className="button secondary small" disabled={!!busy || sources.length >= 8} onClick={() => fileRef.current?.click()}><FilePlus2 size={16}/>파일 선택</button><button className="button ghost small" disabled={!!busy || sources.length >= 8} onClick={() => setModal(true)}><Clipboard size={15}/>텍스트 붙여넣기</button></div><span className="file-types">PDF · DOCX · TXT · MD · CSV / 파일당 5MB</span><input ref={fileRef} className="sr-only" aria-label="자료 파일 업로드" type="file" multiple accept=".pdf,.docx,.txt,.md,.csv" onChange={e => e.target.files && upload(e.target.files)}/></div>
              {sources.length > 0 && <div className="source-list">{sources.map(s => <article className="source-item" key={s.id}><div className="source-row"><span className="file-icon"><FileText size={19}/></span><div className="source-name"><strong>{s.name}</strong><small>{s.content.length.toLocaleString()}자{ s.isExample ? ' · 체험용 가상 자료' : ''}</small></div><div className="kind-select"><select aria-label={`${s.name} 자료 종류`} disabled={!!busy || s.kind === 'GitHub 협업 기록'} value={s.kind} onChange={e => setSources(old => old.map(x => x.id === s.id ? { ...x, kind: e.target.value as Source['kind'] } : x))}>{sourceKinds.map(k => <option key={k}>{k}</option>)}</select><ChevronDown size={13}/></div><button className="icon-button" aria-label={`${s.name} 내용 확인`} title="내용 확인" disabled={!!busy} onClick={() => setExpandedSource(expandedSource === s.id ? null : s.id)}><ChevronDown size={17}/></button><button className="icon-button remove" aria-label={`${s.name} 삭제`} title="자료 삭제" disabled={!!busy} onClick={() => setSources(old => old.filter(x => x.id !== s.id))}><X size={16}/></button></div>{expandedSource === s.id && <textarea className="source-editor" aria-label={`${s.name} 원문 편집`} placeholder="자료의 원문을 입력해주세요" maxLength={30000} value={s.content} readOnly={s.kind === 'GitHub 협업 기록'} disabled={!!busy} onChange={e => setSources(old => old.map(x => x.id === s.id ? { ...x, content: e.target.value } : x))}/>}</article>)}</div>}
              <div className="example-box"><span className="example-spark"><Sparkles size={18}/></span><div><strong>먼저 가볍게 경험해보세요</strong><p>수업 과제의 초안·피드백·최종본이 준비되어 있어요.</p></div><button className="button example-button small" onClick={loadExample} disabled={!!busy}>예시 자료 불러오기</button></div>
              <div className="source-footer"><ShieldCheck size={14}/><span>파일은 텍스트 추출 후 서버에 저장하지 않아요. 분석 시 추출한 내용이 Gemini로 전송됩니다.</span></div>
            </section>
            <div className="primary-action"><p>{sources.length ? <><strong>{sources.length}개 자료</strong> · {totalChars.toLocaleString()}자 준비됨</> : '자료 하나만 있어도 시작할 수 있어요.'}</p><button className="button primary" disabled={!sources.length || !!busy || totalChars > 100000} onClick={() => run()}><Sparkles size={18}/>{busy === 'analysis' ? '포트폴리오 작성 중…' : '포트폴리오 초안 만들기'}</button></div>
          </div>
          <aside className="guide-column"><section className="guide-card"><span className="overline">FROM FILES TO YOUR STORY</span><h2>정리에서 끝나지 않는<br/>나의 경험 기록.</h2><div className="story-illustration" aria-hidden="true"><div className="mini-document back"><span/><span/><span/></div><div className="mini-document front"><span className="mini-label"><Sparkles size={12}/> MY PORTFOLIO</span><strong>나의 선택, 나의 이유</strong><span/><span/><div className="mini-tags"><b>원문 연결</b><b>본인 확인</b></div></div><div className="floating-quote"><Quote size={17}/></div></div><div className="guide-point"><span><FileText size={17}/></span><div><strong>자료에서 경험을 발견해요</strong><p>무엇을 만들었고, 어떻게 달라졌는지<br/>기록 속 단서를 연결합니다.</p></div></div><div className="guide-point"><span><MessageCircle size={17}/></span><div><strong>중요한 이유만 되물어요</strong><p>내 역할과 선택의 이유를 확인하고<br/>아직 모르는 부분은 남겨둡니다.</p></div></div><div className="guide-point"><span><Download size={17}/></span><div><strong>다음 기회의 시작점으로</strong><p>근거와 대화가 담긴 카드를<br/>Markdown으로 가져가세요.</p></div></div></section><div className="quiet-note"><ShieldCheck size={18}/><p>멋진 성과를 지어내지 않아요.<br/><strong>확인할 수 있는 나의 이야기를 남겨요.</strong></p></div></aside>
        </div> : result && <>
          {githubReport && <GitHubActivity report={githubReport}/>}
          <div className="result-topline"><span className="document-title"><BookOpen size={16}/>{context.title || '나의 프로젝트'}<span className="subtle-badge">{context.type}</span>{example && <span className="subtle-badge example-label">체험용 가상 자료</span>}</span><button className="button ghost small" disabled={!!busy} onClick={() => setStep('sources')}><Pencil size={14}/>자료 수정</button></div>
          <div className={`experience-layout ${step === 'result' ? 'finished' : ''}`}>
            <section className="panel experience-card"><div className="card-eyebrow"><span><FileCheck2 size={16}/> MY PORTFOLIO</span><span className="subtle-badge">{step === 'result' ? '포트폴리오 초안' : '자동 정리 초안'}</span></div><h2>{result.analysis.title}</h2><p className="card-summary">{result.analysis.summary}</p><div className="card-divider"/>
              {result.analysis.claims.map(claim => <article className="claim" key={claim.id}><div className="claim-heading"><h3>{categoryNames[claim.category]}</h3><span className={`basis ${claim.basis}`}><span/>{basisNames[claim.basis]}</span><button className="icon-button" disabled={!!busy} aria-label={`${categoryNames[claim.category]} 수정`} title="문장 수정" onClick={() => setEditing(editing === claim.id ? null : claim.id)}>{editing === claim.id ? <Check size={15}/> : <Pencil size={14}/>}</button></div>{editing === claim.id ? <textarea autoFocus aria-label={`${categoryNames[claim.category]} 편집`} placeholder="내 경험을 정확하게 수정해주세요" maxLength={2500} value={claim.text} onChange={e => editClaim(claim.id, e.target.value)}/> : <p>{claim.text}</p>}{edited.includes(claim.id) && <small className="edit-note">사용자 수정 · 연결된 원문과 다시 대조해주세요.</small>}{claim.evidence.length > 0 && <div className="evidence-links">{claim.evidence.map((e, i) => <button key={i} onClick={() => setEvidenceSource({ id: e.sourceId, quote: e.quote })}><Link2 size={12}/>{sources.find(s => s.id === e.sourceId)?.name || '원문 확인'}<ChevronRight size={12}/></button>)}</div>}</article>)}
              {safeUrl(context.url) && <a className="project-link" href={safeUrl(context.url)!} target="_blank" rel="noreferrer"><Link2 size={15}/>프로젝트 결과물<ArrowUpRight size={15}/></a>}
              <div className="card-footnote"><ShieldCheck size={14}/><span>원문 연결은 기여나 진실성의 검증이 아닙니다. 본인 진술과 미확인 내용을 구분해주세요.</span></div>
            </section>
            <div className="conversation-column">{step === 'interview' ? <section className="panel interview-panel"><div className="interview-header"><span className="interviewer-icon"><MessageCircle size={22}/></span><div><h2>나의 경험 되짚기</h2><p>빈칸을 채우는 대신, 이유를 찾아요.</p></div><span className="question-counter">{Math.min(answers.length + 1, 2)} / 2</span></div><div className="question-progress"><span style={{ width: `${answers.length / 2 * 100}%` }}/></div>
              {answers.length > 0 && <div className="previous-answer"><CheckCheck size={15}/><span>이전 답변이 본인 진술로 카드에 반영됐어요.</span></div>}
              {current && answers.length < 2 ? <><div className="question-kind">{current.kind === 'role' ? '나의 담당 범위' : current.kind === 'decision' ? '선택의 이유' : current.kind === 'verification' ? '결과의 근거' : '이해와 한계'}</div><h3 className="question-text">{current.text}</h3><div className="question-reason"><CircleHelp size={16}/><div><strong>왜 이 질문을 하나요?</strong><p>{current.reason}</p></div></div>{current.sourceId && current.quote && <button className="question-source" onClick={() => setEvidenceSource({ id: current.sourceId!, quote: current.quote })}><Quote size={16}/><span>{current.quote}</span><ChevronRight size={16}/></button>}<label className="field-label" htmlFor="answer">나의 답변 <span>멋진 표현보다 구체적인 사실로</span></label><textarea id="answer" placeholder="예: 제가 직접 맡은 부분은… / 다른 방법과 비교했을 때…" maxLength={5000} value={answerText} disabled={!!busy} onChange={e => setAnswerText(e.target.value)}/><div className="answer-footer"><span>{answerText.length.toLocaleString()} / 5,000</span><button className="text-button" disabled={!!busy} onClick={() => submitAnswer(true)}>아직 확인하지 못했어요</button></div><button className="button primary full" disabled={!!busy || !answerText.trim()} onClick={() => submitAnswer()}><Check size={17}/>{answers.length === 0 ? '답변 반영하고 다음 질문' : '답변 반영하고 카드 완성'}</button><p className="skip-note">답변은 본인 진술로 기록돼요. 자료와 다른 부분은 직접 확인해주세요.</p></> : <><p className="all-done"><CheckCheck size={28}/>확인 대화가 기록되었어요.</p><button className="button primary full" onClick={() => setStep('result')}>경험 카드 확인하기</button></>}
              <button className="text-button finish-early" disabled={!!busy} onClick={() => { setStep('result'); setToast('답하지 않은 내용은 확인할 질문으로 함께 남겼어요.'); }}>포트폴리오로 돌아가기</button>
            </section> : <section className="panel export-panel"><span className="export-icon"><FileCheck2 size={25}/></span><h2>포트폴리오를 가져가세요</h2><p>내가 한 일과 선택의 이유,<br/>포트폴리오에 쓸 구성으로 담았어요.</p><button className="button primary full" onClick={() => exportFile()}><Download size={17}/>포트폴리오 내려받기</button><button className="button secondary full" onClick={copyMarkdown}><Clipboard size={16}/>포트폴리오 복사</button><button className="text-button" onClick={() => setMarkdownOpen(true)}>내보낼 내용 미리보기</button><button className="text-button evidence-export" onClick={() => exportFile(true)}>원문·대화를 포함한 검토용 기록 내려받기</button><div className="export-meta"><span><Check size={14}/>수정한 문장 반영</span><span><Check size={14}/>근거 링크와 활동 지표 포함</span><span><Check size={14}/>미확인 사항 별도 기록</span></div></section>}
              <section className="uncertainty-panel"><div className="section-heading"><CircleHelp size={18}/><h2>더 확인하면 좋은 것</h2></div><p>모르는 부분을 남기는 것도 경험의 일부예요.</p><ul>{[...result.analysis.uncertainties, ...result.analysis.questions.filter(q => !answers.some(a => a.question.kind === q.kind)).slice(0, 2).map(q => q.text)].map((u, i) => <li key={i}>{u}</li>)}</ul>{step === 'result' && answers.length < 2 && <button className="button secondary small" onClick={() => setStep('interview')}><MessageCircle size={15}/>질문으로 초안 보완하기</button>}</section>
              {step === 'result' && answers.length > 0 && <section className="conversation-log"><h3><MessageCircle size={16}/>내가 남긴 확인 대화</h3>{answers.map((a, i) => <details key={i}><summary>{a.question.text}<ChevronDown size={14}/></summary><p>{a.skipped ? '아직 확인하지 못함' : a.text}</p><span>본인 진술 · 객관적 검증 아님</span></details>)}</section>}
            </div>
          </div>
          {step === 'interview' && <div className="interview-bottom"><span><ShieldCheck size={14}/>개인 기여율이나 역량 점수를 자동 판정하지 않아요.</span></div>}
        </>}
        <footer className="page-footer"><span>ownwhy<span className="brand-period">.</span><span>내가 한 일, 내 말로.</span></span><span>자료로 찾고, 질문으로 단단하게.</span></footer>
      </main>
    </div>
    {toast && <div className="toast" role="status"><CheckCheck size={18}/>{toast}</div>}
    {modal && <Modal title="텍스트 자료 추가" onClose={() => setModal(false)}><form onSubmit={e => { e.preventDefault(); addText(); }}><p className="modal-intro">과제 설명, 피드백, 개인 메모 등 필요한 내용을 붙여넣어주세요.</p><label className="field-label" htmlFor="source-name">자료 이름</label><input id="source-name" autoFocus placeholder="예: 중간 발표 피드백" maxLength={150} required value={sourceForm.name} onChange={e => setSourceForm({ ...sourceForm, name: e.target.value })}/><label className="field-label" htmlFor="source-kind">자료 종류</label><select id="source-kind" value={sourceForm.kind} onChange={e => setSourceForm({ ...sourceForm, kind: e.target.value as Source['kind'] })}>{sourceKinds.map(k => <option key={k}>{k}</option>)}</select><label className="field-label" htmlFor="source-content">내용</label><textarea id="source-content" className="large-textarea" placeholder="자료의 원문을 붙여넣어주세요. 개인 역할이나 선택의 이유가 담긴 메모도 좋아요." maxLength={30000} required value={sourceForm.content} onChange={e => setSourceForm({ ...sourceForm, content: e.target.value })}/><div className="modal-bottom"><span>{sourceForm.content.length.toLocaleString()} / 30,000자</span><button className="button primary" disabled={!sourceForm.name.trim() || !sourceForm.content.trim()} type="submit"><Plus size={16}/>자료 추가하기</button></div></form></Modal>}
    {source && <Modal title="연결된 원문 확인" onClose={() => setEvidenceSource(null)} wide><div className="evidence-modal-header"><FileText size={20}/><div><strong>{source.name}</strong><span>{source.kind}{source.isExample ? ' · 체험용 가상 자료' : ''}</span></div></div>{source.url && safeUrl(source.url) && <a className="project-link" href={safeUrl(source.url)!} target="_blank" rel="noreferrer"><Link2 size={15}/>GitHub 원본 열기<ArrowUpRight size={15}/></a>}{evidenceSource?.quote && <blockquote><Quote size={18}/><p>{evidenceSource.quote}</p></blockquote>}<p className="evidence-disclaimer">원문과 일치하는 문구입니다. 이 자료의 내용이 본인의 기여인지, 해석이 정확한지는 별도로 확인해주세요.</p><h3 className="field-label">전체 자료</h3><pre className="source-full">{source.content}</pre></Modal>}
    {markdownOpen && result && <Modal title="Markdown 미리보기" onClose={() => setMarkdownOpen(false)} wide><textarea className="markdown-preview" readOnly aria-label="내보낼 Markdown" value={toPortfolioMarkdown(result.analysis, context, sources, result.mode)} onFocus={e => e.target.select()}/><div className="modal-bottom"><span>복사가 안 되면 내용을 직접 선택할 수 있어요.</span><button className="button primary" onClick={() => exportFile()}><Download size={16}/>파일로 내보내기</button></div></Modal>}
  </div>;
}
function Modal({ title, onClose, wide, children }: { title: string; onClose: () => void; wide?: boolean; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const focusable = () => ref.current?.querySelectorAll<HTMLElement>('button, input, textarea, select, a[href], [tabindex="0"]');
    (ref.current?.querySelector<HTMLElement>('[autofocus]') ?? focusable()?.[0])?.focus();
    const listener = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const nodes = focusable(); if (!nodes?.length) return;
      const first = nodes[0], last = nodes[nodes.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', listener);
    const old = document.body.style.overflow; document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', listener); document.body.style.overflow = old; previous?.focus(); };
  }, []);
  return <div className="modal-backdrop" onClick={e => e.target === e.currentTarget && onClose()}><div className={`modal ${wide ? 'wide' : ''}`} ref={ref} role="dialog" aria-modal="true" aria-labelledby="modal-title"><div className="modal-heading"><h2 id="modal-title">{title}</h2><button className="icon-button" onClick={onClose} aria-label="창 닫기"><X size={20}/></button></div>{children}</div></div>;
}
createRoot(document.getElementById('root')!).render(<React.StrictMode><App/></React.StrictMode>);
