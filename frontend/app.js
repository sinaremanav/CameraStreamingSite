// OmniCam Surveillance & Camera Streaming System
// Multi-Camera Hybrid WebRTC (UDP) + WebSocket Relay Streaming Client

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
  protocolMode: 'hybrid', // 'hybrid' | 'ws' | 'webrtc'
  serverUrl: localStorage.getItem('omnicam_serverUrl') || '',
  roomId: localStorage.getItem('omnicam_roomId') || 'main-hub',
  password: localStorage.getItem('omnicam_password') || 'cctv123',
  hostLabel: localStorage.getItem('omnicam_hostLabel') || 'Device Node 1',
  socket: null,

  // Broadcaster State
  broadcaster: {
    // feedId -> { feedId, deviceId, label, stream, frameInterval, pcMap: Map(viewerId -> { pc, candidateQueue: [] }) }
    feeds: new Map(),
    availableDevices: []
  },

  // Viewer State
  viewer: {
    // feedId -> { broadcasterId, feedId, label, pc, stream, requested, candidateQueue: [], lastFrameTime }
    remoteFeeds: new Map(),
    selectedFeedId: null,
    activeRenderer: 'none', // 'video' | 'canvas' | 'none'
    recordings: new Map()
  },

  savedMediaCount: 0,

  // Real-Time YOLO Helmet Recognition State
  ai: {
    enabled: true,
    session: null,
    loading: false,
    confThreshold: parseFloat(localStorage.getItem('omnicam_confThreshold') || '0.45'),
    autoCaptureViolations: true,
    lastViolationLogTime: 0,
    violationCooldownSec: 5,
    isInferring: false,
    timer: null,
    labels: ['Helmet', 'NoHelmet']
  }
};

// DOM References
const dom = {
  // Navigation & Badges
  badgeStatus: document.getElementById('connection-status-badge'),
  protocolStatusBadge: document.getElementById('protocol-status-badge'),
  aiModelStatusBadge: document.getElementById('ai-model-status-badge'),
  roomLabel: document.getElementById('current-room-label'),
  liveClock: document.getElementById('live-clock'),
  btnOpenSettings: document.getElementById('btn-open-settings'),

  // Role Switcher
  tabViewer: document.getElementById('tab-viewer'),
  tabBroadcaster: document.getElementById('tab-broadcaster'),
  sectionViewer: document.getElementById('section-viewer'),
  sectionBroadcaster: document.getElementById('section-broadcaster'),

  // AI Inspection Elements
  toggleAiDetection: document.getElementById('toggle-ai-detection'),
  toggleAutoViolationSnapshot: document.getElementById('toggle-auto-violation-snapshot'),
  statHelmetsCount: document.getElementById('stat-helmets-count'),
  statViolationsCount: document.getElementById('stat-violations-count'),
  statComplianceRate: document.getElementById('stat-compliance-rate'),
  statSafetyBadge: document.getElementById('stat-safety-badge'),
  mainVideoWrapper: document.getElementById('main-video-wrapper'),
  aiDetectionOverlay: document.getElementById('ai-detection-overlay'),
  aiActiveIndicator: document.getElementById('ai-active-indicator'),

  // Viewer Stage & Channels
  onlineCamerasCount: document.getElementById('online-cameras-count'),
  protocolSelect: document.getElementById('protocol-select'),
  cameraChannelsStrip: document.getElementById('camera-channels-strip'),
  btnRefreshFeeds: document.getElementById('btn-refresh-feeds'),
  mainMonitorVideo: document.getElementById('main-monitor-video'),
  mainMonitorCanvas: document.getElementById('main-monitor-canvas'),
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
  settingServerUrl: document.getElementById('setting-server-url'),
  settingRoomId: document.getElementById('setting-room-id'),
  settingRoomPassword: document.getElementById('setting-room-password'),
  settingHostLabel: document.getElementById('setting-host-label'),
  settingConfThreshold: document.getElementById('setting-conf-threshold')
};

// Canvas 2D context for WebSocket rendering
const canvasCtx = dom.mainMonitorCanvas.getContext('2d');
const frameImageLoader = new Image();

// ==========================================
// 1. Clock & UI Utilities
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

  // Determine server endpoint dynamically (zero private domains)
  const targetServerUrl = state.serverUrl || window.location.origin;
  console.log('[Socket] Connecting to server at:', targetServerUrl);

  const socket = (state.serverUrl && state.serverUrl !== window.location.origin)
    ? io(targetServerUrl, { transports: ['websocket', 'polling'] })
    : io({ transports: ['websocket', 'polling'] });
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

  // HIGH-RELIABILITY WEBSOCKET FRAME RECEIVER
  socket.on('video-frame', ({ feedId, frame }) => {
    if (state.role !== 'viewer') return;
    handleIncomingWebSocketFrame(feedId, frame);
  });

  // Broadcaster lifecycle
  socket.on('broadcaster-joined', ({ broadcasterId, label, feeds }) => {
    console.log('[Viewer] Broadcaster registered:', label, feeds);
    if (state.role === 'viewer') {
      feeds.forEach(f => registerRemoteFeed(broadcasterId, f));
      renderCameraSelectorStrip();
    }
  });

  socket.on('broadcaster-updated', ({ broadcasterId, label, feeds }) => {
    console.log('[Viewer] Broadcaster feeds updated:', feeds);
    if (state.role === 'viewer') {
      const updatedFeedIds = new Set(feeds.map(f => f.feedId));
      for (const [fId, fData] of state.viewer.remoteFeeds.entries()) {
        if (fData.broadcasterId === broadcasterId && !updatedFeedIds.has(fId)) {
          removeRemoteFeed(fId);
        }
      }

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

  // WebRTC Signaling
  socket.on('viewer-request-feed', async ({ viewerId, feedId }) => {
    console.log(`[Broadcaster] Viewer ${viewerId} requested feed ${feedId}`);
    if (state.role === 'broadcaster' && state.broadcaster.feeds.has(feedId)) {
      await handleBroadcasterSendOffer(viewerId, feedId);
    }
  });

  socket.on('webrtc-offer', async ({ senderId, feedId, sdp }) => {
    console.log(`[Viewer] WebRTC offer for feed ${feedId}`);
    if (state.role === 'viewer') {
      await handleViewerReceiveOffer(senderId, feedId, sdp);
    }
  });

  socket.on('webrtc-answer', async ({ senderId, feedId, sdp }) => {
    console.log(`[Broadcaster] WebRTC answer for feed ${feedId}`);
    if (state.role === 'broadcaster') {
      await handleBroadcasterReceiveAnswer(senderId, feedId, sdp);
    }
  });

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
// 3. Broadcaster Operations (Camera Source)
// ==========================================

async function scanCameraDevices() {
  try {
    try {
      const probe = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      probe.getTracks().forEach(t => t.stop());
    } catch (e) {
      console.warn('Initial camera probe:', e.message);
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
      frameInterval: null,
      pcMap: new Map() // viewerId -> { pc, candidateQueue: [] }
    };

    state.broadcaster.feeds.set(feedId, feedObj);
    renderLocalPreview(feedObj);

    // Start WebSocket frame broadcasting pipeline (25 FPS JPEG stream)
    startWebSocketFrameEmitter(feedObj);

    notifyServerBroadcasterUpdated();

    dom.btnStopAllCams.disabled = false;
    dom.activeCamerasCount.textContent = `${state.broadcaster.feeds.size} Cameras Streaming`;

    return feedObj;
  } catch (err) {
    console.error('Failed to start camera:', err);
    alert(`Could not start camera: ${err.message}`);
  }
}

// WebSocket Frame Streamer: Captures frames and streams to server with volatile delivery
function startWebSocketFrameEmitter(feedObj) {
  const videoEl = document.createElement('video');
  videoEl.srcObject = feedObj.stream;
  videoEl.muted = true;
  videoEl.playsInline = true;
  videoEl.play().catch(e => console.log('Broadcaster video play:', e));

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let isEncoding = false;

  // Broadcast frames at 25 fps (~40ms interval) with volatile delivery
  feedObj.frameInterval = setInterval(() => {
    if (!state.socket || !state.socket.connected) return;
    if (isEncoding || videoEl.videoWidth === 0 || videoEl.videoHeight === 0) return;

    isEncoding = true;

    // Scale canvas to balanced transmission size (max 640x360) for high FPS smoothness & low memory
    canvas.width = Math.min(640, videoEl.videoWidth);
    canvas.height = Math.round(canvas.width * (videoEl.videoHeight / videoEl.videoWidth));

    ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.65);

    // Emit frame to server using volatile if supported to prevent backlog queuing
    if (state.socket.volatile) {
      state.socket.volatile.emit('video-frame', {
        feedId: feedObj.feedId,
        frame: dataUrl
      });
    } else {
      state.socket.emit('video-frame', {
        feedId: feedObj.feedId,
        frame: dataUrl
      });
    }

    isEncoding = false;
  }, 40);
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
    if (feed.frameInterval) clearInterval(feed.frameInterval);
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
    if (feed.frameInterval) clearInterval(feed.frameInterval);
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

// Broadcaster sends WebRTC Offer to Viewer
async function handleBroadcasterSendOffer(viewerId, feedId) {
  const feed = state.broadcaster.feeds.get(feedId);
  if (!feed) return;

  const pc = new RTCPeerConnection(RTC_CONFIG);
  const clientData = {
    pc,
    candidateQueue: []
  };
  feed.pcMap.set(viewerId, clientData);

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
    requested: false,
    candidateQueue: [],
    lastFrameTime: 0
  };

  state.viewer.remoteFeeds.set(feed.feedId, feedData);

  if (!state.viewer.selectedFeedId) {
    state.viewer.selectedFeedId = feed.feedId;
  }

  // Request WebRTC stream once
  if (state.protocolMode !== 'ws') {
    requestRemoteFeedStream(feedData);
  }
}

function requestRemoteFeedStream(feedData) {
  if (!state.socket || !state.socket.connected || feedData.requested) return;

  feedData.requested = true;
  console.log(`[Viewer] Requesting WebRTC stream for ${feedData.feedId}`);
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

function renderCameraSelectorStrip() {
  const container = dom.cameraChannelsStrip;
  container.innerHTML = '';

  const feeds = Array.from(state.viewer.remoteFeeds.values());
  dom.onlineCamerasCount.textContent = `${feeds.length} Camera${feeds.length === 1 ? '' : 's'} Online`;

  if (feeds.length === 0) {
    container.innerHTML = `
      <div class="channel-placeholder">
        No camera broadcasts found. Open the Broadcast tab on your camera device & click "Stream".
      </div>
    `;
    renderEmptyTheater();
    return;
  }

  if (!state.viewer.selectedFeedId || !state.viewer.remoteFeeds.has(state.viewer.selectedFeedId)) {
    state.viewer.selectedFeedId = feeds[0].feedId;
  }

  feeds.forEach((feed) => {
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

  updateMainTheaterDisplay();
}

function selectActiveCamera(feedId) {
  if (!state.viewer.remoteFeeds.has(feedId)) return;
  state.viewer.selectedFeedId = feedId;
  state.viewer.activeRenderer = 'none';

  // Make sure WebRTC is requested if not done yet
  const feedData = state.viewer.remoteFeeds.get(feedId);
  if (feedData && !feedData.requested && state.protocolMode !== 'ws') {
    requestRemoteFeedStream(feedData);
  }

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
  dom.currentActiveCamMeta.textContent = `Feed ID: ${feedData.feedId} | Node: ${feedData.broadcasterId}`;
  dom.mainCameraNameBadge.textContent = feedData.label;

  const videoEl = dom.mainMonitorVideo;

  // If in pure WebSocket mode, hide video and show canvas
  if (state.protocolMode === 'ws') {
    videoEl.classList.add('hidden');
    dom.mainMonitorCanvas.classList.remove('hidden');
    dom.webrtcHealthBadge.textContent = 'Live (WebSocket TCP)';
    dom.webrtcHealthBadge.className = 'badge badge-connected';
    return;
  }

  // Check if WebRTC video has arrived and is rendering
  if (feedData.stream && videoEl.videoWidth > 0) {
    if (videoEl.srcObject !== feedData.stream) {
      videoEl.srcObject = feedData.stream;
    }
    videoEl.classList.remove('hidden');
    dom.mainMonitorCanvas.classList.add('hidden');
    dom.videoConnectingOverlay.classList.add('hidden');
    dom.webrtcHealthBadge.textContent = 'Live (Direct UDP P2P)';
    dom.webrtcHealthBadge.className = 'badge badge-connected';
    state.viewer.activeRenderer = 'video';
  } else {
    // If WebRTC is still waiting, show connecting splash unless WebSocket frames are active
    if (state.viewer.activeRenderer !== 'canvas') {
      dom.videoConnectingOverlay.classList.remove('hidden');
      dom.connectingOverlayText.textContent = `Connecting to ${feedData.label}... Receiving live stream...`;
      dom.webrtcHealthBadge.textContent = 'Connecting...';
      dom.webrtcHealthBadge.className = 'badge badge-info';
    }
  }
}

// WebSocket Frame Handler: Paints live camera image onto canvas with zero-lag dropping
let isDecodingFrame = false;

function handleIncomingWebSocketFrame(feedId, frameData) {
  if (state.viewer.selectedFeedId !== feedId) return;
  if (isDecodingFrame) return; // Drop frame if previous is still decoding to keep playback strictly real-time

  const feedData = state.viewer.remoteFeeds.get(feedId);
  if (!feedData) return;

  feedData.lastFrameTime = Date.now();

  // If pure WebRTC is selected and working, ignore WS frame
  if (state.protocolMode === 'webrtc' && state.viewer.activeRenderer === 'video') {
    return;
  }

  isDecodingFrame = true;

  frameImageLoader.onload = () => {
    isDecodingFrame = false;
    const canvas = dom.mainMonitorCanvas;
    if (canvas.width !== frameImageLoader.naturalWidth) {
      canvas.width = frameImageLoader.naturalWidth;
      canvas.height = frameImageLoader.naturalHeight;
    }

    canvasCtx.drawImage(frameImageLoader, 0, 0);

    // If WebRTC is not playing, switch display to canvas
    if (state.viewer.activeRenderer !== 'video' || state.protocolMode === 'ws') {
      state.viewer.activeRenderer = 'canvas';
      dom.mainMonitorVideo.classList.add('hidden');
      dom.mainMonitorCanvas.classList.remove('hidden');
      dom.videoConnectingOverlay.classList.add('hidden');
      dom.webrtcHealthBadge.textContent = 'Live (WebSocket Relay)';
      dom.webrtcHealthBadge.className = 'badge badge-connected';
    }
  };

  frameImageLoader.onerror = () => {
    isDecodingFrame = false;
  };

  frameImageLoader.src = frameData;
}

function renderEmptyTheater() {
  dom.mainMonitorVideo.srcObject = null;
  dom.mainMonitorVideo.classList.remove('hidden');
  dom.mainMonitorCanvas.classList.add('hidden');
  dom.videoConnectingOverlay.classList.remove('hidden');
  dom.connectingOverlayText.textContent = 'No camera currently selected. Start a broadcast from the Broadcast tab to view footage.';
  dom.currentActiveCamTitle.textContent = 'No Active Camera';
  dom.currentActiveCamMeta.textContent = 'Awaiting video source broadcast';
  dom.mainCameraNameBadge.textContent = 'Offline';
  dom.webrtcHealthBadge.textContent = 'Awaiting Feed';
  dom.webrtcHealthBadge.className = 'badge badge-disconnected';
  state.viewer.activeRenderer = 'none';
}

// Viewer receives Offer from Broadcaster
async function handleViewerReceiveOffer(broadcasterId, feedId, sdp) {
  const feedData = state.viewer.remoteFeeds.get(feedId);
  if (!feedData) return;

  const pc = new RTCPeerConnection(RTC_CONFIG);
  feedData.pc = pc;

  pc.ontrack = (event) => {
    console.log(`[Viewer] WebRTC Stream track received for feed ${feedId}:`, event.track.kind);
    const stream = event.streams[0] || new MediaStream([event.track]);
    feedData.stream = stream;

    if (state.viewer.selectedFeedId === feedId) {
      dom.mainMonitorVideo.srcObject = stream;
      dom.mainMonitorVideo.muted = true;
      dom.mainMonitorVideo.play().catch(e => console.log('Video play catch:', e));

      dom.mainMonitorVideo.onloadedmetadata = () => {
        updateMainTheaterDisplay();
      };
      dom.mainMonitorVideo.onplay = () => {
        updateMainTheaterDisplay();
      };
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
    console.log(`[Viewer] WebRTC PC state for ${feedId}:`, pc.connectionState);
    if (state.viewer.selectedFeedId === feedId && pc.connectionState === 'connected') {
      updateMainTheaterDisplay();
    }
  };

  await pc.setRemoteDescription(new RTCSessionDescription(sdp));
  for (const cand of feedData.candidateQueue) {
    try {
      await pc.addIceCandidate(new RTCIceCandidate(cand));
    } catch (e) {
      console.warn('Queued candidate error:', e);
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
    target.candidateQueue.push(candidate);
  } else {
    try {
      await target.pc.addIceCandidate(new RTCIceCandidate(candidate));
    } catch (e) {
      console.warn('ICE Candidate error:', e);
    }
  }
}

// ==========================================
// 5. Surveillance Archival: Snapshots & Recordings
// ==========================================

function captureActiveCameraSnapshot() {
  const feedId = state.viewer.selectedFeedId;
  if (!feedId) {
    alert('No active camera selected.');
    return;
  }

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');

  if (state.viewer.activeRenderer === 'video' && dom.mainMonitorVideo.videoWidth > 0) {
    canvas.width = dom.mainMonitorVideo.videoWidth;
    canvas.height = dom.mainMonitorVideo.videoHeight;
    ctx.drawImage(dom.mainMonitorVideo, 0, 0, canvas.width, canvas.height);
  } else if (dom.mainMonitorCanvas.width > 0) {
    canvas.width = dom.mainMonitorCanvas.width;
    canvas.height = dom.mainMonitorCanvas.height;
    ctx.drawImage(dom.mainMonitorCanvas, 0, 0, canvas.width, canvas.height);
  } else {
    alert('Active camera stream not ready yet.');
    return;
  }

  const now = new Date();
  const dateStr = now.toISOString().replace('T', ' ').substring(0, 19);
  ctx.font = '24px "JetBrains Mono", monospace';
  ctx.fillStyle = '#f59e0b';
  ctx.fillText(`CAM: ${feedId.toUpperCase()} | ${dateStr}`, 30, canvas.height - 30);

  const dataUrl = canvas.toDataURL('image/jpeg', 0.95);
  const filename = `snapshot_${feedId}_${Date.now()}.jpg`;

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
      let captureStream = null;

      // Extract stream from video or canvas
      if (state.viewer.activeRenderer === 'video' && dom.mainMonitorVideo.srcObject) {
        captureStream = dom.mainMonitorVideo.srcObject;
      } else if (dom.mainMonitorCanvas.captureStream) {
        captureStream = dom.mainMonitorCanvas.captureStream(30);
      }

      if (!captureStream) {
        alert('Active camera stream not ready for recording.');
        return;
      }

      const chunks = [];
      const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
        ? 'video/webm;codecs=vp9'
        : 'video/webm';

      const recorder = new MediaRecorder(captureStream, { mimeType });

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
      console.error('Recording error:', err);
      alert('MediaRecorder error: ' + err.message);
    }
  }
}

const MAX_GALLERY_ITEMS = 6;

function addMediaToSessionGallery({ type, url, filename, timestamp }) {
  state.savedMediaCount++;
  dom.recordingsCount.textContent = `${state.savedMediaCount} items`;

  const emptyMsg = dom.recordingsList.querySelector('.no-recordings-msg');
  if (emptyMsg) emptyMsg.remove();

  // Space management: strictly bound DOM items to prevent browser memory leaks
  while (dom.recordingsList.children.length >= MAX_GALLERY_ITEMS) {
    const oldest = dom.recordingsList.lastElementChild;
    if (oldest) {
      const oldUrl = oldest.dataset.mediaUrl;
      if (oldUrl && oldUrl.startsWith('blob:')) {
        URL.revokeObjectURL(oldUrl); // Immediately reclaim blob RAM
      }
      oldest.remove();
    }
  }

  const card = document.createElement('div');
  card.className = 'recording-thumb-card';
  card.dataset.mediaUrl = url;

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
// 6. Real-Time AI Helmet Recognition Engine (YOLOv8 ONNX)
// ==========================================

const aiOffscreenCanvas = document.createElement('canvas');
aiOffscreenCanvas.width = 640;
aiOffscreenCanvas.height = 640;
const aiOffscreenCtx = aiOffscreenCanvas.getContext('2d', { willReadFrequently: true });
const aiOverlayCtx = dom.aiDetectionOverlay ? dom.aiDetectionOverlay.getContext('2d') : null;

// Pre-allocated static tensor buffer (reused on every inference step to eliminate GC pauses & memory freeze)
const aiInputFloat32Buffer = new Float32Array(3 * 640 * 640);
const AI_CHANNEL_SIZE = 640 * 640;

async function initAIModel() {
  if (typeof ort === 'undefined') {
    console.warn('[AI] ONNX Runtime Web library not detected.');
    if (dom.aiModelStatusBadge) {
      dom.aiModelStatusBadge.textContent = 'AI UNAVAILABLE';
      dom.aiModelStatusBadge.className = 'badge badge-disconnected';
    }
    return;
  }

  try {
    state.ai.loading = true;
    if (dom.aiModelStatusBadge) {
      dom.aiModelStatusBadge.textContent = 'LOADING AI...';
      dom.aiModelStatusBadge.className = 'badge badge-info';
    }

    ort.env.wasm.numThreads = 1;
    ort.env.wasm.simd = true;

    // Load YOLOv8 Helmet model
    const session = await ort.InferenceSession.create('models/best.onnx', {
      executionProviders: ['wasm']
    });

    state.ai.session = session;
    state.ai.loading = false;
    console.log('[AI] YOLOv8 Helmet Detection Model loaded successfully');

    if (dom.aiModelStatusBadge) {
      dom.aiModelStatusBadge.textContent = 'AI ACTIVE (YOLOv8)';
      dom.aiModelStatusBadge.className = 'badge badge-connected';
    }
    if (dom.aiActiveIndicator) {
      dom.aiActiveIndicator.style.display = 'inline-flex';
    }

    startAILoop();
  } catch (err) {
    console.error('[AI] Error loading ONNX model:', err);
    state.ai.loading = false;
    if (dom.aiModelStatusBadge) {
      dom.aiModelStatusBadge.textContent = 'AI LOAD ERROR';
      dom.aiModelStatusBadge.className = 'badge badge-disconnected';
    }
  }
}

function startAILoop() {
  if (state.ai.timer) clearInterval(state.ai.timer);
  // Runs inference every 120ms (~8-9 FPS AI check, high responsiveness without lag)
  state.ai.timer = setInterval(runAIInferenceStep, 120);
}

async function runAIInferenceStep() {
  if (!state.ai.enabled || !state.ai.session || state.ai.isInferring) return;
  if (state.role !== 'viewer' || !state.viewer.selectedFeedId) {
    clearAIDetectionOverlay();
    return;
  }

  let sourceEl = null;
  let srcWidth = 0;
  let srcHeight = 0;

  if (state.viewer.activeRenderer === 'video' && dom.mainMonitorVideo.videoWidth > 0) {
    sourceEl = dom.mainMonitorVideo;
    srcWidth = dom.mainMonitorVideo.videoWidth;
    srcHeight = dom.mainMonitorVideo.videoHeight;
  } else if (dom.mainMonitorCanvas && dom.mainMonitorCanvas.width > 0 && !dom.mainMonitorCanvas.classList.contains('hidden')) {
    sourceEl = dom.mainMonitorCanvas;
    srcWidth = dom.mainMonitorCanvas.width;
    srcHeight = dom.mainMonitorCanvas.height;
  }

  if (!sourceEl || srcWidth === 0 || srcHeight === 0) {
    clearAIDetectionOverlay();
    return;
  }

  state.ai.isInferring = true;

  try {
    // 1. Draw frame into 640x640 offscreen canvas
    aiOffscreenCtx.drawImage(sourceEl, 0, 0, 640, 640);
    const imgData = aiOffscreenCtx.getImageData(0, 0, 640, 640);
    const pixels = imgData.data;

    // 2. Prepare float32 tensor in BCHW layout [1, 3, 640, 640] using static buffer (zero GC memory churn)
    for (let i = 0; i < AI_CHANNEL_SIZE; i++) {
      const pIdx = i * 4;
      aiInputFloat32Buffer[i] = pixels[pIdx] / 255.0;                          // R
      aiInputFloat32Buffer[i + AI_CHANNEL_SIZE] = pixels[pIdx + 1] / 255.0;    // G
      aiInputFloat32Buffer[i + AI_CHANNEL_SIZE * 2] = pixels[pIdx + 2] / 255.0;// B
    }

    const inputTensor = new ort.Tensor('float32', aiInputFloat32Buffer, [1, 3, 640, 640]);
    const inputName = state.ai.session.inputNames[0];

    // 3. Model inference
    const outputMap = await state.ai.session.run({ [inputName]: inputTensor });
    const outputTensor = outputMap[state.ai.session.outputNames[0]];
    const outData = outputTensor.data; // Float32Array of length 6 * 8400

    // 4. Parse YOLOv8 outputs: [1, 6, 8400]
    const boxes = [];
    const numAnchors = 8400;
    const confThresh = state.ai.confThreshold;

    for (let col = 0; col < numAnchors; col++) {
      const s0 = outData[4 * numAnchors + col]; // Helmet
      const s1 = outData[5 * numAnchors + col]; // NoHelmet

      let clsId = -1;
      let score = 0;

      if (s0 > s1) {
        clsId = 0;
        score = s0;
      } else {
        clsId = 1;
        score = s1;
      }

      if (score >= confThresh) {
        const xc = outData[0 * numAnchors + col];
        const yc = outData[1 * numAnchors + col];
        const w  = outData[2 * numAnchors + col];
        const h  = outData[3 * numAnchors + col];

        const x1 = xc - w / 2;
        const y1 = yc - h / 2;

        boxes.push({
          clsId,
          score,
          x: x1,
          y: y1,
          w: w,
          h: h
        });
      }
    }

    // 5. Non-Maximum Suppression (NMS)
    const nmsBoxes = applyNMS(boxes, 0.45);

    // 6. Render overlay bounding boxes & update live statistics
    renderAIDetections(nmsBoxes, srcWidth, srcHeight, sourceEl);
  } catch (err) {
    console.warn('[AI] Inference step notice:', err);
  } finally {
    state.ai.isInferring = false;
  }
}

// Non-Maximum Suppression
function applyNMS(boxes, iouThreshold) {
  boxes.sort((a, b) => b.score - a.score);
  const result = [];
  const active = new Array(boxes.length).fill(true);

  for (let i = 0; i < boxes.length; i++) {
    if (!active[i]) continue;
    const a = boxes[i];
    result.push(a);

    for (let j = i + 1; j < boxes.length; j++) {
      if (!active[j]) continue;
      const b = boxes[j];

      const x1 = Math.max(a.x, b.x);
      const y1 = Math.max(a.y, b.y);
      const x2 = Math.min(a.x + a.w, b.x + b.w);
      const y2 = Math.min(a.y + a.h, b.y + b.h);

      const intersection = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
      const union = (a.w * a.h) + (b.w * b.h) - intersection;
      const iou = union > 0 ? intersection / union : 0;

      if (iou > iouThreshold) {
        active[j] = false;
      }
    }
  }

  return result;
}

// Draw bounding boxes, update inspection metrics & auto-capture violations
function renderAIDetections(boxes, srcWidth, srcHeight, sourceEl) {
  const overlayCanvas = dom.aiDetectionOverlay;
  if (!overlayCanvas || !aiOverlayCtx) return;

  const rect = dom.mainVideoWrapper.getBoundingClientRect();

  if (overlayCanvas.width !== rect.width || overlayCanvas.height !== rect.height) {
    overlayCanvas.width = rect.width;
    overlayCanvas.height = rect.height;
  }

  aiOverlayCtx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);

  let helmetCount = 0;
  let violationCount = 0;

  const scaleX = overlayCanvas.width / 640;
  const scaleY = overlayCanvas.height / 640;

  boxes.forEach(box => {
    const bx = box.x * scaleX;
    const by = box.y * scaleY;
    const bw = box.w * scaleX;
    const bh = box.h * scaleY;
    const isHelmet = box.clsId === 0;

    if (isHelmet) {
      helmetCount++;
    } else {
      violationCount++;
    }

    const boxColor = isHelmet ? '#10b981' : '#ef4444';
    const fillBg = isHelmet ? 'rgba(16, 185, 129, 0.15)' : 'rgba(239, 68, 68, 0.25)';
    const labelText = isHelmet
      ? `🪖 HELMET ${(box.score * 100).toFixed(0)}%`
      : `⚠️ NO HELMET ${(box.score * 100).toFixed(0)}%`;

    // Box fill
    aiOverlayCtx.fillStyle = fillBg;
    aiOverlayCtx.fillRect(bx, by, bw, bh);

    // Box border
    aiOverlayCtx.lineWidth = 3;
    aiOverlayCtx.strokeStyle = boxColor;
    aiOverlayCtx.strokeRect(bx, by, bw, bh);

    // Label tag
    aiOverlayCtx.font = 'bold 13px "JetBrains Mono", monospace';
    const textMetrics = aiOverlayCtx.measureText(labelText);
    const tagWidth = textMetrics.width + 12;
    const tagHeight = 22;
    const tagY = Math.max(0, by - tagHeight);

    aiOverlayCtx.fillStyle = boxColor;
    aiOverlayCtx.fillRect(bx, tagY, tagWidth, tagHeight);

    aiOverlayCtx.fillStyle = '#ffffff';
    aiOverlayCtx.fillText(labelText, bx + 6, tagY + 16);
  });

  // Update Statistics Banner
  if (dom.statHelmetsCount) dom.statHelmetsCount.textContent = helmetCount;
  if (dom.statViolationsCount) dom.statViolationsCount.textContent = violationCount;

  const total = helmetCount + violationCount;
  const compliance = total > 0 ? Math.round((helmetCount / total) * 100) : 100;
  if (dom.statComplianceRate) dom.statComplianceRate.textContent = `${compliance}%`;

  // Safety Status Badge & Flashing Alert
  if (violationCount > 0) {
    if (dom.statSafetyBadge) {
      dom.statSafetyBadge.textContent = 'VIOLATION DETECTED';
      dom.statSafetyBadge.className = 'badge badge-disconnected';
    }
    if (dom.mainVideoWrapper) dom.mainVideoWrapper.classList.add('violation-alert');

    // Auto-Log Violation Snapshot
    const now = Date.now() / 1000;
    if (state.ai.autoCaptureViolations && (now - state.ai.lastViolationLogTime) > state.ai.violationCooldownSec) {
      state.ai.lastViolationLogTime = now;
      logSafetyViolationSnapshot(sourceEl, helmetCount, violationCount);
    }
  } else {
    if (dom.statSafetyBadge) {
      dom.statSafetyBadge.textContent = 'SAFE';
      dom.statSafetyBadge.className = 'badge badge-connected';
    }
    if (dom.mainVideoWrapper) dom.mainVideoWrapper.classList.remove('violation-alert');
  }
}

function clearAIDetectionOverlay() {
  if (aiOverlayCtx && dom.aiDetectionOverlay) {
    aiOverlayCtx.clearRect(0, 0, dom.aiDetectionOverlay.width, dom.aiDetectionOverlay.height);
  }
  if (dom.mainVideoWrapper) dom.mainVideoWrapper.classList.remove('violation-alert');
}

function logSafetyViolationSnapshot(sourceEl, helmets, violations) {
  const canvas = document.createElement('canvas');
  canvas.width = sourceEl.videoWidth || sourceEl.width || 640;
  canvas.height = sourceEl.videoHeight || sourceEl.height || 480;
  const ctx = canvas.getContext('2d');

  ctx.drawImage(sourceEl, 0, 0, canvas.width, canvas.height);

  const now = new Date();
  const dateStr = now.toISOString().replace('T', ' ').substring(0, 19);

  // Watermark warning banner
  ctx.fillStyle = 'rgba(239, 68, 68, 0.85)';
  ctx.fillRect(0, canvas.height - 40, canvas.width, 40);

  ctx.font = 'bold 16px "JetBrains Mono", monospace';
  ctx.fillStyle = '#ffffff';
  ctx.fillText(`⚠️ SAFETY VIOLATION: NO HELMET DETECTED | ${dateStr}`, 20, canvas.height - 15);

  const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
  const filename = `violation_nohelmet_${Date.now()}.jpg`;

  addMediaToSessionGallery({
    type: 'image',
    url: dataUrl,
    filename,
    timestamp: `⚠️ Violation (${dateStr.substring(11)})`
  });
}

// ==========================================
// 7. Navigation & Event Handlers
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

  dom.protocolSelect.addEventListener('change', (e) => {
    state.protocolMode = e.target.value;
    dom.protocolStatusBadge.textContent = state.protocolMode.toUpperCase();
    updateMainTheaterDisplay();
  });

  dom.btnRefreshFeeds.addEventListener('click', () => {
    if (state.socket && state.socket.connected) {
      joinRoom();
    }
  });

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
    const target = state.viewer.activeRenderer === 'canvas' ? dom.mainMonitorCanvas : dom.mainMonitorVideo;
    if (target.requestFullscreen) {
      target.requestFullscreen();
    }
  });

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

  // AI Helmet Recognition Listeners
  if (dom.toggleAiDetection) {
    dom.toggleAiDetection.addEventListener('change', (e) => {
      state.ai.enabled = e.target.checked;
      if (!state.ai.enabled) {
        clearAIDetectionOverlay();
        if (dom.aiActiveIndicator) dom.aiActiveIndicator.style.display = 'none';
      } else {
        if (dom.aiActiveIndicator) dom.aiActiveIndicator.style.display = 'inline-flex';
      }
    });
  }

  if (dom.toggleAutoViolationSnapshot) {
    dom.toggleAutoViolationSnapshot.addEventListener('change', (e) => {
      state.ai.autoCaptureViolations = e.target.checked;
    });
  }

  dom.btnOpenSettings.addEventListener('click', () => {
    dom.settingServerUrl.value = state.serverUrl || '';
    dom.settingRoomId.value = state.roomId;
    dom.settingRoomPassword.value = state.password;
    dom.settingHostLabel.value = state.hostLabel;
    if (dom.settingConfThreshold) dom.settingConfThreshold.value = state.ai.confThreshold;
    dom.settingsModal.classList.remove('hidden');
  });

  dom.btnCloseSettings.addEventListener('click', () => {
    dom.settingsModal.classList.add('hidden');
  });

  dom.btnSaveSettings.addEventListener('click', () => {
    const prevServerUrl = state.serverUrl;
    state.serverUrl = dom.settingServerUrl.value.trim();
    state.roomId = dom.settingRoomId.value.trim() || 'main-hub';
    state.password = dom.settingRoomPassword.value.trim();
    state.hostLabel = dom.settingHostLabel.value.trim() || 'Device Node 1';
    if (dom.settingConfThreshold) {
      state.ai.confThreshold = parseFloat(dom.settingConfThreshold.value) || 0.45;
      localStorage.setItem('omnicam_confThreshold', state.ai.confThreshold.toString());
    }

    localStorage.setItem('omnicam_serverUrl', state.serverUrl);
    localStorage.setItem('omnicam_roomId', state.roomId);
    localStorage.setItem('omnicam_password', state.password);
    localStorage.setItem('omnicam_hostLabel', state.hostLabel);

    dom.settingsModal.classList.add('hidden');
    dom.roomLabel.textContent = state.roomId;

    if (prevServerUrl !== state.serverUrl) {
      initSocket();
    } else if (state.socket && state.socket.connected) {
      joinRoom();
    }
  });
}

// Start application
window.addEventListener('DOMContentLoaded', () => {
  setupEventListeners();
  initSocket();
  initAIModel();
});
