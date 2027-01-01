import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const EXTRA_PATHS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];

export function buildExecEnv() {
  const currentPath = process.env.PATH || '';
  const parts = new Set([...EXTRA_PATHS, ...currentPath.split(':').filter(Boolean)]);
  return {
    ...process.env,
    PATH: Array.from(parts).join(':'),
  };
}

export function resolveBinary(name, envVar) {
  if (envVar && process.env[envVar] && fs.existsSync(process.env[envVar])) {
    return process.env[envVar];
  }
  const searchDirs = [
    ...EXTRA_PATHS,
    ...(process.env.PATH ? process.env.PATH.split(':').filter(Boolean) : []),
  ];
  for (const dir of searchDirs) {
    const candidate = path.join(dir, name);
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {
      // Ignore inaccessible candidate paths
    }
  }
  return name;
}

export const YTDLP_BIN = resolveBinary('yt-dlp', 'YTDLP_PATH');
export const FFMPEG_BIN = resolveBinary('ffmpeg', 'FFMPEG_PATH');
export const FFPROBE_BIN = resolveBinary('ffprobe', 'FFPROBE_PATH');

let cachedHealth = null;
let inflightHealthCheck = null;

export async function checkEngineHealth() {
  if (cachedHealth?.ready) {
    return cachedHealth;
  }
  if (inflightHealthCheck) {
    return inflightHealthCheck;
  }

  const env = buildExecEnv();
  inflightHealthCheck = Promise.all([
    execFileAsync(YTDLP_BIN, ['--version'], { env, timeout: 25000 })
      .then((r) => ({ ok: true, version: r.stdout.trim() }))
      .catch((err) => ({ ok: false, error: err.message })),
    execFileAsync(FFMPEG_BIN, ['-version'], { env, timeout: 15000 })
      .then((r) => ({
        ok: true,
        version: r.stdout.split('\n')[0]?.replace(/^ffmpeg version\s+/i, '').split(' ')[0] || 'installed',
      }))
      .catch((err) => ({ ok: false, error: err.message })),
  ])
    .then(([ytdlp, ffmpeg]) => {
      const result = {
        ready: ytdlp.ok && ffmpeg.ok,
        ytdlp,
        ffmpeg,
      };
      if (result.ready) {
        cachedHealth = result;
      }
      return result;
    })
    .finally(() => {
      inflightHealthCheck = null;
    });

  return inflightHealthCheck;
}

function resolutionLabel(height, fps) {
  if (!height) return 'Best Available';
  let tag = `${height}p`;
  if (height >= 4320) tag = `8K (${height}p)`;
  else if (height >= 2160) tag = `4K (${height}p)`;
  else if (height >= 1440) tag = `2K (${height}p)`;
  else if (height >= 1080) tag = `1080p HD`;
  else if (height >= 720) tag = `720p HD`;

  if (fps && fps >= 48) {
    return `${tag} · ${Math.round(fps)}fps`;
  }
  return tag;
}

function shortCodec(codec) {
  if (!codec || codec === 'none') return '';
  if (codec.startsWith('av01')) return 'AV1';
  if (codec.startsWith('vp09') || codec === 'vp9' || codec.startsWith('vp9')) return 'VP9';
  if (codec.startsWith('avc1') || codec === 'h264') return 'H.264';
  if (codec.startsWith('hev1') || codec.startsWith('hvc1') || codec === 'hevc') return 'HEVC';
  if (codec.startsWith('mp4a')) return 'AAC';
  if (codec.startsWith('opus')) return 'Opus';
  return codec.split('.')[0].toUpperCase();
}

function codecRank(codec) {
  if (!codec) return 0;
  if (codec.startsWith('av01')) return 4;
  if (codec.startsWith('vp09') || codec.startsWith('vp9')) return 3;
  if (codec.startsWith('hev1') || codec.startsWith('hvc1')) return 2;
  if (codec.startsWith('avc1')) return 1;
  return 0;
}

function isUsableAudio(f) {
  if (!f.acodec || f.acodec === 'none') return false;
  if (f.vcodec && f.vcodec !== 'none') return false;
  // Filter out experimental immersive audio codecs poorly supported in browsers/players
  if (f.acodec.startsWith('iamf')) return false;
  return true;
}

function pickBestAudio(formats) {
  const audios = formats.filter(isUsableAudio);
  const audioScore = (f) => {
    const base = f.abr || f.tbr || 0;
    const isOpus = f.acodec?.startsWith('opus');
    const isAac = f.acodec?.startsWith('mp4a');
    const codecBonus = isOpus ? 40 : isAac ? 10 : 0;
    const protoBonus = f.protocol === 'https' ? 20 : 0;
    return base + codecBonus + protoBonus;
  };
  audios.sort((a, b) => audioScore(b) - audioScore(a));
  return audios[0] || null;
}

function pickBestVideoAt(formats, targetHeight = null) {
  const videos = formats.filter((f) => {
    if (!f.vcodec || f.vcodec === 'none' || !f.height) return false;
    if (targetHeight !== null && f.height !== targetHeight) return false;
    return true;
  });

  videos.sort((a, b) => {
    if ((b.height || 0) !== (a.height || 0)) return (b.height || 0) - (a.height || 0);
    if ((b.fps || 0) !== (a.fps || 0)) return (b.fps || 0) - (a.fps || 0);
    const aHdr = a.dynamic_range && a.dynamic_range !== 'SDR' ? 1 : 0;
    const bHdr = b.dynamic_range && b.dynamic_range !== 'SDR' ? 1 : 0;
    if (bHdr !== aHdr) return bHdr - aHdr;
    const aProto = a.protocol === 'https' ? 1 : 0;
    const bProto = b.protocol === 'https' ? 1 : 0;
    if (bProto !== aProto) return bProto - aProto;
    const rankDiff = codecRank(b.vcodec) - codecRank(a.vcodec);
    if (rankDiff !== 0) return rankDiff;
    return (b.vbr || b.tbr || 0) - (a.vbr || a.tbr || 0);
  });

  return videos[0] || null;
}

function estimateFormatSize(fmt, duration) {
  if (!fmt) return null;
  if (fmt.filesize) return fmt.filesize;
  if (fmt.filesize_approx) return fmt.filesize_approx;
  if (fmt.tbr && duration) {
    return Math.round(((fmt.tbr * 1000) / 8) * duration);
  }
  return null;
}

function pickBestThumbnail(info) {
  if (Array.isArray(info.thumbnails) && info.thumbnails.length > 0) {
    const valid = info.thumbnails.filter(
      (t) => t.url && /^https?:\/\//i.test(t.url) && !t.url.includes('.webp')
    );
    const pool = valid.length > 0 ? valid : info.thumbnails.filter((t) => /^https?:\/\//i.test(t.url || ''));
    pool.sort((a, b) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0));
    if (pool[0]?.url) return pool[0].url;
  }
  return info.thumbnail || '';
}

function formatDuration(seconds) {
  if (!seconds || !Number.isFinite(seconds)) return '0:00';
  const total = Math.round(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

let cachedCookiePath = null;

function getExtraYtDlpArgs() {
  const args = [];
  if (process.env.YTDLP_PROXY) {
    args.push('--proxy', process.env.YTDLP_PROXY);
  }

  if (process.env.YTDLP_COOKIES_PATH && fs.existsSync(process.env.YTDLP_COOKIES_PATH)) {
    args.push('--cookies', process.env.YTDLP_COOKIES_PATH);
    return args;
  }

  const rawCookies = process.env.YTDLP_COOKIES_B64
    ? Buffer.from(process.env.YTDLP_COOKIES_B64, 'base64').toString('utf8')
    : process.env.YTDLP_COOKIES;

  if (rawCookies && rawCookies.trim()) {
    if (!cachedCookiePath || !fs.existsSync(cachedCookiePath)) {
      cachedCookiePath = path.join(os.tmpdir(), 'tubezy-ytdlp-cookies.txt');
      fs.writeFileSync(cachedCookiePath, rawCookies, { mode: 0o600 });
    }
    args.push('--cookies', cachedCookiePath);
  }

  return args;
}

/**
 * Inspect a YouTube URL with yt-dlp and return clean metadata + available quality presets.
 */
export async function inspectVideo(url) {
  const env = buildExecEnv();
  const args = [
    '--dump-single-json',
    '--no-playlist',
    '--no-warnings',
    '--socket-timeout',
    '20',
    ...getExtraYtDlpArgs(),
    url,
  ];

  let stdout;
  try {
    const result = await execFileAsync(YTDLP_BIN, args, {
      env,
      timeout: 90000,
      maxBuffer: 25 * 1024 * 1024,
    });
    stdout = result.stdout;
  } catch (err) {
    const rawMsg = (err.stderr || err.message || 'Failed to inspect YouTube video').trim();
    const cleaned = rawMsg.split('\n').filter((l) => l.includes('ERROR:')).pop() || rawMsg;
    throw new Error(cleaned.replace(/^ERROR:\s*/i, ''));
  }

  let info;
  try {
    info = JSON.parse(stdout);
  } catch {
    throw new Error('Received unexpected response while reading video metadata.');
  }

  if (info.is_live || info.live_status === 'is_live') {
    throw new Error('This is an active livestream. Ongoing live broadcasts cannot be saved as a finished file until the stream ends.');
  }

  const formats = Array.isArray(info.formats) ? info.formats : [];
  const bestVideo = pickBestVideoAt(formats, null);
  const bestAudio = pickBestAudio(formats);

  const duration = Number(info.duration) || 0;
  const maxVideoBytes = estimateFormatSize(bestVideo, duration);
  const maxAudioBytes = estimateFormatSize(bestAudio, duration);
  const maxEstimatedBytes =
    maxVideoBytes && maxAudioBytes ? maxVideoBytes + maxAudioBytes : maxVideoBytes || null;

  const maxQuality = bestVideo
    ? {
        width: bestVideo.width || null,
        height: bestVideo.height || null,
        fps: bestVideo.fps ? Math.round(bestVideo.fps) : null,
        vcodec: shortCodec(bestVideo.vcodec),
        acodec: bestAudio ? shortCodec(bestAudio.acodec) : 'AAC',
        dynamicRange: bestVideo.dynamic_range || 'SDR',
        label: resolutionLabel(bestVideo.height, bestVideo.fps),
        shortBadge: bestVideo.height >= 2160 ? `${bestVideo.height}p` : `${bestVideo.height}p`,
        estimatedBytes: maxEstimatedBytes,
      }
    : {
        width: null,
        height: null,
        fps: null,
        vcodec: 'BEST',
        acodec: 'BEST',
        dynamicRange: 'SDR',
        label: 'Best Available',
        shortBadge: 'BEST',
        estimatedBytes: null,
      };

  const presets = [
    {
      id: 'max',
      label: `Max Original Quality — ${maxQuality.label}`,
      detail: `${maxQuality.vcodec}${maxQuality.acodec ? ` + ${maxQuality.acodec}` : ''}`,
      height: maxQuality.height,
      fps: maxQuality.fps,
      estimatedBytes: maxEstimatedBytes,
      audioOnly: false,
      isMax: true,
    },
  ];

  // Collect discrete resolutions available below or including max
  const heights = Array.from(
    new Set(
      formats
        .filter((f) => f.vcodec && f.vcodec !== 'none' && f.height && f.height >= 144)
        .map((f) => f.height)
    )
  ).sort((a, b) => b - a);

  for (const h of heights) {
    const vFmt = pickBestVideoAt(formats, h);
    if (!vFmt) continue;
    const vBytes = estimateFormatSize(vFmt, duration);
    const est = vBytes && maxAudioBytes ? vBytes + maxAudioBytes : vBytes;
    presets.push({
      id: `h_${h}`,
      label: resolutionLabel(h, vFmt.fps),
      detail: `${shortCodec(vFmt.vcodec)}${bestAudio ? ` + ${shortCodec(bestAudio.acodec)}` : ''}`,
      height: h,
      fps: vFmt.fps ? Math.round(vFmt.fps) : null,
      estimatedBytes: est,
      audioOnly: false,
      isMax: false,
    });
  }

  // Legacy H.264 + AAC preset for older TVs/QuickTime if max isn't already H.264
  const h264Best = formats
    .filter((f) => f.vcodec?.startsWith('avc1') && f.height)
    .sort((a, b) => (b.height || 0) - (a.height || 0) || (b.fps || 0) - (a.fps || 0))[0];
  if (h264Best) {
    const est =
      estimateFormatSize(h264Best, duration) && maxAudioBytes
        ? estimateFormatSize(h264Best, duration) + maxAudioBytes
        : estimateFormatSize(h264Best, duration);
    presets.push({
      id: 'h264_compat',
      label: `Universal H.264 MP4 (${resolutionLabel(h264Best.height, h264Best.fps)})`,
      detail: 'H.264 + AAC',
      height: h264Best.height,
      fps: h264Best.fps ? Math.round(h264Best.fps) : null,
      estimatedBytes: est,
      audioOnly: false,
      isMax: false,
    });
  }

  // Audio-only presets
  if (bestAudio) {
    presets.push({
      id: 'audio_m4a',
      label: 'Audio Only — Best M4A (Original AAC)',
      detail: 'M4A Audio',
      height: null,
      fps: null,
      estimatedBytes: maxAudioBytes,
      audioOnly: true,
      isMax: false,
    });
    presets.push({
      id: 'audio_mp3',
      label: 'Audio Only — MP3 (Highest Quality)',
      detail: 'MP3 Audio',
      height: null,
      fps: null,
      estimatedBytes: maxAudioBytes,
      audioOnly: true,
      isMax: false,
    });
  }

  return {
    id: info.id,
    url,
    title: info.title || 'YouTube Video',
    channel: info.channel || info.uploader || 'YouTube Creator',
    duration,
    durationText: duration > 0 ? formatDuration(duration) : info.duration_string || '0:00',
    viewCount: typeof info.view_count === 'number' ? info.view_count : null,
    uploadDate: info.upload_date || null,
    thumbnail: pickBestThumbnail(info),
    maxQuality,
    presets,
  };
}

/**
 * Build yt-dlp format & container CLI arguments for a chosen preset and container.
 */
export function buildDownloadArgs(url, outputTemplate, presetId = 'max', container = 'mp4') {
  const safeContainer = ['mp4', 'mkv', 'webm'].includes(container) ? container : 'mp4';

  const baseArgs = [
    '--no-playlist',
    '--no-quiet',
    '--newline',
    '--force-overwrites',
    '--progress-delta',
    '0.2',
    '--progress-template',
    'download:DL|%(progress.status)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s|%(info.vcodec)s|%(info.acodec)s',
    '--progress-template',
    'postprocess:PP|%(progress.status)s|%(progress.postprocessor)s',
    '--print',
    'after_move:FINAL_JSON:%(.{id,filepath,title,width,height,fps,vcodec,acodec,ext})j',
    '--ffmpeg-location',
    path.dirname(FFMPEG_BIN),
    ...getExtraYtDlpArgs(),
    '-o',
    outputTemplate,
  ];

  // Audio-only modes
  if (presetId === 'audio_m4a') {
    return [
      ...baseArgs,
      '-f',
      'ba[ext=m4a]/ba/b',
      '-x',
      '--audio-format',
      'm4a',
      '--audio-quality',
      '0',
      url,
    ];
  }

  if (presetId === 'audio_mp3') {
    return [
      ...baseArgs,
      '-f',
      'ba/b',
      '-x',
      '--audio-format',
      'mp3',
      '--audio-quality',
      '0',
      url,
    ];
  }

  // Video + Audio modes
  let formatExpr;
  if (presetId === 'h264_compat') {
    formatExpr =
      'bv*[vcodec^=avc1]+ba[acodec^=mp4a]/bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b';
    return [
      ...baseArgs,
      '-f',
      formatExpr,
      '--merge-output-format',
      'mp4',
      '--postprocessor-args',
      'Merger+ffmpeg:-movflags +faststart',
      url,
    ];
  }

  const heightMatch = /^h_(\d{3,4})$/.exec(presetId || '');

  if (heightMatch) {
    const h = Number(heightMatch[1]);
    if (safeContainer === 'webm') {
      formatExpr = `bv*[height=${h}][vcodec~="^(vp0?9|av01|vp8)"]+ba[acodec~="^(opus|vorbis)"]/bv*[height<=${h}][vcodec~="^(vp0?9|av01|vp8)"]+ba[acodec~="^(opus|vorbis)"]/bv*[height<=${h}]+ba/b[height<=${h}]/bv*+ba/b`;
    } else {
      formatExpr = `bv*[height=${h}]+ba[acodec!^=iamf]/bv*[height<=${h}]+ba[acodec!^=iamf]/bv*[height<=${h}]+ba/b[height<=${h}]/bv*+ba/b`;
    }
  } else {
    // True Maximum Quality: pick highest resolution, fps, HDR, and codec on YouTube
    if (safeContainer === 'webm') {
      formatExpr =
        'bv*[vcodec~="^(vp0?9|av01|vp8)"]+ba[acodec~="^(opus|vorbis)"]/bv*[vcodec~="^(vp0?9|av01|vp8)"]+ba/bv*+ba/b';
    } else {
      formatExpr = 'bv*+ba[acodec!^=iamf]/bv*+ba/b';
    }
  }

  const mergeArgs = [
    ...baseArgs,
    '-f',
    formatExpr,
    '--merge-output-format',
    safeContainer,
  ];
  if (safeContainer === 'mp4') {
    mergeArgs.push('--postprocessor-args', 'Merger+ffmpeg:-movflags +faststart');
  }
  mergeArgs.push(url);
  return mergeArgs;
}

export async function probeOutputFile(filePath) {
  const env = buildExecEnv();
  try {
    const { stdout } = await execFileAsync(
      FFPROBE_BIN,
      [
        '-v',
        'error',
        '-show_entries',
        'stream=codec_type,codec_name,width,height,r_frame_rate',
        '-of',
        'json',
        filePath,
      ],
      { env, timeout: 8000 }
    );
    const parsed = JSON.parse(stdout);
    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const vStream = streams.find((s) => s.codec_type === 'video');
    const aStream = streams.find((s) => s.codec_type === 'audio');
    let fps = null;
    if (vStream?.r_frame_rate && vStream.r_frame_rate.includes('/')) {
      const [num, den] = vStream.r_frame_rate.split('/').map(Number);
      if (num > 0 && den > 0) fps = Math.round(num / den);
    }
    return {
      width: vStream?.width || null,
      height: vStream?.height || null,
      fps,
      vcodec: vStream?.codec_name ? vStream.codec_name.toUpperCase() : null,
      acodec: aStream?.codec_name ? aStream.codec_name.toUpperCase() : null,
    };
  } catch {
    return null;
  }
}

export function spawnYtDlp(args) {
  return spawn(YTDLP_BIN, args, {
    env: buildExecEnv(),
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}
