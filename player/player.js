const params = new URLSearchParams(location.search);
const mode = params.get('mode') || 'direct';
const sourceTabId = Number(params.get('sourceTabId'));
const frameId = Number(params.get('frameId') || 0);
const videoIndex = Number(params.get('videoIndex') || 0);
const rawSrc = params.get('src') || '';
const initialTime = Number(params.get('currentTime') || 0);
const initialRate = Number(params.get('playbackRate') || 1);
const videoTitle = params.get('title') || 'Video';

const videoEl = document.getElementById('video');
const topbarEl = document.getElementById('topbar');
const modeBadgeEl = document.getElementById('modeBadge');
const videoTitleEl = document.getElementById('videoTitle');
const remoteControlsGroup = document.getElementById('remoteControlsGroup');
const remoteBackBtn = document.getElementById('remoteBackBtn');
const remoteToggleBtn = document.getElementById('remoteToggleBtn');
const remoteFwdBtn = document.getElementById('remoteFwdBtn');
const muteSourceBtn = document.getElementById('muteSourceBtn');
const sourceTabBtn = document.getElementById('sourceTabBtn');
const rawUrlBtn = document.getElementById('rawUrlBtn');
const pipBtn = document.getElementById('pipBtn');
const overlayEl = document.getElementById('overlay');
const overlayTitleEl = document.getElementById('overlayTitle');
const overlayMessageEl = document.getElementById('overlayMessage');
const overlayActionsEl = document.getElementById('overlayActions');

document.title = `${videoTitle} – StreamTab`;
videoTitleEl.textContent = videoTitle;

let hideTimer = null;
let peerConnection = null;
let streamId = null;

function showTopbar() {
  topbarEl.classList.remove('hidden');
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    topbarEl.classList.add('hidden');
  }, 2600);
}

document.addEventListener('mousemove', showTopbar);
topbarEl.addEventListener('mouseenter', () => clearTimeout(hideTimer));
topbarEl.addEventListener('mouseleave', showTopbar);
showTopbar();

function showOverlay(title, message, buttons = []) {
  overlayTitleEl.textContent = title;
  overlayMessageEl.textContent = message;
  overlayActionsEl.replaceChildren();
  for (const btnCfg of buttons) {
    const btn = document.createElement('button');
    btn.className = `btn ${btnCfg.primary ? 'btn-primary' : ''}`;
    btn.textContent = btnCfg.label;
    btn.addEventListener('click', btnCfg.onClick);
    overlayActionsEl.appendChild(btn);
  }
  overlayEl.hidden = false;
}

function hideOverlay() {
  overlayEl.hidden = true;
}

async function sendToContent(payload) {
  return chrome.runtime.sendMessage({
    type: 'SIGNAL_TO_CONTENT',
    sourceTabId,
    frameId,
    payload
  });
}

function startDirectMode() {
  modeBadgeEl.textContent = 'Direkt-Stream';
  remoteControlsGroup.hidden = true;
  if (rawSrc) {
    rawUrlBtn.hidden = false;
  }

  videoEl.src = rawSrc;

  videoEl.addEventListener('loadedmetadata', () => {
    if (initialTime > 0 && Number.isFinite(videoEl.duration) && initialTime < videoEl.duration) {
      videoEl.currentTime = initialTime;
    }
    if (initialRate > 0) {
      videoEl.playbackRate = initialRate;
    }
    videoEl.play().catch(() => {});
  }, { once: true });

  videoEl.addEventListener('error', () => {
    const buttons = [
      {
        label: 'Als Live-Stream (wie PiP) verbinden',
        primary: true,
        onClick: () => {
          hideOverlay();
          startStreamMode();
        }
      }
    ];
    if (rawSrc) {
      buttons.push({
        label: 'Rohe URL direkt öffnen',
        onClick: () => {
          location.href = rawSrc;
        }
      });
    }
    showOverlay(
      'Direkt-Stream blockiert',
      'Der Server blockiert die direkte Einbettung (z. B. CORS oder Referer-Schutz). Du kannst den Stream stattdessen live aus dem Quell-Tab spiegeln.',
      buttons
    );
  }, { once: true });
}

async function startStreamMode() {
  modeBadgeEl.textContent = 'Live-Stream (wie PiP)';
  remoteControlsGroup.hidden = false;
  rawUrlBtn.hidden = true;

  showOverlay('Verbinde Videostream…', 'Der rohe Videostream wird aus dem Quell-Tab übernommen.');

  streamId = crypto.randomUUID();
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
    if (!event.candidate) return;
    sendToContent({
      type: 'ICE_CANDIDATE',
      streamId,
      candidate: event.candidate.toJSON()
    }).catch(() => {});
  };

  peerConnection.onconnectionstatechange = () => {
    if (peerConnection.connectionState === 'disconnected' || peerConnection.connectionState === 'failed') {
      showOverlay(
        'Stream unterbrochen',
        'Die Verbindung zum Quell-Tab wurde getrennt (möglicherweise wurde der Tab geschlossen oder neu geladen).',
        [
          {
            label: 'Erneut verbinden',
            primary: true,
            onClick: () => startStreamMode()
          },
          {
            label: 'Zum Quell-Tab',
            onClick: () => chrome.runtime.sendMessage({ type: 'FOCUS_SOURCE_TAB', sourceTabId })
          }
        ]
      );
    }
  };

  try {
    const res = await sendToContent({
      type: 'START_STREAM',
      videoIndex,
      streamId
    });

    if (!res?.ok || !res.response?.ok) {
      throw new Error(res?.response?.error || res?.error || 'Stream konnte nicht gestartet werden.');
    }

    await peerConnection.setRemoteDescription(new RTCSessionDescription(res.response.sdp));
    const answer = await peerConnection.createAnswer();
    await peerConnection.setLocalDescription(answer);

    await sendToContent({
      type: 'ANSWER',
      streamId,
      sdp: peerConnection.localDescription.toJSON()
    });
  } catch (err) {
    showOverlay(
      'Stream nicht verfügbar',
      err.message,
      [
        {
          label: 'Zum Quell-Tab',
          primary: true,
          onClick: () => chrome.runtime.sendMessage({ type: 'FOCUS_SOURCE_TAB', sourceTabId })
        }
      ]
    );
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    if (message.type === 'ICE_CANDIDATE' && message.streamId === streamId && peerConnection && message.candidate) {
      try {
        await peerConnection.addIceCandidate(new RTCIceCandidate(message.candidate));
      } catch {
        // ignore late candidates
      }
    }
    sendResponse({ ok: true });
  })();
  return true;
});

remoteBackBtn.addEventListener('click', () => {
  sendToContent({ type: 'REMOTE_CONTROL', streamId, videoIndex, action: 'seekBy', delta: -10 }).catch(() => {});
});
remoteToggleBtn.addEventListener('click', () => {
  sendToContent({ type: 'REMOTE_CONTROL', streamId, videoIndex, action: 'toggle' }).catch(() => {});
});
remoteFwdBtn.addEventListener('click', () => {
  sendToContent({ type: 'REMOTE_CONTROL', streamId, videoIndex, action: 'seekBy', delta: 10 }).catch(() => {});
});

muteSourceBtn.addEventListener('click', async () => {
  const res = await chrome.runtime.sendMessage({ type: 'TOGGLE_SOURCE_MUTE', sourceTabId });
  if (res?.ok) {
    muteSourceBtn.textContent = res.muted ? 'Quell-Tab stumm ✓' : 'Quell-Tab Ton';
  }
});

sourceTabBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'FOCUS_SOURCE_TAB', sourceTabId });
});

rawUrlBtn.addEventListener('click', () => {
  if (rawSrc) {
    chrome.tabs.create({ url: rawSrc, active: true });
  }
});

pipBtn.addEventListener('click', async () => {
  try {
    if (document.pictureInPictureElement) {
      await document.exitPictureInPicture();
    } else {
      await videoEl.requestPictureInPicture();
    }
  } catch {
    // ignore if PiP unavailable
  }
});

window.addEventListener('pagehide', () => {
  if (streamId) {
    sendToContent({ type: 'STOP_STREAM', streamId }).catch(() => {});
  }
});

if (mode === 'stream' || !rawSrc || rawSrc.startsWith('blob:')) {
  startStreamMode();
} else {
  startDirectMode();
}
