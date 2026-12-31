import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { buildDownloadArgs, probeOutputFile, spawnYtDlp } from './youtube.js';

export class JobManager {
  constructor(downloadsDir) {
    this.downloadsDir = downloadsDir;
    fs.mkdirSync(this.downloadsDir, { recursive: true });
    this.jobs = new Map();
    this.emitter = new EventEmitter();
    this.emitter.setMaxListeners(100);
    this.processes = new Map();
  }

  getJob(jobId) {
    return this.jobs.get(jobId) || null;
  }

  listJobs() {
    return Array.from(this.jobs.values())
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((job) => this.serializeJob(job));
  }

  serializeJob(job) {
    const publicFile = job.file
      ? {
          fileName: job.file.fileName,
          sizeBytes: job.file.sizeBytes,
          ext: job.file.ext,
          mimeType: job.file.mimeType,
          width: job.file.width,
          height: job.file.height,
          fps: job.file.fps,
          vcodec: job.file.vcodec,
          acodec: job.file.acodec,
          isAudioOnly: job.file.isAudioOnly,
          downloadUrl: job.file.downloadUrl,
          streamUrl: job.file.streamUrl,
        }
      : null;

    return {
      jobId: job.jobId,
      url: job.url,
      videoId: job.videoId,
      title: job.title,
      presetId: job.presetId,
      container: job.container,
      status: job.status,
      stage: job.stage,
      percent: job.percent,
      downloadedBytes: job.downloadedBytes,
      totalBytes: job.totalBytes,
      speedBytes: job.speedBytes,
      etaSeconds: job.etaSeconds,
      error: job.error,
      file: publicFile,
      createdAt: job.createdAt,
    };
  }

  emitUpdate(job) {
    this.emitter.emit(`job:${job.jobId}`, this.serializeJob(job));
  }

  subscribe(jobId, listener) {
    const eventName = `job:${jobId}`;
    this.emitter.on(eventName, listener);
    return () => this.emitter.off(eventName, listener);
  }

  startJob({ url, videoId, title, presetId = 'max', container = 'mp4' }) {
    const jobId = crypto.randomUUID();
    const jobDir = path.join(this.downloadsDir, jobId);
    fs.mkdirSync(jobDir, { recursive: true });

    const job = {
      jobId,
      jobDir,
      url,
      videoId,
      title: title || 'YouTube Video',
      presetId,
      container,
      status: 'starting',
      stage: 'Resolving maximum quality streams...',
      percent: 2,
      downloadedBytes: 0,
      totalBytes: 0,
      speedBytes: 0,
      etaSeconds: null,
      error: null,
      file: null,
      createdAt: Date.now(),
    };

    this.jobs.set(jobId, job);
    this.runJob(job);
    return this.serializeJob(job);
  }

  runJob(job) {
    const isAudioOnly = job.presetId === 'audio_m4a' || job.presetId === 'audio_mp3';
    const outputTemplate = path.join(job.jobDir, '%(title).110B [%(id)s].%(ext)s');
    const args = buildDownloadArgs(job.url, outputTemplate, job.presetId, job.container);

    const child = spawnYtDlp(args);
    this.processes.set(job.jobId, child);

    let streamIndex = 0;
    let currentStreamKind = null;
    let finalMetadata = null;
    let stderrTail = [];
    let stdoutBuffer = '';

    const handleLine = (rawLine) => {
      const line = rawLine.trim();
      if (!line) return;

      if (line.startsWith('FINAL_JSON:')) {
        try {
          finalMetadata = JSON.parse(line.slice('FINAL_JSON:'.length));
        } catch {
          // Fallback to directory scan after exit
        }
        return;
      }

      if (line.startsWith('DL|')) {
        const parts = line.split('|');
        const dlStatus = parts[1];
        const downloaded = parseNumber(parts[2]);
        const total = parseNumber(parts[3]) || parseNumber(parts[4]);
        const speed = parseNumber(parts[5]);
        const eta = parseNumber(parts[6]);
        const vcodec = parts[7] && parts[7] !== 'none' && parts[7] !== 'NA' ? parts[7] : null;
        const acodec = parts[8] && parts[8] !== 'none' && parts[8] !== 'NA' ? parts[8] : null;

        const kind = vcodec ? 'video' : acodec ? 'audio' : 'media';
        if (currentStreamKind !== kind) {
          if (currentStreamKind !== null) streamIndex += 1;
          currentStreamKind = kind;
        }

        const ratio = total > 0 ? Math.min(1, Math.max(0, downloaded / total)) : 0;
        let overallPercent;

        if (isAudioOnly) {
          overallPercent = 5 + ratio * 85;
          job.stage = 'Downloading highest-quality audio stream...';
        } else if (kind === 'video' && !acodec) {
          overallPercent = 5 + ratio * 70;
          job.stage = 'Downloading maximum-quality video stream...';
        } else if (kind === 'audio' && !vcodec && streamIndex > 0) {
          overallPercent = 75 + ratio * 17;
          job.stage = 'Downloading best audio stream...';
        } else {
          overallPercent = 5 + ratio * 87;
          job.stage = 'Downloading video stream...';
        }

        if (dlStatus === 'finished') {
          overallPercent = kind === 'video' && !acodec ? 75 : 92;
        }

        job.status = 'downloading';
        job.percent = Math.round(overallPercent * 10) / 10;
        job.downloadedBytes = downloaded || job.downloadedBytes;
        job.totalBytes = total || job.totalBytes;
        job.speedBytes = speed || 0;
        job.etaSeconds = Number.isFinite(eta) ? Math.round(eta) : null;
        this.emitUpdate(job);
        return;
      }

      if (line.startsWith('PP|')) {
        const [, ppStatus, postprocessor] = line.split('|');
        job.status = 'processing';
        if (postprocessor?.includes('Merger')) {
          job.stage =
            ppStatus === 'finished'
              ? 'Finalizing merged video file...'
              : 'Losslessly merging video & audio streams...';
          job.percent = ppStatus === 'finished' ? 99 : 95;
        } else if (postprocessor?.includes('ExtractAudio')) {
          job.stage = 'Converting audio track...';
          job.percent = 95;
        } else {
          job.stage = 'Finalizing output file...';
          job.percent = 97;
        }
        job.speedBytes = 0;
        job.etaSeconds = null;
        this.emitUpdate(job);
      }
    };

    child.stdout.on('data', (chunk) => {
      stdoutBuffer += chunk.toString('utf8');
      const lines = stdoutBuffer.split(/\r?\n/);
      stdoutBuffer = lines.pop() ?? '';
      for (const line of lines) handleLine(line);
    });

    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf8');
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (trimmed) {
          stderrTail.push(trimmed);
          if (stderrTail.length > 20) stderrTail.shift();
        }
      }
    });

    child.on('error', (err) => {
      this.processes.delete(job.jobId);
      job.status = 'error';
      job.stage = 'Failed to start download engine';
      job.error = err.message;
      this.emitUpdate(job);
    });

    child.on('close', async (code) => {
      this.processes.delete(job.jobId);
      if (stdoutBuffer.trim()) handleLine(stdoutBuffer);

      if (code !== 0) {
        job.status = 'error';
        job.stage = 'Download failed';
        const errorLine = stderrTail.find((l) => l.includes('ERROR:')) || stderrTail[stderrTail.length - 1];
        job.error = (errorLine || `yt-dlp exited with code ${code}`).replace(/^ERROR:\s*/i, '');
        this.emitUpdate(job);
        return;
      }

      try {
        const resolvedPath = this.resolveOutputFilePath(job.jobDir, finalMetadata?.filepath);
        if (!resolvedPath) {
          throw new Error('Completed download, but output file could not be located.');
        }

        const stat = fs.statSync(resolvedPath);
        const probed = await probeOutputFile(resolvedPath);
        const ext = path.extname(resolvedPath).replace(/^\./, '').toLowerCase();
        const fileName = path.basename(resolvedPath);
        const cleanTitle = finalMetadata?.title || job.title;

        job.title = cleanTitle;
        job.status = 'completed';
        job.stage = 'Ready to download';
        job.percent = 100;
        job.speedBytes = 0;
        job.etaSeconds = 0;
        job.file = {
          fileName,
          filePath: resolvedPath,
          sizeBytes: stat.size,
          ext,
          mimeType: mimeTypeForExt(ext),
          width: probed?.width || parseNullableInt(finalMetadata?.width),
          height: probed?.height || parseNullableInt(finalMetadata?.height),
          fps: probed?.fps || parseNullableInt(finalMetadata?.fps),
          vcodec: probed?.vcodec || simplifyCodec(finalMetadata?.vcodec),
          acodec: probed?.acodec || simplifyCodec(finalMetadata?.acodec),
          isAudioOnly: !probed?.width && (ext === 'm4a' || ext === 'mp3' || ext === 'opus'),
          downloadUrl: `/api/file/${job.jobId}?download=1`,
          streamUrl: `/api/file/${job.jobId}`,
        };

        this.emitUpdate(job);
      } catch (err) {
        job.status = 'error';
        job.stage = 'Verification failed';
        job.error = err.message;
        this.emitUpdate(job);
      }
    });
  }

  resolveOutputFilePath(jobDir, reportedPath) {
    if (reportedPath) {
      const normalized = path.resolve(reportedPath);
      if (normalized.startsWith(path.resolve(jobDir) + path.sep) && fs.existsSync(normalized)) {
        return normalized;
      }
    }

    const files = fs
      .readdirSync(jobDir)
      .filter((name) => !name.endsWith('.part') && !name.endsWith('.ytdl'))
      .map((name) => path.join(jobDir, name))
      .filter((p) => fs.statSync(p).isFile());

    files.sort((a, b) => fs.statSync(b).size - fs.statSync(a).size);
    return files[0] || null;
  }

  deleteJob(jobId) {
    const proc = this.processes.get(jobId);
    if (proc && !proc.killed) {
      proc.kill('SIGTERM');
      this.processes.delete(jobId);
    }
    const job = this.jobs.get(jobId);
    if (!job) return false;
    this.jobs.delete(jobId);
    fs.rmSync(job.jobDir, { recursive: true, force: true });
    return true;
  }

  shutdown() {
    for (const proc of this.processes.values()) {
      if (!proc.killed) {
        proc.kill('SIGTERM');
      }
    }
    this.processes.clear();
  }
}

function parseNumber(val) {
  if (!val || val === 'NA' || val === 'None') return 0;
  const num = Number(val);
  return Number.isFinite(num) ? num : 0;
}

function parseNullableInt(val) {
  if (val === null || val === undefined || val === 'NA') return null;
  const num = Number(val);
  return Number.isFinite(num) && num > 0 ? Math.round(num) : null;
}

function simplifyCodec(codec) {
  if (!codec || codec === 'none' || codec === 'NA') return null;
  if (codec.startsWith('av01')) return 'AV1';
  if (codec.startsWith('vp09') || codec.startsWith('vp9')) return 'VP9';
  if (codec.startsWith('avc1')) return 'H264';
  if (codec.startsWith('mp4a')) return 'AAC';
  return codec.split('.')[0].toUpperCase();
}

function mimeTypeForExt(ext) {
  switch (ext) {
    case 'mp4':
      return 'video/mp4';
    case 'mkv':
      return 'video/x-matroska';
    case 'webm':
      return 'video/webm';
    case 'm4a':
      return 'audio/mp4';
    case 'mp3':
      return 'audio/mpeg';
    default:
      return 'application/octet-stream';
  }
}
