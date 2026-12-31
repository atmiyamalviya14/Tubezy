const ALLOWED_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'www.youtu.be',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);

const VIDEO_ID_REGEX = /^[a-zA-Z0-9_-]{6,20}$/;

/**
 * Validate and normalize a YouTube video URL into a safe single-video URL.
 * Rejects non-YouTube domains and malformed inputs to avoid unexpected host requests or playlist expansion.
 */
export function parseYouTubeUrl(rawInput) {
  if (typeof rawInput !== 'string') {
    throw new Error('Please provide a YouTube video link.');
  }

  let trimmed = rawInput.trim();
  if (!trimmed) {
    throw new Error('Please paste a YouTube video link first.');
  }

  if (!/^https?:\/\//i.test(trimmed)) {
    if (/^(www\.|m\.|music\.)?(youtube\.com|youtu\.be|youtube-nocookie\.com)\//i.test(trimmed)) {
      trimmed = `https://${trimmed}`;
    } else {
      throw new Error('Please enter a valid YouTube video URL (youtube.com or youtu.be).');
    }
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('The link does not appear to be a valid URL.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only HTTP and HTTPS YouTube links are supported.');
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_HOSTS.has(host)) {
    throw new Error('Only YouTube links (youtube.com or youtu.be) are supported.');
  }

  const segments = parsed.pathname.split('/').filter(Boolean);
  let videoId = null;
  let canonicalUrl = null;

  if (host === 'youtu.be' || host === 'www.youtu.be') {
    videoId = segments[0] || null;
    if (videoId) {
      canonicalUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
    }
  } else if (parsed.pathname === '/watch' || parsed.pathname === '/watch/') {
    videoId = parsed.searchParams.get('v');
    if (videoId) {
      canonicalUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
    }
  } else if (segments.length >= 2 && ['shorts', 'live', 'embed', 'v'].includes(segments[0])) {
    videoId = segments[1];
    const kind = segments[0] === 'embed' || segments[0] === 'v' ? 'watch' : segments[0];
    canonicalUrl =
      kind === 'watch'
        ? `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`
        : `https://www.youtube.com/${kind}/${encodeURIComponent(videoId)}`;
  }

  if (!videoId || !VIDEO_ID_REGEX.test(videoId)) {
    throw new Error('Could not find a valid YouTube video ID in that link.');
  }

  return {
    videoId,
    url: canonicalUrl,
  };
}
