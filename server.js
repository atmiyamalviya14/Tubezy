import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JobManager } from './lib/jobs.js';
import { parseYouTubeUrl } from './lib/url.js';
import { checkEngineHealth, inspectVideo } from './lib/youtube.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3456;
const HOST = process.env.HOST || (process.env.PORT ? '0.0.0.0' : '127.0.0.1');
const DOWNLOADS_DIR = path.join(__dirname, 'downloads');
const PUBLIC_DIR = path.join(__dirname, 'public');

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_PRESET_REGEX = /^(max|h264_compat|audio_m4a|audio_mp3|h_\d{3,4})$/;
const ALLOWED_CONTAINERS = new Set(['mp4', 'mkv', 'webm']);

const app = express();
const jobs = new JobManager(DOWNLOADS_DIR);

app.disable('x-powered-by');
app.use(express.json({ limit: '64kb' }));
app.use(express.static(PUBLIC_DIR));

app.get('/api/health', async (_req, res) => {
  const health = await checkEngineHealth();
  res.status(health.ready ? 200 : 503).json(health);
});

app.post('/api/inspect', async (req, res) => {
  try {
    const { url } = parseYouTubeUrl(req.body?.url);
    const info = await inspectVideo(url);
    res.json(info);
  } catch (err) {
    res.status(400).json({ error: err.message || 'Unable to inspect that YouTube link.' });
  }
});

app.post('/api/download', (req, res) => {
  try {
    const { url, videoId } = parseYouTubeUrl(req.body?.url);
    const presetId = ALLOWED_PRESET_REGEX.test(req.body?.presetId || '')
      ? req.body.presetId
      : 'max';
    const container = ALLOWED_CONTAINERS.has(req.body?.container)
      ? req.body.container
      : 'mp4';
    const title = typeof req.body?.title === 'string' ? req.body.title.slice(0, 200) : undefined;

    const job = jobs.startJob({ url, videoId, title, presetId, container });
    res.status(202).json(job);
  } catch (err) {
    res.status(400).json({ error: err.message || 'Unable to start download.' });
  }
});

app.get('/api/jobs', (_req, res) => {
  res.json({ jobs: jobs.listJobs() });
});

app.get('/api/jobs/:jobId', (req, res) => {
  if (!UUID_REGEX.test(req.params.jobId)) {
    return res.status(400).json({ error: 'Invalid job ID.' });
  }
  const job = jobs.getJob(req.params.jobId);
  if (!job) {
    return res.status(404).json({ error: 'Download job not found.' });
  }
  return res.json(jobs.serializeJob(job));
});

app.get('/api/jobs/:jobId/events', (req, res) => {
  const { jobId } = req.params;
  if (!UUID_REGEX.test(jobId)) {
    return res.status(400).json({ error: 'Invalid job ID.' });
  }
  const job = jobs.getJob(jobId);
  if (!job) {
    return res.status(404).json({ error: 'Download job not found.' });
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const sendEvent = (payload) => {
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  sendEvent(jobs.serializeJob(job));

  if (job.status === 'completed' || job.status === 'error') {
    res.end();
    return undefined;
  }

  const keepalive = setInterval(() => {
    res.write(': keepalive\n\n');
  }, 15000);

  const unsubscribe = jobs.subscribe(jobId, (payload) => {
    sendEvent(payload);
    if (payload.status === 'completed' || payload.status === 'error') {
      clearInterval(keepalive);
      unsubscribe();
      res.end();
    }
  });

  req.on('close', () => {
    clearInterval(keepalive);
    unsubscribe();
  });

  return undefined;
});

app.get('/api/file/:jobId', (req, res) => {
  const { jobId } = req.params;
  if (!UUID_REGEX.test(jobId)) {
    return res.status(400).json({ error: 'Invalid job ID.' });
  }

  const job = jobs.getJob(jobId);
  if (!job || job.status !== 'completed' || !job.file?.filePath) {
    return res.status(404).json({ error: 'Video file is not ready or no longer exists.' });
  }

  const resolvedFile = path.resolve(job.file.filePath);
  const resolvedRoot = path.resolve(DOWNLOADS_DIR);
  if (!resolvedFile.startsWith(resolvedRoot + path.sep) || !fs.existsSync(resolvedFile)) {
    return res.status(404).json({ error: 'Output file is missing from disk.' });
  }

  const stat = fs.statSync(resolvedFile);
  const fileSize = stat.size;
  const forceDownload = req.query.download === '1' || req.query.download === 'true';

  res.setHeader('Content-Type', job.file.mimeType || 'application/octet-stream');
  res.setHeader('Accept-Ranges', 'bytes');

  const safeAsciiName = job.file.fileName.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
  const encodedName = encodeURIComponent(job.file.fileName);
  const dispositionType = forceDownload ? 'attachment' : 'inline';
  res.setHeader(
    'Content-Disposition',
    `${dispositionType}; filename="${safeAsciiName}"; filename*=UTF-8''${encodedName}`
  );

  const rangeHeader = req.headers.range;
  if (rangeHeader && !forceDownload) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (!match) {
      res.setHeader('Content-Range', `bytes */${fileSize}`);
      return res.status(416).end();
    }

    let start = match[1] ? Number(match[1]) : 0;
    let end = match[2] ? Number(match[2]) : fileSize - 1;
    if (!match[1] && match[2]) {
      start = Math.max(0, fileSize - Number(match[2]));
      end = fileSize - 1;
    }

    if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= fileSize) {
      res.setHeader('Content-Range', `bytes */${fileSize}`);
      return res.status(416).end();
    }

    end = Math.min(end, fileSize - 1);
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
    res.setHeader('Content-Length', String(end - start + 1));
    const rangeStream = fs.createReadStream(resolvedFile, { start, end });
    res.on('close', () => rangeStream.destroy());
    rangeStream.pipe(res);
    return undefined;
  }

  res.setHeader('Content-Length', String(fileSize));
  const fullStream = fs.createReadStream(resolvedFile);
  res.on('close', () => fullStream.destroy());
  fullStream.pipe(res);
  return undefined;
});

app.delete('/api/jobs/:jobId', (req, res) => {
  if (!UUID_REGEX.test(req.params.jobId)) {
    return res.status(400).json({ error: 'Invalid job ID.' });
  }
  const removed = jobs.deleteJob(req.params.jobId);
  if (!removed) {
    return res.status(404).json({ error: 'Download job not found.' });
  }
  return res.json({ deleted: true });
});

app.use((_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

const server = app.listen(PORT, HOST, () => {
  console.log(`Tubezy website running at http://${HOST}:${PORT}`);
});

function handleShutdown() {
  jobs.shutdown();
  server.close(() => process.exit(0));
}

process.on('SIGINT', handleShutdown);
process.on('SIGTERM', handleShutdown);
