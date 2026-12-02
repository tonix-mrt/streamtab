const params = new URLSearchParams(location.search);
const sourceTabId = Number(params.get('sourceTabId'));
const pageTitle = params.get('title') || 'Videoliste';

const videoEl = document.getElementById('video');
const modeBadgeEl = document.getElementById('modeBadge');
const counterEl = document.getElementById('counter');
const currentTitleEl = document.getElementById('currentTitle');
const prevBtn = document.getElementById('prevBtn');
const nextBtn = document.getElementById('nextBtn');
const autoNextToggle = document.getElementById('autoNextToggle');
const downloadCurrentBtn = document.getElementById('downloadCurrentBtn');
const rawUrlBtn = document.getElementById('rawUrlBtn');
const pipBtn = document.getElementById('pipBtn');
const sourceTabBtn = document.getElementById('sourceTabBtn');
const refreshBtn = document.getElementById('refreshBtn');
const listCountEl = document.getElementById('listCount');
const playlistEl = document.getElementById('playlist');
const bulkBarEl = document.getElementById('bulkBar');
const selectAllCheckbox = document.getElementById('selectAllCheckbox');
const downloadSelectedBtn = document.getElementById('downloadSelectedBtn');
const downloadAllBtn = document.getElementById('downloadAllBtn');
const overlayEl = document.getElementById('overlay');
const overlayTitleEl = document.getElementById('overlayTitle');
const overlayMessageEl = document.getElementById('overlayMessage');
const overlayActionsEl = document.getElementById('overlayActions');

document.title = `${pageTitle} – StreamTab Playlist`;

let videos = [];
let currentIndex = -1;
const selectedIndices = new Set();
let peerConnection = null;
let activeStreamId = null;
let activeStreamVideo = null;
let sourceMutedByUs = false;

function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  const hrs = Math.floor(mins / 60);
  if (hrs > 0) {
    return `${hrs}:${String(mins % 60).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function showOverlay(title, message, buttons = []) {
  overlayTitleEl.textContent = title;
  overlayMessageEl.textContent = message;
  overlayActionsEl.replaceChildren();
  for (const cfg of buttons) {
    const btn = document.createElement('button');
    btn.className = `btn ${cfg.primary ? 'btn-primary' : ''}`;
    btn.textContent = cfg.label;
    btn.addEventListener('click', cfg.onClick);
    overlayActionsEl.appendChild(btn);
  }
  overlayEl.hidden = false;
}

function hideOverlay() {
  overlayEl.hidden = true;
}

async function sendToContent(video, payload) {
  return chrome.runtime.sendMessage({
    type: 'SIGNAL_TO_CONTENT',
    sourceTabId,
    frameId: video.frameId ?? 0,
    payload
  });
}

async function stopActiveStream() {
  if (peerConnection) {
    try {
      peerConnection.close();
    } catch {
      // ignore
    }
    peerConnection = null;
  }
  if (activeStreamId && activeStreamVideo) {
    sendToContent(activeStreamVideo, { type: 'STOP_STREAM', streamId: activeStreamId }).catch(() => {});
  }
  activeStreamId = null;
  activeStreamVideo = null;

  if (sourceMutedByUs) {
    sourceMutedByUs = false;
    chrome.runtime.sendMessage({ type: 'TOGGLE_SOURCE_MUTE', sourceTabId, muted: false }).catch(() => {});
  }
}

function updateNavButtons() {
  prevBtn.disabled = currentIndex <= 0;
  nextBtn.disabled = currentIndex < 0 || currentIndex >= videos.length - 1;
  counterEl.textContent = videos.length ? `${Math.max(0, currentIndex) + 1} / ${videos.length}` : '0 / 0';
}

function updateBulkUI() {
  const downloadableIndices = videos
    .map((v, i) => (v.src && /^https?:\/\//i.test(v.src) ? i : -1))
    .filter(i => i >= 0);

  bulkBarEl.hidden = downloadableIndices.length === 0;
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
      listCountEl.textContent = 'Download abgebrochen';
      setTimeout(() => {
        listCountEl.textContent = `${videos.length} ${videos.length === 1 ? 'Video' : 'Videos'} gefunden`;
      }, 2000);
    } else if (res.started > 0) {
      listCountEl.textContent = `${res.started} Download${res.started === 1 ? '' : 's'} gestartet`;
      setTimeout(() => {
        listCountEl.textContent = `${videos.length} ${videos.length === 1 ? 'Video' : 'Videos'} gefunden`;
      }, 2500);
    } else {
      showOverlay('Download fehlgeschlagen', res.errors?.[0] || 'Kein direkter Download möglich.', [
        { label: 'OK', primary: true, onClick: hideOverlay }
      ]);
    }
  } catch (err) {
    showOverlay('Download-Fehler', err.message, [
      { label: 'OK', primary: true, onClick: hideOverlay }
    ]);
  }
}

function renderPlaylist() {
  playlistEl.replaceChildren();
  listCountEl.textContent = `${videos.length} ${videos.length === 1 ? 'Video' : 'Videos'} gefunden`;

  videos.forEach((video, index) => {
    const li = document.createElement('li');
    const row = document.createElement('div');
    row.className = `playlist-item ${index === currentIndex ? 'active' : ''}`;

    const isDirect = Boolean(video.src && /^https?:\/\//i.test(video.src));

    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.className = 'item-check';
    checkbox.disabled = !isDirect;
    checkbox.checked = isDirect && selectedIndices.has(index);
    checkbox.title = isDirect ? 'Für Download auswählen' : 'Live/Blob-Stream nicht direkt downloadbar';
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) selectedIndices.add(index);
      else selectedIndices.delete(index);
      updateBulkUI();
    });

    const mainBtn = document.createElement('button');
    mainBtn.className = 'item-main';

    const top = document.createElement('div');
    top.className = 'item-top';

    const idxSpan = document.createElement('span');
    idxSpan.className = 'item-index';
    idxSpan.textContent = `#${index + 1}`;

    const titleSpan = document.createElement('span');
    titleSpan.className = 'item-title';
    titleSpan.textContent = video.title || video.frameHost || `Video ${index + 1}`;

    const typeSpan = document.createElement('span');
    typeSpan.className = 'badge';
    typeSpan.textContent = isDirect ? 'Direkt' : 'Live';

    top.append(idxSpan, titleSpan, typeSpan);

    const meta = document.createElement('div');
    meta.className = 'item-meta';

    const metaLeft = document.createElement('div');
    metaLeft.className = 'item-meta-left';
    const res = video.videoWidth && video.videoHeight
      ? `${video.videoWidth}×${video.videoHeight}`
      : (video.displayWidth && video.displayHeight ? `${video.displayWidth}×${video.displayHeight}` : '');
    for (const part of [video.frameHost, res].filter(Boolean)) {
      const span = document.createElement('span');
      span.textContent = part;
      metaLeft.appendChild(span);
    }

    const durSpan = document.createElement('span');
    durSpan.className = 'item-duration';
    durSpan.dataset.index = String(index);
    durSpan.textContent = formatTime(video.duration) || '--:--';

    meta.append(metaLeft, durSpan);
    mainBtn.append(top, meta);
    mainBtn.addEventListener('click', () => playIndex(index));

    row.append(checkbox, mainBtn);

    if (isDirect) {
      const dlBtn = document.createElement('button');
      dlBtn.className = 'btn item-dl-btn';
      dlBtn.textContent = '⬇';
      dlBtn.title = 'Video herunterladen';
      dlBtn.addEventListener('click', () => triggerDownload([video]));
      row.appendChild(dlBtn);
    }

    li.appendChild(row);
    playlistEl.appendChild(li);
  });

  updateBulkUI();
  updateNavButtons();
}

function updateItemDuration(index, duration) {
  if (!Number.isFinite(duration) || duration <= 0 || !videos[index]) return;
  videos[index].duration = duration;
  const el = playlistEl.querySelector(`.item-duration[data-index="${index}"]`);
  if (el) {
    el.textContent = formatTime(duration);
  }
}

function probeMissingDurations() {
  videos.forEach((video, index) => {
    if (video.duration > 0) return;
    if (!video.src || !/^https?:\/\//i.test(video.src)) return;

    const probe = document.createElement('video');
    probe.preload = 'metadata';
    probe.muted = true;
    probe.src = video.src;

    const cleanup = () => {
      probe.removeAttribute('src');
      probe.load();
    };

    probe.addEventListener('loadedmetadata', () => {
      if (Number.isFinite(probe.duration) && probe.duration > 0) {
        updateItemDuration(index, probe.duration);
      }
      cleanup();
    }, { once: true });

    probe.addEventListener('error', cleanup, { once: true });
  });
}

async function playIndex(index, forceStream = false, autoplay = true) {
  if (index < 0 || index >= videos.length) return;

  await stopActiveStream();
  hideOverlay();

  currentIndex = index;
  const video = videos[index];
  const isDirect = !forceStream && Boolean(video.src && /^https?:\/\//i.test(video.src));

  currentTitleEl.textContent = video.title || video.frameHost || `Video ${index + 1}`;
  renderPlaylist();

  videoEl.onerror = null;
  videoEl.srcObject = null;
  videoEl.removeAttribute('src');
  videoEl.load();

  if (isDirect) {
    modeBadgeEl.textContent = 'Direkt-Stream';
    rawUrlBtn.hidden = false;
    downloadCurrentBtn.hidden = false;
    videoEl.src = video.src;
    if (autoplay) {
      videoEl.play().catch(() => {});
    }

    videoEl.onerror = () => {
      const buttons = [];
      if (!video.isNetworkStream && video.videoIndex >= 0) {
        buttons.push({
          label: 'Als Live-Stream verbinden',
          primary: true,
          onClick: () => playIndex(index, true)
        });
      }
      buttons.push({
        label: 'Rohe URL im Tab öffnen',
        onClick: async () => {
          const tab = await chrome.tabs.getCurrent();
          await chrome.tabs.create({
            url: video.src,
            windowId: tab?.windowId,
            active: true
          });
        }
      });
      if (index < videos.length - 1) {
        buttons.push({
          label: 'Nächstes Video',
          onClick: () => playIndex(index + 1)
        });
      }
      showOverlay(
        'Direkt-Stream blockiert',
        'Dieser Stream wird vom Server blockiert (z. B. CORS/Referer).',
        buttons
      );
    };
    return;
  }

  // Live stream via captureStream() + WebRTC
  modeBadgeEl.textContent = 'Live-Stream';
  rawUrlBtn.hidden = true;
  downloadCurrentBtn.hidden = true;

  if (video.isNetworkStream || video.videoIndex < 0) {
    showOverlay('Stream nicht direkt abspielbar', 'Für diese Netzwerk-URL ist kein Live-Capture verfügbar.');
    return;
  }

  if (!autoplay) {
    showOverlay(
      video.title || 'Live-Stream bereit',
      'Klicke auf „Abspielen“, um den Live-Stream zu starten.',
      [
        {
          label: 'Abspielen',
          primary: true,
          onClick: () => playIndex(index, forceStream, true)
        }
      ]
    );
    return;
  }

  showOverlay('Verbinde Videostream…', 'Der rohe Videostream wird aus dem Quell-Tab übernommen.');

  activeStreamId = crypto.randomUUID();
  activeStreamVideo = video;
  peerConnection = new RTCPeerConnection({ iceServers: [] });

  peerConnection.ontrack = (event) => {
    const [remoteStream] = event.streams;
    if (remoteStream && videoEl.srcObject !== remoteStream) {
      videoEl.srcObject = remoteStream;
      videoEl.play().catch(() => {});
      hideOverlay();
    }
  };

  peerConnection.onicecandidate = (event) => {
    if (!event.candidate || !activeStreamVideo) return;
    sendToContent(activeStreamVideo, {
      type: 'ICE_CANDIDATE',
      streamId: activeStreamId,
      candidate: event.candidate.toJSON()
    }).catch(() => {});
  };

  try {
    await chrome.runtime.sendMessage({ type: 'TOGGLE_SOURCE_MUTE', sourceTabId, muted: true });
    sourceMutedByUs = true;

    const res = await sendToContent(video, {
      type: 'START_STREAM',
      videoIndex: video.videoIndex,
      streamId: activeStreamId
    });

    if (!res?.ok || !res.response?.ok) {
      throw new Error(res?.response?.error || res?.error || 'Stream konnte nicht gestartet werden.');
    }

    await peerConnection.setRemoteDescription(new RTCSessionDescription(res.response.sdp));
    const answer = await peerConnection.createAnswer();
    await peerConnection.setLocalDescription(answer);

    await sendToContent(video, {
      type: 'ANSWER',
      streamId: activeStreamId,
      sdp: peerConnection.localDescription.toJSON()
    });
  } catch (err) {
    showOverlay('Live-Stream fehlgeschlagen', err.message, [
      ...(index < videos.length - 1
        ? [{ label: 'Nächstes Video', primary: true, onClick: () => playIndex(index + 1) }]
        : [])
    ]);
  }
}

async function loadVideos(autoPlayFirst = true) {
  showOverlay('Scanne Quell-Tab…', 'Suche alle eingebetteten Videos auf der Seite.');
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'SCAN_VIDEOS',
      tabId: sourceTabId
    });
    if (!res?.ok) {
      throw new Error(res?.error || 'Scan fehlgeschlagen');
    }
    videos = res.videos || [];
    selectedIndices.clear();
    if (!videos.length) {
      currentIndex = -1;
      renderPlaylist();
      showOverlay(
        'Keine Videos gefunden',
        'Starte auf der Quellseite ggf. kurz das Video oder aktualisiere die Liste.'
      );
      return;
    }

    hideOverlay();
    if (currentIndex < 0 || currentIndex >= videos.length) {
      await playIndex(0, false, autoPlayFirst);
    } else {
      renderPlaylist();
    }
    probeMissingDurations();
  } catch (err) {
    showOverlay('Fehler beim Laden', err.message);
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    if (message.type === 'ICE_CANDIDATE' && message.streamId === activeStreamId && peerConnection && message.candidate) {
      try {
        await peerConnection.addIceCandidate(new RTCIceCandidate(message.candidate));
      } catch {
        // ignore
      }
    }
    sendResponse({ ok: true });
  })();
  return true;
});

videoEl.addEventListener('loadedmetadata', () => {
  if (currentIndex >= 0 && Number.isFinite(videoEl.duration) && videoEl.duration > 0) {
    updateItemDuration(currentIndex, videoEl.duration);
  }
});

videoEl.addEventListener('ended', () => {
  if (autoNextToggle.checked && currentIndex >= 0 && currentIndex < videos.length - 1) {
    playIndex(currentIndex + 1);
  }
});

prevBtn.addEventListener('click', () => {
  if (currentIndex > 0) playIndex(currentIndex - 1);
});

nextBtn.addEventListener('click', () => {
  if (currentIndex < videos.length - 1) playIndex(currentIndex + 1);
});

refreshBtn.addEventListener('click', () => loadVideos(currentIndex < 0));

downloadCurrentBtn.addEventListener('click', () => {
  const video = videos[currentIndex];
  if (video) triggerDownload([video]);
});

selectAllCheckbox.addEventListener('change', () => {
  selectedIndices.clear();
  if (selectAllCheckbox.checked) {
    videos.forEach((v, i) => {
      if (v.src && /^https?:\/\//i.test(v.src)) selectedIndices.add(i);
    });
  }
  playlistEl.querySelectorAll('.item-check:not(:disabled)').forEach((cb) => {
    cb.checked = selectAllCheckbox.checked;
  });
  updateBulkUI();
});

downloadSelectedBtn.addEventListener('click', () => {
  const list = [...selectedIndices].map(i => videos[i]).filter(Boolean);
  triggerDownload(list);
});

downloadAllBtn.addEventListener('click', () => {
  const list = videos.filter(v => v.src && /^https?:\/\//i.test(v.src));
  triggerDownload(list);
});

rawUrlBtn.addEventListener('click', async () => {
  const video = videos[currentIndex];
  if (!video?.src) return;
  const tab = await chrome.tabs.getCurrent();
  await chrome.tabs.create({
    url: video.src,
    windowId: tab?.windowId,
    index: (tab?.index ?? 0) + 1,
    active: true
  });
});

pipBtn.addEventListener('click', async () => {
  try {
    if (document.pictureInPictureElement) {
      await document.exitPictureInPicture();
    } else {
      await videoEl.requestPictureInPicture();
    }
  } catch {
    // ignore
  }
});

sourceTabBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'FOCUS_SOURCE_TAB', sourceTabId });
});

window.addEventListener('pagehide', () => {
  stopActiveStream();
});

loadVideos(false);
