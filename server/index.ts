import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import app from './app';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (process.argv.includes('--production')) {
  app.use(express.static(path.join(root, 'dist/client')));
  app.get('/{*path}', (_req, res) => res.sendFile(path.join(root, 'dist/client/index.html')));
} else {
  const { createServer } = await import('vite');
  const vite = await createServer({ server: { middlewareMode: true }, appType: 'spa' });
  app.use(vite.middlewares);
}
const port = process.env.PORT === '0' ? 0 : Number(process.env.PORT) || 3000;
const server = app.listen(port, '0.0.0.0', () => {
  const address = server.address();
  console.log(`Ownwhy listening on http://localhost:${typeof address === 'object' && address ? address.port : port} (${process.env.GEMINI_API_KEY ? 'Gemini' : 'extractive preview; set GEMINI_API_KEY to enable AI'})`);
});
