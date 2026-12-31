const urlForm = document.getElementById('urlForm');
const urlInput = document.getElementById('urlInput');
const clearBtn = document.getElementById('clearBtn');
const pasteBtn = document.getElementById('pasteBtn');
const inspectBtn = document.getElementById('inspectBtn');
const inspectBtnText = document.getElementById('inspectBtnText');
const autoDownloadToggle = document.getElementById('autoDownloadToggle');

const engineStatusDot = document.getElementById('engineStatusDot');
const engineStatusText = document.getElementById('engineStatusText');
const errorAlert = document.getElementById('errorAlert');

const videoCard = document.getElementById('videoCard');
const videoThumb = document.getElementById('videoThumb');
const thumbMaxBadge = document.getElementById('thumbMaxBadge');
const videoDuration = document.getElementById('videoDuration');
const videoTitle = document.getElementById('videoTitle');
const videoChannel = document.getElementById('videoChannel');
const videoViews = document.getElementById('videoViews');
const videoDate = document.getElementById('videoDate');
const specResolution = document.getElementById('specResolution');
const specFps = document.getElementById('specFps');
const specCodecs = document.getElementById('specCodecs');
const specSize = document.getElementById('specSize');
const qualitySelect = document.getElementById('qualitySelect');
const containerSelect = document.getElementById('containerSelect');
const downloadBtn = document.getElementById('downloadBtn');
const downloadBtnText = document.getElementById('downloadBtnText');

const progressCard = document.getElementById('progressCard');
const progressStage = document.getElementById('progressStage');
const progressPct = document.getElementById('progressPct');
const progressBar = document.getElementById('progressBar');
const progressStats = document.getElementById('progressStats');

const readyCard = document.getElementById('readyCard');
const readyMetaChips = document.getElementById('readyMetaChips');
const mediaPreviewWrap = document.getElementById('mediaPreviewWrap');
const readyDownloadLink = document.getElementById('readyDownloadLink');
const readyDownloadText = document.getElementById('readyDownloadText');

const historySection = document.getElementById('historySection');
const historyList = document.getElementById('historyList');

let currentVideoInfo = null;
let activeEventSource = null;
let isInspecting = false;
let isDownloading = false;

function looksLikeYouTubeUrl(value) {
  return /(?:youtube\.com|youtu\.be|youtube-nocookie\.com)/i.test(value || '');
}

function formatBytes(bytes) {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 || idx === 0 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
}

function formatViews(views) {
  if (!views || !Number.isFinite(views)) return '';
  return `${new Intl.NumberFormat().format(views)} views`;
}

function formatUploadDate(yyyymmdd) {
  if (!yyyymmdd || yyyymmdd.length !== 8) return '';
  const year = yyyymmdd.slice(0, 4);
  const month = Number(yyyymmdd.slice(4, 6)) - 1;
  const day = Number(yyyymmdd.slice(6, 8));
  const date = new Date(Date.UTC(Number(year), month, day));
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

function formatEta(seconds) {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return '';
  }
  const s = Math.round(seconds);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}m ${rem}s`;
}

function showError(message) {
  errorAlert.textContent = message;
  errorAlert.classList.remove('hidden');
}

function clearError() {
  errorAlert.textContent = '';
  errorAlert.classList.add('hidden');
}

function updateClearButton() {
  clearBtn.classList.toggle('hidden', !urlInput.value.trim());
}

function setInspectLoading(loading) {
  isInspecting = loading;
  inspectBtn.disabled = loading;
  if (loading) {
    inspectBtnText.textContent = 'Fetching...';
    if (!inspectBtn.querySelector('.spinner')) {
      const spinner = document.createElement('span');
      spinner.className = 'spinner';
      inspectBtn.prepend(spinner);
    }
  } else {
    inspectBtn.querySelector('.spinner')?.remove();
    inspectBtnText.textContent = 'Get Video';
  }
}

function setDownloadLoading(loading) {
  isDownloading = loading;
  downloadBtn.disabled = loading;
  qualitySelect.disabled = loading;
  containerSelect.disabled = loading;
  if (loading) {
    downloadBtnText.textContent = 'Downloading...';
    if (!downloadBtn.querySelector('.spinner')) {
      const spinner = document.createElement('span');
      spinner.className = 'spinner';
      downloadBtn.prepend(spinner);
    }
  } else {
    downloadBtn.querySelector('.spinner')?.remove();
    updateDownloadButtonLabel();
    syncContainerControl();
  }
}

function syncContainerControl() {
  const presetId = qualitySelect.value;
  if (presetId === 'audio_m4a' || presetId === 'audio_mp3' || presetId === 'h264_compat') {
    containerSelect.value = 'mp4';
    containerSelect.disabled = true;
  } else {
    containerSelect.disabled = isDownloading;
  }
}

function updateDownloadButtonLabel() {
  if (!currentVideoInfo || isDownloading) return;
  const selected = currentVideoInfo.presets.find((p) => p.id === qualitySelect.value);
  if (!selected) {
    downloadBtnText.textContent = 'Download Video';
    return;
  }
  if (selected.isMax) {
    const label = currentVideoInfo.maxQuality?.label || 'Max Quality';
    downloadBtnText.textContent = `Download Max Quality (${label})`;
  } else {
    downloadBtnText.textContent = `Download (${selected.label})`;
  }
}

function renderVideoInfo(info) {
  currentVideoInfo = info;
  videoThumb.src = info.thumbnail || '';
  videoThumb.alt = info.title || 'Video thumbnail';
  videoDuration.textContent = info.durationText || '0:00';
  thumbMaxBadge.textContent = info.maxQuality?.height ? `${info.maxQuality.height}p MAX` : 'MAX';

  videoTitle.textContent = info.title;
  videoChannel.textContent = info.channel || '';
  videoViews.textContent = formatViews(info.viewCount);
  videoDate.textContent = formatUploadDate(info.uploadDate);

  const mq = info.maxQuality || {};
  specResolution.textContent =
    mq.width && mq.height ? `${mq.width}×${mq.height}` : mq.label || 'Best';
  specFps.textContent = mq.fps ? `${mq.fps} fps` : 'Native';
  specCodecs.textContent = mq.vcodec
    ? `${mq.vcodec} + ${mq.acodec || 'AAC'}`
    : 'Original';
  specSize.textContent = mq.estimatedBytes ? `~${formatBytes(mq.estimatedBytes)}` : 'Variable';

  qualitySelect.innerHTML = '';
  for (const preset of info.presets || []) {
    const opt = document.createElement('option');
    opt.value = preset.id;
    const sizeNote = preset.estimatedBytes ? ` · ~${formatBytes(preset.estimatedBytes)}` : '';
    opt.textContent = `${preset.label} (${preset.detail}${sizeNote})`;
    qualitySelect.appendChild(opt);
  }
  qualitySelect.value = 'max';
  containerSelect.value = 'mp4';

  syncContainerControl();
  updateDownloadButtonLabel();

  videoCard.classList.remove('hidden');
  videoCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function renderProgress(job) {
  progressCard.classList.remove('hidden');
  progressStage.textContent = job.stage || 'Downloading...';
  const pct = Number.isFinite(job.percent) ? Math.min(100, Math.max(0, job.percent)) : 0;
  progressPct.textContent = `${Math.round(pct)}%`;

  if (job.status === 'processing') {
    progressBar.classList.add('indeterminate');
    progressBar.style.width = '';
  } else {
    progressBar.classList.remove('indeterminate');
    progressBar.style.width = `${pct}%`;
  }

  progressStats.innerHTML = '';
  const items = [];
  if (job.downloadedBytes > 0) {
    const dlText =
      job.totalBytes > 0
        ? `${formatBytes(job.downloadedBytes)} / ${formatBytes(job.totalBytes)}`
        : `${formatBytes(job.downloadedBytes)} downloaded`;
    items.push(dlText);
  }
  if (job.speedBytes > 0) {
    items.push(`${formatBytes(job.speedBytes)}/s`);
  }
  const eta = formatEta(job.etaSeconds);
  if (eta && job.status === 'downloading') {
    items.push(`ETA ${eta}`);
  }
  if (items.length === 0) {
    items.push(
      job.status === 'processing'
        ? 'Muxing streams losslessly with FFmpeg...'
        : 'Connecting to stream...'
    );
  }

  for (const text of items) {
    const span = document.createElement('span');
    span.textContent = text;
    progressStats.appendChild(span);
  }
}

function triggerBrowserDownload(downloadUrl, fileName) {
  const link = document.createElement('a');
  link.href = downloadUrl;
  link.download = fileName || 'video.mp4';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function renderReadyVideo(job, autoTriggerSave = false) {
  const file = job.file;
  if (!file) return;

  readyCard.classList.remove('hidden');

  readyMetaChips.innerHTML = '';
  const chipLabels = [];
  if (file.width && file.height) chipLabels.push(`${file.width}×${file.height}`);
  if (file.fps && file.fps >= 48) chipLabels.push(`${file.fps}fps`);
  if (file.vcodec) chipLabels.push(file.vcodec);
  if (file.acodec) chipLabels.push(file.acodec);
  chipLabels.push(file.ext.toUpperCase());
  chipLabels.push(formatBytes(file.sizeBytes));

  for (const label of chipLabels.filter(Boolean)) {
    const chip = document.createElement('span');
    chip.className = 'meta-chip';
    chip.textContent = label;
    readyMetaChips.appendChild(chip);
  }

  mediaPreviewWrap.innerHTML = '';
  if (file.isAudioOnly) {
    const audio = document.createElement('audio');
    audio.controls = true;
    audio.preload = 'metadata';
    audio.src = file.streamUrl;
    mediaPreviewWrap.appendChild(audio);
  } else if (file.ext === 'mkv') {
    const note = document.createElement('div');
    note.style.padding = '22px';
    note.style.color = '#d5d8e0';
    note.style.fontSize = '0.9rem';
    note.textContent =
      'MKV container saved losslessly. Use Save Video File below to open in VLC, IINA, or your media player.';
    mediaPreviewWrap.appendChild(note);
  } else {
    const video = document.createElement('video');
    video.controls = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.src = file.streamUrl;
    mediaPreviewWrap.appendChild(video);
  }

  readyDownloadLink.href = file.downloadUrl;
  readyDownloadLink.download = file.fileName;
  readyDownloadText.textContent = `Save ${file.ext.toUpperCase()} (${formatBytes(file.sizeBytes)})`;

  readyCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

  if (autoTriggerSave) {
    triggerBrowserDownload(file.downloadUrl, file.fileName);
  }
}

async function refreshHistory() {
  try {
    const res = await fetch('/api/jobs');
    if (!res.ok) return;
    const data = await res.json();
    const completed = (data.jobs || []).filter((j) => j.status === 'completed' && j.file);

    historyList.innerHTML = '';
    if (completed.length === 0) {
      historySection.classList.add('hidden');
      return;
    }

    historySection.classList.remove('hidden');
    for (const job of completed) {
      const item = document.createElement('div');
      item.className = 'history-item';

      const info = document.createElement('div');
      info.className = 'history-info';

      const title = document.createElement('div');
      title.className = 'history-title';
      title.textContent = job.title || job.file.fileName;

      const sub = document.createElement('div');
      sub.className = 'history-sub';
      const parts = [];
      if (job.file.width && job.file.height) parts.push(`${job.file.width}×${job.file.height}`);
      if (job.file.fps && job.file.fps >= 48) parts.push(`${job.file.fps}fps`);
      if (job.file.vcodec) parts.push(job.file.vcodec);
      parts.push(job.file.ext.toUpperCase());
      parts.push(formatBytes(job.file.sizeBytes));
      sub.textContent = parts.filter(Boolean).join(' · ');

      info.appendChild(title);
      info.appendChild(sub);

      const actions = document.createElement('div');
      actions.className = 'history-actions';

      const previewBtn = document.createElement('button');
      previewBtn.type = 'button';
      previewBtn.className = 'mini-btn';
      previewBtn.textContent = 'Preview';
      previewBtn.addEventListener('click', () => renderReadyVideo(job, false));

      const saveBtn = document.createElement('a');
      saveBtn.className = 'mini-btn';
      saveBtn.href = job.file.downloadUrl;
      saveBtn.download = job.file.fileName;
      saveBtn.textContent = 'Save';

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'mini-btn danger';
      delBtn.textContent = 'Remove';
      delBtn.addEventListener('click', async () => {
        await fetch(`/api/jobs/${job.jobId}`, { method: 'DELETE' });
        await refreshHistory();
      });

      actions.appendChild(previewBtn);
      actions.appendChild(saveBtn);
      actions.appendChild(delBtn);

      item.appendChild(info);
      item.appendChild(actions);
      historyList.appendChild(item);
    }
  } catch {
    // Ignore transient polling failure
  }
}

async function inspectCurrentUrl() {
  const url = urlInput.value.trim();
  if (!url || isInspecting) return;

  clearError();
  setInspectLoading(true);
  readyCard.classList.add('hidden');

  try {
    const res = await fetch('/api/inspect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Could not load video details.');
    }
    renderVideoInfo(data);
  } catch (err) {
    videoCard.classList.add('hidden');
    currentVideoInfo = null;
    showError(err.message || 'Failed to inspect YouTube link.');
  } finally {
    setInspectLoading(false);
  }
}

async function startDownload() {
  if (!currentVideoInfo || isDownloading) return;

  clearError();
  readyCard.classList.add('hidden');
  setDownloadLoading(true);

  if (activeEventSource) {
    activeEventSource.close();
    activeEventSource = null;
  }

  try {
    const res = await fetch('/api/download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: currentVideoInfo.url,
        title: currentVideoInfo.title,
        presetId: qualitySelect.value,
        container: containerSelect.value,
      }),
    });
    const job = await res.json();
    if (!res.ok) {
      throw new Error(job.error || 'Could not start download.');
    }

    renderProgress(job);

    activeEventSource = new EventSource(`/api/jobs/${job.jobId}/events`);
    activeEventSource.onmessage = async (event) => {
      const update = JSON.parse(event.data);
      renderProgress(update);

      if (update.status === 'completed') {
        activeEventSource?.close();
        activeEventSource = null;
        setDownloadLoading(false);
        progressCard.classList.add('hidden');
        renderReadyVideo(update, true);
        await refreshHistory();
      } else if (update.status === 'error') {
        activeEventSource?.close();
        activeEventSource = null;
        setDownloadLoading(false);
        progressCard.classList.add('hidden');
        showError(update.error || 'Download failed.');
      }
    };

    activeEventSource.onerror = () => {
      if (activeEventSource?.readyState === EventSource.CLOSED) {
        setDownloadLoading(false);
      }
    };
  } catch (err) {
    setDownloadLoading(false);
    progressCard.classList.add('hidden');
    showError(err.message || 'Download failed to start.');
  }
}

async function checkEngine() {
  try {
    const res = await fetch('/api/health');
    const data = await res.json();
    if (data.ready) {
      engineStatusDot.className = 'status-dot ready';
      engineStatusText.textContent = `Ready · yt-dlp ${data.ytdlp.version}`;
    } else {
      engineStatusDot.className = 'status-dot error';
      engineStatusText.textContent = 'Missing yt-dlp or ffmpeg';
    }
  } catch {
    engineStatusDot.className = 'status-dot error';
    engineStatusText.textContent = 'Server offline';
  }
}

urlForm.addEventListener('submit', (e) => {
  e.preventDefault();
  inspectCurrentUrl();
});

urlInput.addEventListener('input', () => {
  updateClearButton();
});

urlInput.addEventListener('paste', () => {
  setTimeout(() => {
    updateClearButton();
    if (autoDownloadToggle.checked && looksLikeYouTubeUrl(urlInput.value)) {
      inspectCurrentUrl();
    }
  }, 40);
});

clearBtn.addEventListener('click', () => {
  urlInput.value = '';
  updateClearButton();
  clearError();
  videoCard.classList.add('hidden');
  readyCard.classList.add('hidden');
  currentVideoInfo = null;
  urlInput.focus();
});

pasteBtn.addEventListener('click', async () => {
  try {
    const clip = await navigator.clipboard.readText();
    if (clip && clip.trim()) {
      urlInput.value = clip.trim();
      updateClearButton();
      if (autoDownloadToggle.checked && looksLikeYouTubeUrl(urlInput.value)) {
        inspectCurrentUrl();
      }
    }
  } catch {
    urlInput.focus();
    showError('Clipboard read was blocked by your browser — paste directly into the box with Cmd+V / Ctrl+V.');
  }
});

qualitySelect.addEventListener('change', () => {
  syncContainerControl();
  updateDownloadButtonLabel();
});

downloadBtn.addEventListener('click', startDownload);

checkEngine();
refreshHistory();
updateClearButton();
