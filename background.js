const CONTEXT_MENU_ID = 'streamtab-open-video';
const MEDIA_MIME_PREFIXES = ['video/'];
const MEDIA_MIME_EXACT = new Set([
  'application/vnd.apple.mpegurl',
  'application/x-mpegurl',
  'audio/mpegurl',
  'application/dash+xml'
]);
const MEDIA_EXT_RE = /\.(mp4|webm|m3u8|mpd|m4v|mov)(\?|#|$)/i;
const SEGMENT_EXT_RE = /\.(ts|m4s|aac|vtt)(\?|#|$)/i;

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: CONTEXT_MENU_ID,
      title: 'Video im eigenständigen Tab abspielen',
      contexts: ['video', 'page']
    });
  });
});

chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (details.tabId < 0 || details.type === 'main_frame') return;
    if (SEGMENT_EXT_RE.test(details.url)) return;

    const ctHeader = details.responseHeaders?.find(
      h => h.name.toLowerCase() === 'content-type'
    );
    const contentType = (ctHeader?.value || '').split(';')[0].trim().toLowerCase();

    const isMediaMime =
      MEDIA_MIME_PREFIXES.some(p => contentType.startsWith(p)) ||
      MEDIA_MIME_EXACT.has(contentType);
    const isMediaExt = MEDIA_EXT_RE.test(details.url);

    if (!isMediaMime && !isMediaExt) return;

    recordDetectedStream(details.tabId, details.frameId, details.url, contentType).catch(() => {});
  },
  { urls: ['<all_urls>'] },
  ['responseHeaders']
);

chrome.webNavigation.onCommitted.addListener(async (details) => {
  if (details.frameId !== 0) return;
  try {
    const { detectedStreams = {} } = await chrome.storage.session.get('detectedStreams');
    if (detectedStreams[details.tabId]) {
      delete detectedStreams[details.tabId];
      await chrome.storage.session.set({ detectedStreams });
    }
  } catch {
    // ignore
  }
});

async function recordDetectedStream(tabId, frameId, url, contentType) {
  const { detectedStreams = {} } = await chrome.storage.session.get('detectedStreams');
  const list = detectedStreams[tabId] || [];
  if (list.some(item => item.src === url)) return;

  let frameHost = '';
  try {
    frameHost = new URL(url).hostname;
  } catch {
    // ignore
  }

  list.unshift({
    videoIndex: -1,
    frameId: typeof frameId === 'number' ? frameId : 0,
    src: url,
    isBlob: false,
    isNetworkStream: true,
    contentType,
    videoWidth: 0,
    videoHeight: 0,
    displayWidth: 0,
    displayHeight: 0,
    duration: 0,
    currentTime: 0,
    playbackRate: 1,
    paused: true,
    muted: false,
    poster: '',
    title: frameHost ? `Netzwerk-Stream (${frameHost})` : 'Netzwerk-Stream',
    frameHost
  });

  detectedStreams[tabId] = list.slice(0, 15);
  await chrome.storage.session.set({ detectedStreams });
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== CONTEXT_MENU_ID || !tab?.id) return;

  try {
    const videos = await scanVideosInTab(tab.id);
    if (!videos.length) {
      await showNotification('Kein Video gefunden', 'Auf dieser Seite wurde kein abspielbares Video erkannt.');
      return;
    }

    let chosen = videos[0];
    if (info.srcUrl) {
      const exact = videos.find(v => v.src === info.srcUrl);
      if (exact) chosen = exact;
    } else if (typeof info.frameId === 'number') {
      const inFrame = videos.find(v => v.frameId === info.frameId);
      if (inFrame) chosen = inFrame;
    }

    await openVideoPlayerTab(chosen, tab);
  } catch (err) {
    console.error('[StreamTab] Context menu error:', err);
  }
});

chrome.tabs.onRemoved.addListener(async (closedTabId) => {
  try {
    const { mutedMap = {}, detectedStreams = {} } = await chrome.storage.session.get([
      'mutedMap',
      'detectedStreams'
    ]);

    if (detectedStreams[closedTabId]) {
      delete detectedStreams[closedTabId];
      await chrome.storage.session.set({ detectedStreams });
    }

    const sourceTabId = mutedMap[closedTabId];
    if (!sourceTabId) return;

    delete mutedMap[closedTabId];
    await chrome.storage.session.set({ mutedMap });

    const stillUsed = Object.values(mutedMap).includes(sourceTabId);
    if (!stillUsed) {
      try {
        await chrome.tabs.update(sourceTabId, { muted: false });
      } catch {
        // Source tab may already be closed
      }
    }
  } catch (err) {
    console.error('[StreamTab] Tab cleanup error:', err);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    try {
      switch (message.type) {
        case 'SCAN_VIDEOS': {
          const videos = await scanVideosInTab(message.tabId);
          sendResponse({ ok: true, videos });
          break;
        }

        case 'OPEN_VIDEO_TAB': {
          const sourceTab = await chrome.tabs.get(message.sourceTabId);
          const playerTab = await openVideoPlayerTab(message.video, sourceTab, message.forceMode);
          sendResponse({ ok: true, playerTabId: playerTab.id });
          break;
        }

        case 'SIGNAL_TO_CONTENT': {
          const { sourceTabId, frameId, payload } = message;
          await ensureBridgeInjected(sourceTabId, frameId);
          const response = await chrome.tabs.sendMessage(
            sourceTabId,
            { ...payload, playerTabId: sender.tab?.id },
            { frameId }
          );
          sendResponse({ ok: true, response });
          break;
        }

        case 'SIGNAL_TO_PLAYER': {
          const { playerTabId, payload } = message;
          if (typeof playerTabId === 'number') {
            await chrome.tabs.sendMessage(playerTabId, payload);
          }
          sendResponse({ ok: true });
          break;
        }

        case 'TOGGLE_SOURCE_MUTE': {
          const tab = await chrome.tabs.get(message.sourceTabId);
          const nextMuted = typeof message.muted === 'boolean' ? message.muted : !tab.mutedInfo?.muted;
          await chrome.tabs.update(message.sourceTabId, { muted: nextMuted });
          sendResponse({ ok: true, muted: nextMuted });
          break;
        }

        case 'FOCUS_SOURCE_TAB': {
          const tab = await chrome.tabs.get(message.sourceTabId);
          await chrome.tabs.update(message.sourceTabId, { active: true });
          if (tab.windowId) {
            await chrome.windows.update(tab.windowId, { focused: true });
          }
          sendResponse({ ok: true });
          break;
        }

        case 'DOWNLOAD_VIDEOS': {
          const result = await downloadVideos(message.videos || []);
          sendResponse({ ok: true, ...result });
          break;
        }

        default:
          sendResponse({ ok: false, error: 'Unknown message type' });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || String(err) });
    }
  })();
  return true;
});

async function ensureBridgeInjected(tabId, frameId) {
  const target = typeof frameId === 'number' ? { tabId, frameIds: [frameId] } : { tabId, allFrames: true };
  await chrome.scripting.executeScript({
    target,
    files: ['content/bridge.js']
  });
}

async function scanVideosInTab(tabId) {
  let frames = [];
  try {
    frames = (await chrome.webNavigation.getAllFrames({ tabId })) || [];
  } catch {
    frames = [{ frameId: 0 }];
  }

  // Wake up lazy-loaded iframes in the top frame if any exist
  try {
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      func: () => {
        document.querySelectorAll('iframe[loading="lazy"]').forEach((iframe) => {
          iframe.loading = 'eager';
        });
      }
    });
  } catch {
    // ignore
  }

  const perFrameTasks = frames.map(async (frame) => {
    try {
      await ensureBridgeInjected(tabId, frame.frameId);
      const [res] = await chrome.scripting.executeScript({
        target: { tabId, frameIds: [frame.frameId] },
        func: () => {
          if (typeof window.__streamTabScan === 'function') {
            return window.__streamTabScan();
          }
          return [];
        }
      });
      if (!Array.isArray(res?.result)) return [];
      return res.result.map(item => ({
        ...item,
        frameId: frame.frameId
      }));
    } catch {
      // Restricted / sandboxed / unloaded frame — skip without failing whole scan
      return [];
    }
  });

  const settled = await Promise.all(perFrameTasks);
  const allVideos = settled.flat();

  // Merge network-detected streams that weren't already found in DOM
  try {
    const { detectedStreams = {} } = await chrome.storage.session.get('detectedStreams');
    const netStreams = detectedStreams[tabId] || [];
    const knownUrls = new Set(allVideos.map(v => v.src).filter(Boolean));
    for (const netStream of netStreams) {
      if (netStream.src && !knownUrls.has(netStream.src)) {
        knownUrls.add(netStream.src);
        allVideos.push(netStream);
      }
    }
  } catch {
    // ignore
  }

  // Sort: DOM videos before network-only, currently playing first, then largest area
  allVideos.sort((a, b) => {
    if (Boolean(a.isNetworkStream) !== Boolean(b.isNetworkStream)) {
      return a.isNetworkStream ? 1 : -1;
    }
    if (a.paused !== b.paused) return a.paused ? 1 : -1;
    const areaA = (a.displayWidth || a.videoWidth || 0) * (a.displayHeight || a.videoHeight || 0);
    const areaB = (b.displayWidth || b.videoWidth || 0) * (b.displayHeight || b.videoHeight || 0);
    if (areaB !== areaA) return areaB - areaA;
    return (b.duration || 0) - (a.duration || 0);
  });

  return allVideos;
}

async function openVideoPlayerTab(video, sourceTab, forceMode) {
  const isDirectHttp = Boolean(video.src && /^https?:\/\//i.test(video.src));
  const mode = forceMode || (isDirectHttp ? 'direct' : 'stream');

  if (mode === 'direct') {
    // Pause original video so audio doesn't play twice
    try {
      await chrome.tabs.sendMessage(
        sourceTab.id,
        { type: 'PAUSE_VIDEO', videoIndex: video.videoIndex },
        { frameId: video.frameId }
      );
    } catch {
      // Ignore if frame cannot be messaged
    }
  }

  const params = new URLSearchParams({
    mode,
    sourceTabId: String(sourceTab.id),
    frameId: String(video.frameId ?? 0),
    videoIndex: String(video.videoIndex ?? 0),
    src: video.src || '',
    currentTime: String(video.currentTime || 0),
    playbackRate: String(video.playbackRate || 1),
    title: video.title || sourceTab.title || 'Video',
    frameHost: video.frameHost || ''
  });

  const playerUrl = `${chrome.runtime.getURL('player/player.html')}?${params.toString()}`;
  const playerTab = await chrome.tabs.create({
    url: playerUrl,
    windowId: sourceTab.windowId,
    index: sourceTab.index + 1,
    active: true
  });

  if (mode === 'stream') {
    try {
      await chrome.tabs.update(sourceTab.id, { muted: true });
      const { mutedMap = {} } = await chrome.storage.session.get('mutedMap');
      mutedMap[playerTab.id] = sourceTab.id;
      await chrome.storage.session.set({ mutedMap });
    } catch {
      // Ignore mute errors
    }
  }

  return playerTab;
}

async function downloadVideos(videos) {
  if (!chrome.downloads?.download) {
    throw new Error('Download-API nicht verfügbar. Bitte Erweiterung unter chrome://extensions neu laden.');
  }

  const downloadable = videos
    .map((video, index) => ({ video, index }))
    .filter(({ video }) => video?.src && /^https?:\/\//i.test(video.src));

  if (!downloadable.length) {
    return { started: 0, skipped: videos.length, errors: [] };
  }

  let started = 0;
  let skipped = videos.length - downloadable.length;
  const errors = [];
  const usedNames = new Set();
  const isBatch = downloadable.length > 1;
  let subfolder = '';

  for (let idx = 0; idx < downloadable.length; idx++) {
    const { video } = downloadable[idx];
    const baseName = buildDownloadFilename(video, idx, usedNames);
    const filename = subfolder ? `${subfolder}/${baseName}` : baseName;
    const askLocation = isBatch && idx === 0;

    try {
      const downloadId = await startDownloadWithFallback(video.src, filename, askLocation);
      started++;

      if (askLocation && typeof downloadId === 'number') {
        const result = await waitForDownloadDestination(downloadId);
        if (result.canceled) {
          return { started: 0, skipped: videos.length, canceled: true, errors };
        }
        subfolder = extractDownloadsSubfolder(result.filename);
      }
    } catch (err) {
      skipped++;
      errors.push(err?.message || 'Download fehlgeschlagen');
      if (askLocation) {
        return { started, skipped: videos.length - started, errors };
      }
    }
  }

  return { started, skipped, errors };
}

async function startDownloadWithFallback(url, filename, saveAs) {
  try {
    return await chrome.downloads.download({
      url,
      filename,
      conflictAction: 'uniquify',
      saveAs
    });
  } catch {
    return await chrome.downloads.download({
      url,
      conflictAction: 'uniquify',
      saveAs
    });
  }
}

function waitForDownloadDestination(downloadId, timeoutMs = 120000) {
  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs;

    async function check() {
      try {
        const [item] = await chrome.downloads.search({ id: downloadId });
        if (!item) {
          resolve({ canceled: false, filename: '' });
          return;
        }
        if (item.state === 'interrupted') {
          resolve({ canceled: item.error === 'USER_CANCELED', filename: item.filename || '' });
          return;
        }
        if (item.filename) {
          resolve({ canceled: false, filename: item.filename });
          return;
        }
      } catch {
        resolve({ canceled: false, filename: '' });
        return;
      }

      if (Date.now() >= deadline) {
        resolve({ canceled: false, filename: '' });
        return;
      }
      setTimeout(check, 200);
    }

    check();
  });
}

function extractDownloadsSubfolder(fullPath) {
  if (!fullPath) return '';
  const normalized = fullPath.replace(/\\/g, '/');
  const match = normalized.match(/\/Downloads\/(.+)\/[^/]+$/i);
  return match ? match[1] : '';
}

function buildDownloadFilename(video, index, usedNames) {
  let ext = '.mp4';
  try {
    const pathname = new URL(video.src).pathname;
    const match = pathname.match(/\.(mp4|webm|m4v|mov|m3u8|mpd|mkv)$/i);
    if (match) ext = `.${match[1].toLowerCase()}`;
  } catch {
    // keep default
  }

  const rawTitle = (video.title || video.frameHost || `video-${index + 1}`)
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    .replace(/^[.\s]+|[.\s]+$/g, '') || `video-${index + 1}`;

  let candidate = `${rawTitle}${ext}`;
  let counter = 2;
  while (usedNames.has(candidate.toLowerCase())) {
    candidate = `${rawTitle} (${counter})${ext}`;
    counter++;
  }
  usedNames.add(candidate.toLowerCase());
  return candidate;
}

async function showNotification(title, message) {
  // Badge feedback as lightweight non-intrusive notice
  await chrome.action.setBadgeText({ text: '!' });
  await chrome.action.setBadgeBackgroundColor({ color: '#ef4444' });
  setTimeout(() => {
    chrome.action.setBadgeText({ text: '' }).catch(() => {});
  }, 3000);
}
