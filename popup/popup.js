const statusEl = document.getElementById('status');
const videoListEl = document.getElementById('videoList');
const emptyStateEl = document.getElementById('emptyState');
const rescanBtn = document.getElementById('rescanBtn');
const openListTabBtn = document.getElementById('openListTabBtn');
const bulkBarEl = document.getElementById('bulkBar');
const selectAllCheckbox = document.getElementById('selectAllCheckbox');
const downloadSelectedBtn = document.getElementById('downloadSelectedBtn');
const downloadAllBtn = document.getElementById('downloadAllBtn');

let currentTab = null;
let detectedVideos = [];
const selectedIndices = new Set();

function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return 'Live / Unbekannt';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  const hrs = Math.floor(mins / 60);
  if (hrs > 0) {
    return `${hrs}:${String(mins % 60).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

async function scanActiveTab() {
  statusEl.hidden = false;
  statusEl.textContent = 'Suche nach Videos auf dieser Seite…';
  videoListEl.hidden = true;
  emptyStateEl.hidden = true;
  openListTabBtn.hidden = true;
  bulkBarEl.hidden = true;
  selectedIndices.clear();
  detectedVideos = [];
  videoListEl.replaceChildren();

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    currentTab = tab;

    if (!tab?.id || !tab.url || /^(chrome|edge|about|chrome-extension):/i.test(tab.url)) {
      statusEl.hidden = true;
      emptyStateEl.hidden = false;
      return;
    }

    const res = await chrome.runtime.sendMessage({
      type: 'SCAN_VIDEOS',
      tabId: tab.id
    });

    if (!res?.ok) {
      throw new Error(res?.error || 'Scan fehlgeschlagen');
    }

    const videos = res.videos || [];
    detectedVideos = videos;
    statusEl.hidden = true;

    if (!videos.length) {
      emptyStateEl.hidden = false;
      return;
    }

    renderVideos(videos);
    videoListEl.hidden = false;
    openListTabBtn.hidden = false;
    const hasDownloadable = videos.some(v => v.src && /^https?:\/\//i.test(v.src));
    bulkBarEl.hidden = !hasDownloadable;
    updateBulkUI();
  } catch (err) {
    statusEl.hidden = false;
    statusEl.textContent = `Fehler: ${err.message}`;
  }
}

function updateBulkUI() {
  const downloadableIndices = detectedVideos
    .map((v, i) => (v.src && /^https?:\/\//i.test(v.src) ? i : -1))
    .filter(i => i >= 0);

  const count = selectedIndices.size;
  downloadSelectedBtn.textContent = `Auswahl (${count}) ⬇`;
  downloadSelectedBtn.disabled = count === 0;
  selectAllCheckbox.checked = downloadableIndices.length > 0 && count === downloadableIndices.length;
  selectAllCheckbox.indeterminate = count > 0 && count < downloadableIndices.length;
}

async function triggerDownload(videosToDownload) {
  if (!videosToDownload.length) return;
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'DOWNLOAD_VIDEOS',
      videos: videosToDownload
    });
    if (!res?.ok) {
      throw new Error(res?.error || 'Download fehlgeschlagen');
    }
    if (res.canceled) {
      statusEl.hidden = false;
      statusEl.textContent = 'Download abgebrochen.';
      setTimeout(() => {
        if (statusEl.textContent === 'Download abgebrochen.') statusEl.hidden = true;
      }, 2000);
    } else if (res.started > 0) {
      statusEl.hidden = false;
      statusEl.textContent = `${res.started} Download${res.started === 1 ? '' : 's'} gestartet.`;
      setTimeout(() => {
        if (statusEl.textContent.includes('Download')) statusEl.hidden = true;
      }, 2500);
    } else {
      statusEl.hidden = false;
      statusEl.textContent = res.errors?.[0] || 'Kein direkter Download möglich (z. B. Blob-Stream).';
    }
  } catch (err) {
    statusEl.hidden = false;
    statusEl.textContent = `Download-Fehler: ${err.message}`;
  }
}

function renderVideos(videos) {
  videos.forEach((video, index) => {
    const isDirect = Boolean(video.src && /^https?:\/\//i.test(video.src));

    const li = document.createElement('li');
    li.className = 'video-card';

    const top = document.createElement('div');
    top.className = 'card-top';

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'card-check';
    checkbox.disabled = !isDirect;
    checkbox.title = isDirect ? 'Für Download auswählen' : 'Live/Blob-Stream nicht direkt downloadbar';
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) selectedIndices.add(index);
      else selectedIndices.delete(index);
      updateBulkUI();
    });

    const title = document.createElement('div');
    title.className = 'video-title';
    title.textContent = video.title || video.frameHost || 'Eingebettetes Video';
    title.title = title.textContent;

    const badge = document.createElement('span');
    badge.className = `badge ${isDirect ? 'badge-direct' : 'badge-stream'}`;
    badge.textContent = isDirect ? 'Direkt-Stream' : 'Live-Stream (MSE)';

    top.append(checkbox, title, badge);

    const meta = document.createElement('div');
    meta.className = 'meta';

    const resText = video.videoWidth && video.videoHeight
      ? `${video.videoWidth}×${video.videoHeight}`
      : (video.displayWidth && video.displayHeight ? `${video.displayWidth}×${video.displayHeight}` : '');
    const stateText = video.isNetworkStream ? (video.contentType || 'Stream-URL') : (video.paused ? 'Pausiert' : 'Läuft');
    const durationText = video.isNetworkStream ? '' : formatTime(video.duration);

    for (const part of [video.frameHost, resText, durationText, stateText].filter(Boolean)) {
      const span = document.createElement('span');
      span.textContent = part;
      meta.appendChild(span);
    }

    const actions = document.createElement('div');
    actions.className = 'actions';

    const openBtn = document.createElement('button');
    openBtn.className = 'btn btn-primary';
    openBtn.textContent = 'Im eigenen Tab öffnen';
    openBtn.addEventListener('click', () => openVideo(video));
    actions.appendChild(openBtn);

    if (isDirect) {
      const dlBtn = document.createElement('button');
      dlBtn.className = 'btn btn-download';
      dlBtn.textContent = '⬇';
      dlBtn.title = 'Video direkt herunterladen';
      dlBtn.addEventListener('click', () => triggerDownload([video]));
      actions.appendChild(dlBtn);

      const rawBtn = document.createElement('button');
      rawBtn.className = 'btn btn-secondary';
      rawBtn.textContent = 'Rohe URL';
      rawBtn.title = 'Direkte Stream-URL direkt im Browser-Tab öffnen';
      rawBtn.addEventListener('click', async () => {
        await chrome.tabs.create({
          url: video.src,
          windowId: currentTab.windowId,
          index: currentTab.index + 1,
          active: true
        });
        window.close();
      });
      actions.appendChild(rawBtn);
    }

    li.append(top, meta, actions);
    videoListEl.appendChild(li);
  });
}

async function openVideo(video, forceMode) {
  if (!currentTab?.id) return;
  await chrome.runtime.sendMessage({
    type: 'OPEN_VIDEO_TAB',
    sourceTabId: currentTab.id,
    video,
    forceMode
  });
  window.close();
}

openListTabBtn.addEventListener('click', async () => {
  if (!currentTab?.id) return;
  const params = new URLSearchParams({
    sourceTabId: String(currentTab.id),
    title: currentTab.title || 'Videoliste'
  });
  await chrome.tabs.create({
    url: `${chrome.runtime.getURL('playlist/playlist.html')}?${params.toString()}`,
    windowId: currentTab.windowId,
    index: currentTab.index + 1,
    active: true
  });
  window.close();
});

selectAllCheckbox.addEventListener('change', () => {
  const checkboxes = videoListEl.querySelectorAll('.card-check:not(:disabled)');
  selectedIndices.clear();
  checkboxes.forEach((cb, i) => {
    cb.checked = selectAllCheckbox.checked;
  });
  if (selectAllCheckbox.checked) {
    detectedVideos.forEach((v, i) => {
      if (v.src && /^https?:\/\//i.test(v.src)) selectedIndices.add(i);
    });
  }
  updateBulkUI();
});

downloadSelectedBtn.addEventListener('click', async () => {
  const list = [...selectedIndices].map(i => detectedVideos[i]).filter(Boolean);
  await triggerDownload(list);
});

downloadAllBtn.addEventListener('click', async () => {
  const list = detectedVideos.filter(v => v.src && /^https?:\/\//i.test(v.src));
  await triggerDownload(list);
});

rescanBtn.addEventListener('click', scanActiveTab);
scanActiveTab();
