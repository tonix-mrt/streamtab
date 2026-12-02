(() => {
  function collectVideos(root = document, list = []) {
    const videos = root.querySelectorAll('video');
    for (const video of videos) {
      list.push(video);
    }
    const allElements = root.querySelectorAll('*');
    for (const el of allElements) {
      if (el.shadowRoot) {
        collectVideos(el.shadowRoot, list);
      }
    }
    return list;
  }

  function resolveVideoSrc(video) {
    if (video.currentSrc) return video.currentSrc;
    if (video.src) return video.src;
    const source = video.querySelector('source[src]');
    if (source?.src) return source.src;
    if (video.dataset?.src) return video.dataset.src;
    const dataSource = video.querySelector('source[data-src]');
    if (dataSource?.dataset?.src) return dataSource.dataset.src;
    return '';
  }

  window.__streamTabScan = function () {
    const videos = collectVideos(document);
    window.__streamTabVideos = videos;

    return videos
      .map((video, videoIndex) => {
        const rect = video.getBoundingClientRect();
        const src = resolveVideoSrc(video);
        const hasMedia = Boolean(src) || video.readyState > 0 || video.videoWidth > 0 || Boolean(video.poster);
        if (!hasMedia) return null;

        return {
          videoIndex,
          src,
          isBlob: src.startsWith('blob:'),
          videoWidth: video.videoWidth || 0,
          videoHeight: video.videoHeight || 0,
          displayWidth: Math.round(rect.width),
          displayHeight: Math.round(rect.height),
          duration: Number.isFinite(video.duration) ? video.duration : 0,
          currentTime: Number.isFinite(video.currentTime) ? video.currentTime : 0,
          playbackRate: video.playbackRate || 1,
          paused: video.paused,
          muted: video.muted,
          poster: video.poster || '',
          title: video.getAttribute('aria-label') || video.title || document.title || location.hostname,
          frameHost: location.hostname
        };
      })
      .filter(Boolean);
  };

  if (window.__streamTabInitialized) return;
  window.__streamTabInitialized = true;

  const activePeers = new Map();

  function getVideoByIndex(index) {
    if (!Array.isArray(window.__streamTabVideos)) {
      window.__streamTabScan();
    }
    return window.__streamTabVideos?.[index] || collectVideos(document)[index] || null;
  }

  function cleanupPeer(streamId) {
    const entry = activePeers.get(streamId);
    if (!entry) return;
    try {
      entry.pc.close();
    } catch {
      // ignore
    }
    activePeers.delete(streamId);
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    (async () => {
      try {
        switch (message.type) {
          case 'PAUSE_VIDEO': {
            const video = getVideoByIndex(message.videoIndex);
            if (video && !video.paused) {
              video.pause();
            }
            sendResponse({ ok: true });
            break;
          }

          case 'START_STREAM': {
            const { videoIndex, streamId, playerTabId } = message;
            const video = getVideoByIndex(videoIndex);
            if (!video) {
              sendResponse({ ok: false, error: 'Video-Element wurde nicht mehr gefunden.' });
              return;
            }

            const captureFn = video.captureStream || video.webkitCaptureStream;
            if (typeof captureFn !== 'function') {
              sendResponse({ ok: false, error: 'captureStream() wird für dieses Video nicht unterstützt.' });
              return;
            }

            let mediaStream;
            try {
              mediaStream = captureFn.call(video);
            } catch (err) {
              sendResponse({
                ok: false,
                error: `Stream-Erfassung blockiert (z. B. Cross-Origin oder DRM): ${err.message}`
              });
              return;
            }

            cleanupPeer(streamId);

            const pc = new RTCPeerConnection({ iceServers: [] });
            activePeers.set(streamId, { pc, video });

            for (const track of mediaStream.getTracks()) {
              pc.addTrack(track, mediaStream);
            }

            pc.onicecandidate = (event) => {
              if (!event.candidate) return;
              chrome.runtime.sendMessage({
                type: 'SIGNAL_TO_PLAYER',
                playerTabId,
                payload: {
                  type: 'ICE_CANDIDATE',
                  streamId,
                  candidate: event.candidate.toJSON()
                }
              }).catch(() => {});
            };

            pc.onconnectionstatechange = () => {
              if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
                cleanupPeer(streamId);
              }
            };

            if (video.paused) {
              video.play().catch(() => {});
            }

            const offer = await pc.createOffer();
            await pc.setLocalDescription(offer);

            sendResponse({
              ok: true,
              sdp: pc.localDescription.toJSON(),
              meta: {
                duration: Number.isFinite(video.duration) ? video.duration : 0,
                currentTime: Number.isFinite(video.currentTime) ? video.currentTime : 0,
                paused: video.paused
              }
            });
            break;
          }

          case 'ANSWER': {
            const entry = activePeers.get(message.streamId);
            if (entry && message.sdp) {
              await entry.pc.setRemoteDescription(new RTCSessionDescription(message.sdp));
            }
            sendResponse({ ok: true });
            break;
          }

          case 'ICE_CANDIDATE': {
            const entry = activePeers.get(message.streamId);
            if (entry && message.candidate) {
              await entry.pc.addIceCandidate(new RTCIceCandidate(message.candidate));
            }
            sendResponse({ ok: true });
            break;
          }

          case 'STOP_STREAM': {
            cleanupPeer(message.streamId);
            sendResponse({ ok: true });
            break;
          }

          case 'REMOTE_CONTROL': {
            const entry = activePeers.get(message.streamId);
            const video = entry?.video || getVideoByIndex(message.videoIndex);
            if (!video) {
              sendResponse({ ok: false });
              return;
            }
            if (message.action === 'play') await video.play().catch(() => {});
            if (message.action === 'pause') video.pause();
            if (message.action === 'toggle') {
              if (video.paused) await video.play().catch(() => {});
              else video.pause();
            }
            if (message.action === 'seek' && Number.isFinite(message.time)) {
              video.currentTime = Math.max(0, message.time);
            }
            if (message.action === 'seekBy' && Number.isFinite(message.delta)) {
              video.currentTime = Math.max(0, video.currentTime + message.delta);
            }
            sendResponse({
              ok: true,
              paused: video.paused,
              currentTime: video.currentTime,
              duration: Number.isFinite(video.duration) ? video.duration : 0
            });
            break;
          }

          default:
            sendResponse({ ok: false });
        }
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || String(err) });
      }
    })();
    return true;
  });
})();
