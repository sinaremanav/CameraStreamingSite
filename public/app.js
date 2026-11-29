// OmniCam Surveillance & Camera Streaming System
// Multi-Camera WebRTC Broadcast & Single-Camera Focused Monitor

const RTC_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' }
  ]
};

// Application State
const state = {
  role: 'viewer', // 'viewer' | 'broadcaster'
  roomId: localStorage.getItem('omnicam_roomId') || 'main-hub',
  password: localStorage.getItem('omnicam_password') || 'cctv123',
  hostLabel: localStorage.getItem('omnicam_hostLabel') || 'Device Node 1',
  socket: null,

  // Broadcaster State
  broadcaster: {
    // feedId -> { feedId, deviceId, label, stream, pcMap: Map(viewerId -> { pc, candidateQueue: [] }) }
    feeds: new Map(),
    availableDevices: []
  },

  // Viewer State
  viewer: {
    // feedId -> { broadcasterId, feedId, label, pc, stream, candidateQueue: [] }
    remoteFeeds: new Map(),
    selectedFeedId: null,
    // feedId -> { recorder, chunks, timerInterval, seconds }
    recordings: new Map()
  },

  savedMediaCount: 0
};

// DOM Elements
const dom = {
  // Navigation & Badges
  badgeStatus: document.getElementById('connection-status-badge'),
  roomLabel: document.getElementById('current-room-label'),
  liveClock: document.getElementById('live-clock'),
  btnOpenSettings: document.getElementById('btn-open-settings'),

  // Role Switcher
  tabViewer: document.getElementById('tab-viewer'),
  tabBroadcaster: document.getElementById('tab-broadcaster'),
  sectionViewer: document.getElementById('section-viewer'),
  sectionBroadcaster: document.getElementById('section-broadcaster'),

  // Viewer Stage & Channels
  onlineCamerasCount: document.getElementById('online-cameras-count'),
  cameraChannelsStrip: document.getElementById('camera-channels-strip'),
  btnRefreshFeeds: document.getElementById('btn-refresh-feeds'),
  mainMonitorVideo: document.getElementById('main-monitor-video'),
  mainCameraNameBadge: document.getElementById('main-camera-name-badge'),
  overlayLiveStatus: document.getElementById('overlay-live-status'),
  mainRecIndicator: document.getElementById('main-rec-indicator'),
  mainRecTimer: document.getElementById('main-rec-timer'),
  mainTimestampWatermark: document.getElementById('main-timestamp-watermark'),
  webrtcHealthBadge: document.getElementById('webrtc-health-badge'),
  videoConnectingOverlay: document.getElementById('video-connecting-overlay'),
  connectingOverlayText: document.getElementById('connecting-overlay-text'),
  currentActiveCamTitle: document.getElementById('current-active-cam-title'),
  currentActiveCamMeta: document.getElementById('current-active-cam-meta'),

  // Viewer Action Buttons
  btnAudioToggle: document.getElementById('btn-audio-toggle'),
  btnMainSnapshot: document.getElementById('btn-main-snapshot'),
  btnMainRecord: document.getElementById('btn-main-record'),
  btnMainFullscreen: document.getElementById('btn-main-fullscreen'),

  // Saved Media
  recordingsList: document.getElementById('recordings-list'),
  recordingsCount: document.getElementById('recordings-count'),

  // Broadcaster Elements
  cameraDeviceSelect: document.getElementById('camera-device-select'),
  cameraQualitySelect: document.getElementById('camera-quality-select'),
  includeAudioToggle: document.getElementById('include-audio-toggle'),
  btnStartSelectedCam: document.getElementById('btn-start-selected-cam'),
  btnStartAllCams: document.getElementById('btn-start-all-cams'),
  btnStopAllCams: document.getElementById('btn-stop-all-cams'),
  activeCamerasCount: document.getElementById('active-cameras-count'),
  localPreviewsGrid: document.getElementById('local-previews-grid'),

  // Settings Modal
  settingsModal: document.getElementById('settings-modal'),
  btnCloseSettings: document.getElementById('btn-close-settings'),
  btnSaveSettings: document.getElementById('btn-save-settings'),
  settingRoomId: document.getElementById('setting-room-id'),
  settingRoomPassword: document.getElementById('setting-room-password'),
  settingHostLabel: document.getElementById('setting-host-label')
};

// ==========================================
// 1. Clock & Utilities
// ==========================================
function updateClock() {
  const now = new Date();
  const timeStr = now.toTimeString().split(' ')[0] + ' UTC';
  dom.liveClock.textContent = timeStr;
  dom.mainTimestampWatermark.textContent = `OMNICAM CCTV | ${timeStr}`;
}
setInterval(updateClock, 1000);
updateClock();

function formatTime(totalSeconds) {
  const mins = Math.floor(totalSeconds / 60).toString().padStart(2, '0');
  const secs = (totalSeconds % 60).toString().padStart(2, '0');
  return `${mins}:${secs}`;
}

// ==========================================
// 2. Socket.io & Signaling
// ==========================================
function initSocket() {
  if (state.socket) {
    state.socket.disconnect();
  }

  dom.badgeStatus.textContent = 'CONNECTING';
  dom.badgeStatus.className = 'badge badge-disconnected';
  dom.roomLabel.textContent = state.roomId;

  const socket = io();
  state.socket = socket;

  socket.on('connect', () => {
    console.log('[Socket] Connected with ID:', socket.id);
    dom.badgeStatus.textContent = 'ONLINE';
    dom.badgeStatus.className = 'badge badge-connected';
    joinRoom();
  });

  socket.on('disconnect', () => {
    console.log('[Socket] Disconnected from signaling server');
    dom.badgeStatus.textContent = 'OFFLINE';
    dom.badgeStatus.className = 'badge badge-disconnected';
    dom.webrtcHealthBadge.textContent = 'Disconnected';
  });

  // When a broadcaster joins or updates feeds
  socket.on('broadcaster-joined', ({ broadcasterId, label, feeds }) => {
    console.log('[Viewer] Broadcaster registered:', label, feeds);
    if (state.role === 'viewer') {
      feeds.forEach(f => registerRemoteFeed(broadcasterId, f));
      renderCameraSelectorStrip();
    }
  });

  socket.on('broadcaster-updated', ({ broadcasterId, label, feeds }) => {
    console.log('[Viewer] Broadcaster updated feeds list:', feeds);
    if (state.role === 'viewer') {
      // Remove any feeds that are no longer in broadcaster's list
      const updatedFeedIds = new Set(feeds.map(f => f.feedId));
      for (const [fId, fData] of state.viewer.remoteFeeds.entries()) {
        if (fData.broadcasterId === broadcasterId && !updatedFeedIds.has(fId)) {
          removeRemoteFeed(fId);
        }
      }

      // Add newly added feeds
      feeds.forEach(f => registerRemoteFeed(broadcasterId, f));
      renderCameraSelectorStrip();
    }
  });

  socket.on('broadcaster-left', ({ broadcasterId }) => {
    console.log('[Viewer] Broadcaster disconnected:', broadcasterId);
    if (state.role === 'viewer') {
      for (const [fId, fData] of state.viewer.remoteFeeds.entries()) {
        if (fData.broadcasterId === broadcasterId) {
          removeRemoteFeed(fId);
        }
      }
      renderCameraSelectorStrip();
    }
  });

  // Broadcaster receives request to stream a feed to a viewer
  socket.on('viewer-request-feed', async ({ viewerId, feedId }) => {
    console.log(`[Broadcaster] Viewer ${viewerId} requested feed ${feedId}`);
    if (state.role === 'broadcaster' && state.broadcaster.feeds.has(feedId)) {
      await handleBroadcasterSendOffer(viewerId, feedId);
    }
  });

  // Viewer receives offer from broadcaster
  socket.on('webrtc-offer', async ({ senderId, feedId, sdp }) => {
    console.log(`[Viewer] Received WebRTC offer for feed ${feedId}`);
    if (state.role === 'viewer') {
      await handleViewerReceiveOffer(senderId, feedId, sdp);
    }
  });

  // Broadcaster receives answer from viewer
  socket.on('webrtc-answer', async ({ senderId, feedId, sdp }) => {
    console.log(`[Broadcaster] Received WebRTC answer for feed ${feedId}`);
    if (state.role === 'broadcaster') {
      await handleBroadcasterReceiveAnswer(senderId, feedId, sdp);
    }
  });

  // Both receive ICE Candidates
  socket.on('ice-candidate', async ({ senderId, feedId, candidate }) => {
    await handleIncomingIceCandidate(senderId, feedId, candidate);
  });
}

function joinRoom() {
  const currentFeeds = Array.from(state.broadcaster.feeds.values()).map(f => ({
    feedId: f.feedId,
    label: f.label
  }));

  const payload = {
    roomId: state.roomId,
    role: state.role,
    password: state.password,
    clientInfo: {
      label: state.hostLabel,
      feeds: currentFeeds
    }
  };

  state.socket.emit('join-room', payload, (res) => {
    if (!res?.success) {
      alert(`Room Access Error: ${res?.error || 'Failed to authenticate'}`);
      return;
    }

    if (state.role === 'viewer') {
      clearAllRemoteFeeds();
      if (res.broadcasters) {
        res.broadcasters.forEach(b => {
          b.feeds.forEach(f => registerRemoteFeed(b.broadcasterId, f));
        });
      }
      renderCameraSelectorStrip();
    }
  });
}

// ==========================================
// 3. Broadcaster Operations (Source Node)
// ==========================================

async function scanCameraDevices() {
  try {
    try {
      const probe = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      probe.getTracks().forEach(t => t.stop());
    } catch (e) {
      console.warn('Initial camera probe notice:', e.message);
    }

    const devices = await navigator.mediaDevices.enumerateDevices();
    const videoInputs = devices.filter(d => d.kind === 'videoinput');
    state.broadcaster.availableDevices = videoInputs;

    dom.cameraDeviceSelect.innerHTML = '';
    if (videoInputs.length === 0) {
      dom.cameraDeviceSelect.innerHTML = '<option value="">No cameras detected</option>';
      return;
    }

    videoInputs.forEach((dev, idx) => {
      const opt = document.createElement('option');
      opt.value = dev.deviceId;
      opt.textContent = dev.label || `Camera ${idx + 1} (USB/Internal)`;
      dom.cameraDeviceSelect.appendChild(opt);
    });
  } catch (err) {
    console.error('Error scanning camera devices:', err);
    dom.cameraDeviceSelect.innerHTML = '<option value="">Error scanning cameras</option>';
  }
}

async function startCamera(deviceId, customLabel = null) {
  const quality = parseInt(dom.cameraQualitySelect.value, 10);
  const includeAudio = dom.includeAudioToggle.checked;

  const resolutionMap = {
    1080: { width: { ideal: 1920 }, height: { ideal: 1080 } },
    720: { width: { ideal: 1280 }, height: { ideal: 720 } },
    480: { width: { ideal: 640 }, height: { ideal: 480 } }
  };

  const constraints = {
    video: {
      deviceId: deviceId ? { exact: deviceId } : undefined,
      ...resolutionMap[quality],
      frameRate: { ideal: 30, max: 30 }
    },
    audio: includeAudio
  };

  try {
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    const feedId = `cam_${Math.random().toString(36).substring(2, 9)}`;
    const feedLabel = customLabel || dom.cameraDeviceSelect.options[dom.cameraDeviceSelect.selectedIndex]?.text || `Camera ${state.broadcaster.feeds.size + 1}`;

    const feedObj = {
      feedId,
      deviceId,
      label: feedLabel,
      stream,
      pcMap: new Map() // viewerId -> { pc, candidateQueue: [] }
    };

    state.broadcaster.feeds.set(feedId, feedObj);
    renderLocalPreview(feedObj);
    notifyServerBroadcasterUpdated();

    dom.btnStopAllCams.disabled = false;
    dom.activeCamerasCount.textContent = `${state.broadcaster.feeds.size} Cameras Streaming`;

    return feedObj;
  } catch (err) {
    console.error('Failed to start camera:', err);
    alert(`Could not start camera: ${err.message}`);
  }
}

async function startAllCameras() {
  if (state.broadcaster.availableDevices.length === 0) {
    await scanCameraDevices();
  }

  const devices = state.broadcaster.availableDevices;
  if (devices.length === 0) {
    alert('No camera devices detected. Please connect your USB webcam(s).');
    return;
  }

  for (let i = 0; i < devices.length; i++) {
    const dev = devices[i];
    const alreadyRunning = Array.from(state.broadcaster.feeds.values()).some(f => f.deviceId === dev.deviceId);
    if (!alreadyRunning) {
      await startCamera(dev.deviceId, dev.label || `USB Camera ${i + 1}`);
    }
  }
}

function stopAllCameras() {
  for (const feed of state.broadcaster.feeds.values()) {
    feed.stream.getTracks().forEach(t => t.stop());
    feed.pcMap.forEach(client => {
      if (client.pc) client.pc.close();
    });
  }

  state.broadcaster.feeds.clear();
  dom.localPreviewsGrid.innerHTML = `
    <div class="preview-placeholder">
      No camera currently broadcasting from this device. Select a camera above and click "Stream".
    </div>
  `;
  dom.btnStopAllCams.disabled = true;
  dom.activeCamerasCount.textContent = '0 Cameras Streaming';

  notifyServerBroadcasterUpdated();
}

function notifyServerBroadcasterUpdated() {
  if (state.socket && state.role === 'broadcaster') {
    const feedsList = Array.from(state.broadcaster.feeds.values()).map(f => ({
      feedId: f.feedId,
      label: f.label
    }));
    state.socket.emit('update-feeds', { feeds: feedsList });
  }
}

function renderLocalPreview(feed) {
  const placeholder = dom.localPreviewsGrid.querySelector('.preview-placeholder');
  if (placeholder) {
    dom.localPreviewsGrid.innerHTML = '';
  }

  const card = document.createElement('div');
  card.className = 'camera-card';
  card.id = `local-card-${feed.feedId}`;

  card.innerHTML = `
    <div class="video-wrapper">
      <video id="local-video-${feed.feedId}" autoplay muted playsinline></video>
      <div class="video-overlay-top">
        <span class="overlay-chip"><span class="live-dot"></span> LOCAL SOURCE</span>
        <span class="overlay-chip">${feed.label}</span>
      </div>
    </div>
    <div class="card-controls">
      <div class="cam-meta">
        <span class="cam-name">${feed.label}</span>
        <span class="cam-host">Feed ID: ${feed.feedId}</span>
      </div>
      <button class="btn btn-danger btn-stop-single" data-feed="${feed.feedId}">Stop Stream</button>
    </div>
  `;

  dom.localPreviewsGrid.appendChild(card);
  const videoEl = document.getElementById(`local-video-${feed.feedId}`);
  videoEl.srcObject = feed.stream;

  card.querySelector('.btn-stop-single').addEventListener('click', () => {
    feed.stream.getTracks().forEach(t => t.stop());
    feed.pcMap.forEach(c => c.pc?.close());
    state.broadcaster.feeds.delete(feed.feedId);
    card.remove();

    if (state.broadcaster.feeds.size === 0) {
      stopAllCameras();
    } else {
      notifyServerBroadcasterUpdated();
      dom.activeCamerasCount.textContent = `${state.broadcaster.feeds.size} Cameras Streaming`;
    }
  });
}

// Broadcaster sends WebRTC Offer to requesting Viewer
async function handleBroadcasterSendOffer(viewerId, feedId) {
  const feed = state.broadcaster.feeds.get(feedId);
  if (!feed) return;

  const pc = new RTCPeerConnection(RTC_CONFIG);
  const clientData = {
    pc,
    candidateQueue: []
  };
  feed.pcMap.set(viewerId, clientData);

  // Add tracks from broadcaster stream to peer connection
  feed.stream.getTracks().forEach(track => {
    pc.addTrack(track, feed.stream);
  });

  pc.onicecandidate = (event) => {
    if (event.candidate) {
      state.socket.emit('ice-candidate', {
        targetId: viewerId,
        feedId,
        candidate: event.candidate
      });
    }
  };

  pc.onconnectionstatechange = () => {
    console.log(`[Broadcaster] PC state for ${viewerId}:`, pc.connectionState);
  };

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);

  state.socket.emit('webrtc-offer', {
    targetId: viewerId,
    feedId,
    sdp: pc.localDescription
  });
}

async function handleBroadcasterReceiveAnswer(viewerId, feedId, sdp) {
  const feed = state.broadcaster.feeds.get(feedId);
  if (feed && feed.pcMap.has(viewerId)) {
    const clientData = feed.pcMap.get(viewerId);
    const pc = clientData.pc;

    await pc.setRemoteDescription(new RTCSessionDescription(sdp));
    console.log(`[Broadcaster] Remote description set for viewer ${viewerId}`);

    // Flush any queued ICE candidates
    for (const cand of clientData.candidateQueue) {
      await pc.addIceCandidate(new RTCIceCandidate(cand));
    }
    clientData.candidateQueue = [];
  }
}

// ==========================================
// 4. Viewer Operations (Single Camera Focus)
// ==========================================

function registerRemoteFeed(broadcasterId, feed) {
  if (state.viewer.remoteFeeds.has(feed.feedId)) return;

  const feedData = {
    broadcasterId,
    feedId: feed.feedId,
    label: feed.label,
    pc: null,
    stream: null,
    candidateQueue: []
  };

  state.viewer.remoteFeeds.set(feed.feedId, feedData);

  // If no camera is currently selected, select this one as active!
  if (!state.viewer.selectedFeedId) {
    state.viewer.selectedFeedId = feed.feedId;
  }

  // Request stream from broadcaster
  requestRemoteFeedStream(feedData);
}

function requestRemoteFeedStream(feedData) {
  if (!state.socket || !state.socket.connected) return;

  console.log(`[Viewer] Requesting stream for feed ${feedData.feedId}`);
  state.socket.emit('request-feed', {
    broadcasterId: feedData.broadcasterId,
    feedId: feedData.feedId
  });
}

function removeRemoteFeed(feedId) {
  if (state.viewer.remoteFeeds.has(feedId)) {
    const f = state.viewer.remoteFeeds.get(feedId);
    if (f.pc) f.pc.close();
    state.viewer.remoteFeeds.delete(feedId);
  }

  if (state.viewer.selectedFeedId === feedId) {
    // Select the next available camera if any
    const remainingFeeds = Array.from(state.viewer.remoteFeeds.keys());
    if (remainingFeeds.length > 0) {
      selectActiveCamera(remainingFeeds[0]);
    } else {
      state.viewer.selectedFeedId = null;
      renderEmptyTheater();
    }
  }
}

function clearAllRemoteFeeds() {
  for (const f of state.viewer.remoteFeeds.values()) {
    if (f.pc) f.pc.close();
  }
  state.viewer.remoteFeeds.clear();
  state.viewer.selectedFeedId = null;
  renderEmptyTheater();
}

// Renders the camera channel buttons at the top of the monitor
function renderCameraSelectorStrip() {
  const container = dom.cameraChannelsStrip;
  container.innerHTML = '';

  const feeds = Array.from(state.viewer.remoteFeeds.values());
  dom.onlineCamerasCount.textContent = `${feeds.length} Camera${feeds.length === 1 ? '' : 's'} Online`;

  if (feeds.length === 0) {
    container.innerHTML = `
      <div class="channel-placeholder">
        No active camera broadcasts. Open this site on your camera device & click "Broadcast Camera Feeds".
      </div>
    `;
    renderEmptyTheater();
    return;
  }

  // If current selected feed is no longer present, pick the first
  if (!state.viewer.selectedFeedId || !state.viewer.remoteFeeds.has(state.viewer.selectedFeedId)) {
    state.viewer.selectedFeedId = feeds[0].feedId;
  }

  feeds.forEach((feed, index) => {
    const isSelected = feed.feedId === state.viewer.selectedFeedId;
    const btn = document.createElement('button');
    btn.className = `channel-btn ${isSelected ? 'active' : ''}`;
    btn.innerHTML = `
      <span class="channel-dot"></span>
      <span>📹 ${feed.label}</span>
      <span class="channel-tag">${isSelected ? 'DISPLAYING NOW' : 'SELECT'}</span>
    `;

    btn.addEventListener('click', () => {
      selectActiveCamera(feed.feedId);
    });

    container.appendChild(btn);
  });

  // Make sure the active camera is displaying on the main stage
  updateMainTheaterDisplay();
}

function selectActiveCamera(feedId) {
  if (!state.viewer.remoteFeeds.has(feedId)) return;
  state.viewer.selectedFeedId = feedId;
  renderCameraSelectorStrip();
}

function updateMainTheaterDisplay() {
  const feedId = state.viewer.selectedFeedId;
  if (!feedId || !state.viewer.remoteFeeds.has(feedId)) {
    renderEmptyTheater();
    return;
  }

  const feedData = state.viewer.remoteFeeds.get(feedId);
  dom.currentActiveCamTitle.textContent = feedData.label;
  dom.currentActiveCamMeta.textContent = `Feed ID: ${feedData.feedId} | Broadcaster: ${feedData.broadcasterId}`;
  dom.mainCameraNameBadge.textContent = feedData.label;

  const videoEl = dom.mainMonitorVideo;

  if (feedData.stream) {
    if (videoEl.srcObject !== feedData.stream) {
      videoEl.srcObject = feedData.stream;
    }
    videoEl.muted = true; // Required by browsers for immediate autoplay
    videoEl.play().catch(e => console.log('Autoplay handled:', e));
    dom.videoConnectingOverlay.classList.add('hidden');
    dom.webrtcHealthBadge.textContent = 'Connected (Low Latency)';
    dom.webrtcHealthBadge.className = 'badge badge-connected';
  } else {
    // Stream not ready yet, keep waiting splash
    dom.videoConnectingOverlay.classList.remove('hidden');
    dom.connectingOverlayText.textContent = `Connecting to ${feedData.label}... Negotiating WebRTC peer connection...`;
    dom.webrtcHealthBadge.textContent = 'Negotiating WebRTC...';
    dom.webrtcHealthBadge.className = 'badge badge-info';
    // Re-request if connection stalled
    if (!feedData.pc) {
      requestRemoteFeedStream(feedData);
    }
  }
}

function renderEmptyTheater() {
  dom.mainMonitorVideo.srcObject = null;
  dom.videoConnectingOverlay.classList.remove('hidden');
  dom.connectingOverlayText.textContent = 'No camera currently selected. Start a broadcast from the Broadcast tab to view footage.';
  dom.currentActiveCamTitle.textContent = 'No Active Camera';
  dom.currentActiveCamMeta.textContent = 'Awaiting video source broadcast';
  dom.mainCameraNameBadge.textContent = 'Offline';
  dom.webrtcHealthBadge.textContent = 'Awaiting Feed';
  dom.webrtcHealthBadge.className = 'badge badge-disconnected';
}

// Viewer receives Offer from Broadcaster
async function handleViewerReceiveOffer(broadcasterId, feedId, sdp) {
  const feedData = state.viewer.remoteFeeds.get(feedId);
  if (!feedData) return;

  const pc = new RTCPeerConnection(RTC_CONFIG);
  feedData.pc = pc;

  pc.ontrack = (event) => {
    console.log(`[Viewer] Stream track received for feed ${feedId}:`, event.track.kind);
    const stream = event.streams[0] || new MediaStream([event.track]);
    feedData.stream = stream;

    // If this feed is the currently selected camera, display it immediately!
    if (state.viewer.selectedFeedId === feedId) {
      updateMainTheaterDisplay();
    }
  };

  pc.onicecandidate = (event) => {
    if (event.candidate) {
      state.socket.emit('ice-candidate', {
        targetId: broadcasterId,
        feedId,
        candidate: event.candidate
      });
    }
  };

  pc.onconnectionstatechange = () => {
    console.log(`[Viewer] PC connectionState for ${feedId}:`, pc.connectionState);
    if (state.viewer.selectedFeedId === feedId) {
      if (pc.connectionState === 'connected') {
        dom.webrtcHealthBadge.textContent = 'Live (P2P Direct)';
        dom.webrtcHealthBadge.className = 'badge badge-connected';
      } else if (pc.connectionState === 'connecting') {
        dom.webrtcHealthBadge.textContent = 'Connecting...';
        dom.webrtcHealthBadge.className = 'badge badge-info';
      } else if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
        dom.webrtcHealthBadge.textContent = 'Stream Interrupted';
        dom.webrtcHealthBadge.className = 'badge badge-disconnected';
      }
    }
  };

  await pc.setRemoteDescription(new RTCSessionDescription(sdp));
  console.log(`[Viewer] Remote description set for ${feedId}`);

  // Flush queued candidates that arrived early
  for (const cand of feedData.candidateQueue) {
    try {
      await pc.addIceCandidate(new RTCIceCandidate(cand));
    } catch (e) {
      console.warn('Queued candidate add error:', e);
    }
  }
  feedData.candidateQueue = [];

  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);

  state.socket.emit('webrtc-answer', {
    targetId: broadcasterId,
    feedId,
    sdp: pc.localDescription
  });
}

async function handleIncomingIceCandidate(senderId, feedId, candidate) {
  let target = null;

  if (state.role === 'broadcaster' && state.broadcaster.feeds.has(feedId)) {
    const feed = state.broadcaster.feeds.get(feedId);
    target = feed.pcMap.get(senderId);
  } else if (state.role === 'viewer' && state.viewer.remoteFeeds.has(feedId)) {
    target = state.viewer.remoteFeeds.get(feedId);
  }

  if (!target) return;

  if (!target.pc || !target.pc.remoteDescription) {
    // Queue candidate until setRemoteDescription completes
    target.candidateQueue.push(candidate);
  } else {
    try {
      await target.pc.addIceCandidate(new RTCIceCandidate(candidate));
    } catch (e) {
      console.warn('Error adding incoming ICE candidate:', e);
    }
  }
}

// ==========================================
// 5. Surveillance Archival: Snapshots & Recordings
// ==========================================

function captureActiveCameraSnapshot() {
  const videoEl = dom.mainMonitorVideo;
  if (!videoEl || !videoEl.videoWidth || !state.viewer.selectedFeedId) {
    alert('Active camera stream is not ready for snapshot.');
    return;
  }

  const canvas = document.createElement('canvas');
  canvas.width = videoEl.videoWidth;
  canvas.height = videoEl.videoHeight;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);

  const now = new Date();
  const dateStr = now.toISOString().replace('T', ' ').substring(0, 19);
  ctx.font = '24px "JetBrains Mono", monospace';
  ctx.fillStyle = '#f59e0b';
  ctx.fillText(`CAM: ${state.viewer.selectedFeedId.toUpperCase()} | ${dateStr}`, 30, canvas.height - 30);

  const dataUrl = canvas.toDataURL('image/jpeg', 0.95);
  const filename = `snapshot_${state.viewer.selectedFeedId}_${Date.now()}.jpg`;

  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  a.click();

  addMediaToSessionGallery({
    type: 'image',
    url: dataUrl,
    filename,
    timestamp: dateStr
  });
}

function toggleActiveCameraRecording() {
  const feedId = state.viewer.selectedFeedId;
  if (!feedId) {
    alert('No active camera selected.');
    return;
  }

  const feedData = state.viewer.remoteFeeds.get(feedId);
  if (!feedData || !feedData.stream) {
    alert('Active camera stream not ready.');
    return;
  }

  const recBtn = dom.btnMainRecord;
  const recIndicator = dom.mainRecIndicator;
  const recTimer = dom.mainRecTimer;

  if (state.viewer.recordings.has(feedId)) {
    // STOP RECORDING
    const recObj = state.viewer.recordings.get(feedId);
    recObj.recorder.stop();
    clearInterval(recObj.timerInterval);
    state.viewer.recordings.delete(feedId);

    recBtn.innerHTML = '🔴 Record';
    recBtn.className = 'btn btn-danger';
    recIndicator.classList.remove('active');
  } else {
    // START RECORDING
    try {
      const chunks = [];
      const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
        ? 'video/webm;codecs=vp9'
        : 'video/webm';

      const recorder = new MediaRecorder(feedData.stream, { mimeType });

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunks.push(e.data);
      };

      recorder.onstop = () => {
        const blob = new Blob(chunks, { type: 'video/webm' });
        const url = URL.createObjectURL(blob);
        const filename = `footage_${feedId}_${Date.now()}.webm`;

        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.click();

        addMediaToSessionGallery({
          type: 'video',
          url,
          filename,
          timestamp: new Date().toLocaleTimeString()
        });
      };

      recorder.start(1000);

      let seconds = 0;
      recTimer.textContent = '00:00';
      const timerInterval = setInterval(() => {
        seconds++;
        recTimer.textContent = formatTime(seconds);
      }, 1000);

      state.viewer.recordings.set(feedId, {
        recorder,
        chunks,
        timerInterval
      });

      recBtn.innerHTML = '⏹️ Stop';
      recBtn.className = 'btn btn-accent';
      recIndicator.classList.add('active');
    } catch (err) {
      console.error('Failed to start recording:', err);
      alert('MediaRecorder failed: ' + err.message);
    }
  }
}

function addMediaToSessionGallery({ type, url, filename, timestamp }) {
  state.savedMediaCount++;
  dom.recordingsCount.textContent = `${state.savedMediaCount} items`;

  const emptyMsg = dom.recordingsList.querySelector('.no-recordings-msg');
  if (emptyMsg) emptyMsg.remove();

  const card = document.createElement('div');
  card.className = 'recording-thumb-card';

  if (type === 'image') {
    card.innerHTML = `
      <img src="${url}" alt="Snapshot">
      <span class="thumb-meta">${timestamp}</span>
      <a href="${url}" download="${filename}" class="btn btn-secondary" style="font-size:0.75rem; padding:0.2rem 0.5rem;">Download</a>
    `;
  } else {
    card.innerHTML = `
      <video src="${url}" controls></video>
      <span class="thumb-meta">Clip (${timestamp})</span>
      <a href="${url}" download="${filename}" class="btn btn-secondary" style="font-size:0.75rem; padding:0.2rem 0.5rem;">Download</a>
    `;
  }

  dom.recordingsList.prepend(card);
}

// ==========================================
// 6. Navigation & Event Handlers
// ==========================================

function switchRole(newRole) {
  state.role = newRole;

  if (newRole === 'viewer') {
    dom.tabViewer.classList.add('active');
    dom.tabBroadcaster.classList.remove('active');
    dom.sectionViewer.classList.add('active-panel');
    dom.sectionBroadcaster.classList.remove('active-panel');
  } else {
    dom.tabBroadcaster.classList.add('active');
    dom.tabViewer.classList.remove('active');
    dom.sectionBroadcaster.classList.add('active-panel');
    dom.sectionViewer.classList.remove('active-panel');
    scanCameraDevices();
  }

  if (state.socket && state.socket.connected) {
    joinRoom();
  }
}

function setupEventListeners() {
  dom.tabViewer.addEventListener('click', () => switchRole('viewer'));
  dom.tabBroadcaster.addEventListener('click', () => switchRole('broadcaster'));

  dom.btnRefreshFeeds.addEventListener('click', () => {
    if (state.socket && state.socket.connected) {
      joinRoom();
    }
  });

  // Main Theater Controls
  dom.btnAudioToggle.addEventListener('click', () => {
    const video = dom.mainMonitorVideo;
    if (video.muted) {
      video.muted = false;
      dom.btnAudioToggle.innerHTML = '🔊 Mute';
      dom.btnAudioToggle.classList.add('btn-accent');
      dom.btnAudioToggle.classList.remove('btn-secondary');
    } else {
      video.muted = true;
      dom.btnAudioToggle.innerHTML = '🔇 Unmute';
      dom.btnAudioToggle.classList.remove('btn-accent');
      dom.btnAudioToggle.classList.add('btn-secondary');
    }
  });

  dom.btnMainSnapshot.addEventListener('click', captureActiveCameraSnapshot);
  dom.btnMainRecord.addEventListener('click', toggleActiveCameraRecording);
  dom.btnMainFullscreen.addEventListener('click', () => {
    if (dom.mainMonitorVideo.requestFullscreen) {
      dom.mainMonitorVideo.requestFullscreen();
    }
  });

  // Broadcaster Actions
  dom.btnStartSelectedCam.addEventListener('click', () => {
    const selectedDeviceId = dom.cameraDeviceSelect.value;
    startCamera(selectedDeviceId);
  });

  dom.btnStartAllCams.addEventListener('click', () => {
    startAllCameras();
  });

  dom.btnStopAllCams.addEventListener('click', () => {
    stopAllCameras();
  });

  // Settings Modal
  dom.btnOpenSettings.addEventListener('click', () => {
    dom.settingRoomId.value = state.roomId;
    dom.settingRoomPassword.value = state.password;
    dom.settingHostLabel.value = state.hostLabel;
    dom.settingsModal.classList.remove('hidden');
  });

  dom.btnCloseSettings.addEventListener('click', () => {
    dom.settingsModal.classList.add('hidden');
  });

  dom.btnSaveSettings.addEventListener('click', () => {
    state.roomId = dom.settingRoomId.value.trim() || 'main-hub';
    state.password = dom.settingRoomPassword.value.trim();
    state.hostLabel = dom.settingHostLabel.value.trim() || 'Device Node 1';

    localStorage.setItem('omnicam_roomId', state.roomId);
    localStorage.setItem('omnicam_password', state.password);
    localStorage.setItem('omnicam_hostLabel', state.hostLabel);

    dom.settingsModal.classList.add('hidden');
    dom.roomLabel.textContent = state.roomId;

    if (state.socket && state.socket.connected) {
      joinRoom();
    }
  });
}

// Start application
window.addEventListener('DOMContentLoaded', () => {
  setupEventListeners();
  initSocket();
});
