import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { exampleContext, exampleSources } from '../shared/examples';

let child: ChildProcess;
let base: string;
before(async () => {
  // Empty key intentionally selects the real extractive path, not a fake model.
  child = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts', '--production'], {
    env: { ...process.env, PORT: '0', GEMINI_API_KEY: '', NODE_ENV: 'production' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  base = await new Promise<string>((resolve, reject) => {
    const timeout = setTimeout(() => { child.kill(); reject(new Error('API test server startup timed out')); }, 15000);
    child.stdout?.on('data', chunk => {
      const match = String(chunk).match(/http:\/\/localhost:(\d+)/);
      if (match) { clearTimeout(timeout); resolve(`http://127.0.0.1:${match[1]}`); }
    });
    child.on('exit', code => { clearTimeout(timeout); reject(new Error(`API test server exited ${code}`)); });
  });
});
after(() => { child?.kill(); });
async function upload(name: string, bytes: string | Uint8Array) {
  const form = new FormData(); form.append('files', new Blob([bytes as BlobPart]), name);
  return fetch(`${base}/api/extract`, { method: 'POST', body: form });
}
test('HTTP: user documents produce an attributable card and answer updates', async () => {
  const input = { context: exampleContext, sources: exampleSources(), answers: [] as unknown[] };
  const initial = await fetch(`${base}/api/analyze`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  assert.equal(initial.status, 200); const first = await initial.json(); assert.equal(first.mode, 'extractive');
  input.answers = [{ question: first.analysis.questions[0], text: '저는 화면 설계를 직접 담당했습니다.', skipped: false }];
  const second = await fetch(`${base}/api/analyze`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  const data = await second.json();
  assert.ok(data.analysis.claims.some((c: { text: string; basis: string }) => c.text.includes('직접 담당') && c.basis === 'self'));
});
test('HTTP: rejects invalid input instead of returning a fabricated card', async () => {
  const response = await fetch(`${base}/api/analyze`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ context: exampleContext, sources: [] }) });
  assert.equal(response.status, 400); assert.ok((await response.json()).error);
});
test('HTTP: GitHub importer rejects non-GitHub links before any network request', async () => {
  const response = await fetch(`${base}/api/github/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url: 'http://127.0.0.1/private', username: 'alice' }) });
  assert.equal(response.status, 400); assert.ok((await response.json()).error.includes('github.com'));
});
test('HTTP: extracts real UTF-8 text files', async () => {
  const text = '개인 작업: 발표 화면을 설계하고 사용자 테스트를 진행했습니다.';
  const response = await upload('개인 메모.md', text); assert.equal(response.status, 200);
  const file = (await response.json()).files[0];
  assert.equal(file.content, text); assert.equal(file.name, '개인 메모.md');
});
test('HTTP: extracts a real PDF and rejects a corrupt PDF', async () => {
  const content = 'BT /F1 14 Tf 40 100 Td (Project report completed.) Tj ET';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n'; const offsets = [0];
  objects.forEach((obj, i) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${i + 1} 0 obj\n${obj}\nendobj\n`; });
  const start = Buffer.byteLength(pdf);
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;
  const good = await upload('report.pdf', pdf); assert.equal(good.status, 200);
  assert.ok((await good.json()).files[0].content.includes('Project report completed.'));
  const bad = await upload('broken.pdf', 'not a PDF'); assert.equal(bad.status, 422);
});
test('HTTP: extracts a DOCX document, not its XML markup', async () => {
  const files: Record<string, string> = {
    '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels': '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml': '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>최종 보고서: 화면 설계를 변경했습니다.</w:t></w:r></w:p></w:body></w:document>',
  };
  const local: Buffer[] = [], central: Buffer[] = []; let offset = 0;
  for (const [name, value] of Object.entries(files)) {
    const filename = Buffer.from(name), data = Buffer.from(value); let crc = 0xffffffff;
    for (const b of data) { crc ^= b; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0); }
    crc = (crc ^ 0xffffffff) >>> 0;
    const header = Buffer.alloc(30); header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4);
    header.writeUInt32LE(crc, 14); header.writeUInt32LE(data.length, 18); header.writeUInt32LE(data.length, 22); header.writeUInt16LE(filename.length, 26);
    local.push(header, filename, data);
    const directory = Buffer.alloc(46); directory.writeUInt32LE(0x02014b50); directory.writeUInt16LE(20, 4); directory.writeUInt16LE(20, 6);
    directory.writeUInt32LE(crc, 16); directory.writeUInt32LE(data.length, 20); directory.writeUInt32LE(data.length, 24); directory.writeUInt16LE(filename.length, 28); directory.writeUInt32LE(offset, 42);
    central.push(directory, filename); offset += header.length + filename.length + data.length;
  }
  const centralBuffer = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(3, 8); end.writeUInt16LE(3, 10); end.writeUInt32LE(centralBuffer.length, 12); end.writeUInt32LE(offset, 16);
  const response = await upload('report.docx', Buffer.concat([...local, centralBuffer, end]));
  assert.equal(response.status, 200); const text = (await response.json()).files[0].content;
  assert.ok(text.includes('화면 설계를 변경했습니다.')); assert.ok(!text.includes('<w:'));
});
test('HTTP: unsupported and empty files fail clearly', async () => {
  assert.equal((await upload('file.exe', 'not supported')).status, 400);
  assert.equal((await upload('empty.txt', '   ')).status, 422);
});
