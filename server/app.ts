import 'dotenv/config';
import express from 'express';
import multer from 'multer';
import path from 'node:path';
import { inputSchema } from '../shared/model';
import { analyze, ProviderError } from './analysis';
import { githubInputSchema } from '../shared/github';
import { importGitHub } from './github';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '1mb' }));
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});
app.get('/api/health', (_req, res) => res.json({ ok: true, mode: process.env.GEMINI_API_KEY ? 'gemini' : 'extractive' }));
// Bound public endpoint concurrency and per-IP rate without storing document content.
let active = 0;
const requests = new Map<string, { count: number; until: number }>();
app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return next();
  const now = Date.now();
  for (const [key, value] of requests) if (value.until < now) requests.delete(key);
  const ip = req.ip || 'unknown';
  const entry = requests.get(ip) || { count: 0, until: now + 60000 };
  entry.count++; requests.set(ip, entry);
  if (entry.count > 15 || active >= 4) return res.status(429).json({ error: '요청이 많습니다. 잠시 후 다시 시도해주세요.' });
  next();
});
app.post('/api/analyze', async (req, res, next) => {
  const parsed = inputSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || '입력 자료를 확인해주세요.' });
  active++;
  try { res.json(await analyze(parsed.data)); } catch (error) { next(error); } finally { active--; }
});
app.post('/api/github/import', async (req, res, next) => {
  const parsed = githubInputSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || '저장소와 계정을 확인해주세요.' });
  active++;
  try { res.json(await importGitHub(parsed.data)); } catch (error) { next(error); } finally { active--; }
});
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 4, fields: 0 } });
app.post('/api/extract', upload.array('files', 4), async (req, res, next) => {
  try {
    const files = req.files as Express.Multer.File[];
    if (!files?.length) return res.status(400).json({ error: '파일을 선택해주세요.' });
    const extracted = [];
    for (const file of files) {
      // Multipart filenames are commonly sent as UTF-8 but decoded as Latin-1 by busboy.
      const decoded = Buffer.from(file.originalname, 'latin1').toString('utf8');
      const name = /^[\u0000-\u00ff]*$/.test(file.originalname) && !decoded.includes('\ufffd') ? decoded : file.originalname;
      const ext = path.extname(name).toLowerCase();
      let content: string;
      if (['.txt', '.md', '.csv'].includes(ext)) {
        content = new TextDecoder('utf-8', { fatal: true }).decode(file.buffer);
      } else if (ext === '.pdf') {
        const { PDFParse } = await import('pdf-parse');
        const parser = new PDFParse({ data: new Uint8Array(file.buffer) });
        try { content = (await parser.getText()).text; } finally { await parser.destroy(); }
      } else if (ext === '.docx') {
        const mammoth = await import('mammoth');
        content = (await mammoth.extractRawText({ buffer: file.buffer })).value;
      } else return res.status(400).json({ error: 'TXT, MD, CSV, PDF, DOCX 파일을 지원합니다.' });
      if (!content.trim()) return res.status(422).json({ error: `${name}: 추출할 텍스트가 없습니다. 스캔 이미지 대신 텍스트를 붙여넣어주세요.` });
      if (content.length > 30000) return res.status(413).json({ error: `${name}: 30,000자를 초과합니다. 필요한 부분만 붙여넣어주세요.` });
      extracted.push({ name: name.slice(0, 150), content });
    }
    res.json({ files: extracted });
  } catch (error) {
    // Never log document contents or parser/provider errors that may contain them.
    next(new ProviderError('EXTRACTION', '파일을 읽지 못했습니다. 암호화되지 않은 문서 또는 UTF-8 텍스트 파일을 사용해주세요.', 422));
  }
});
app.use('/api', (_req, res) => res.status(404).json({ error: '요청한 API를 찾을 수 없습니다.' }));
app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (error instanceof ProviderError) return res.status(error.status).json({ error: error.message, code: error.code });
  if (error instanceof multer.MulterError) return res.status(413).json({ error: '파일은 한 번에 4개, 파일당 5MB까지 올릴 수 있습니다.' });
  if (error instanceof SyntaxError) return res.status(400).json({ error: '올바른 JSON 입력이 필요합니다.' });
  if ((error as { status?: number })?.status === 413) return res.status(413).json({ error: '요청 크기가 너무 큽니다. 자료를 줄여주세요.' });
  return res.status(500).json({ error: '처리 중 문제가 발생했습니다. 입력은 유지되니 다시 시도해주세요.' });
});
export default app;
