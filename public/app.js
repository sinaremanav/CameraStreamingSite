// OmniCam Surveillance & Camera Streaming System
// Multi-Camera WebRTC Broadcast & Remote Monitor Client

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
  
  // Broadcaster specific state
  broadcaster: {
    // feedId -> { feedId, stream, deviceId, label, pcMap: Map(viewerId -> RTCPeerConnection) }
    feeds: new Map(),
    availableDevices: []
  },

  // Viewer specific state
  viewer: {
    // feedId -> { broadcasterId, feedId, label, pc, stream }
    remoteFeeds: new Map(),
    // feedId -> { recorder, chunks, timerInterval, seconds }
    recordings: new Map()
  },

  savedMediaCount: 0
};

// DOM References
const dom = {
  // Navigation & Metrics
  badgeStatus: document.getElementById('connection-status-badge'),
  roomLabel: document.getElementById('current-room-label'),
  liveClock: document.getElementById('live-clock'),
  btnOpenSettings: document.getElementById('btn-open-settings'),

  // Role Switcher
  tabViewer: document.getElementById('tab-viewer'),
  tabBroadcaster: document.getElementById('tab-broadcaster'),
  sectionViewer: document.getElementById('section-viewer'),
  sectionBroadcaster: document.getElementById('section-broadcaster'),

  // Viewer DOM
  viewerStreamsGrid: document.getElementById('viewer-streams-grid'),
  viewerEmptyState: document.getElementById('viewer-empty-state'),
  btnRefreshFeeds: document.getElementById('btn-refresh-feeds'),
  layoutButtons: document.querySelectorAll('.btn-layout'),
  recordingsList: document.getElementById('recordings-list'),
  recordingsCount: document.getElementById('recordings-count'),

  // Broadcaster DOM
  cameraDeviceSelect: document.getElementById('camera-device-select'),
  cameraQualitySelect: document.getElementById('camera-quality-select'),
  includeAudioToggle: document.getElementById('include-audio-toggle'),
  btnStartSelectedCam: document.getElementById('btn-start-selected-cam'),
  btnStartAllCams: document.getElementById('btn-start-all-cams'),
  btnStopAllCams: document.getElementById('btn-stop-all-cams'),
  activeCamerasCount: document.getElementById('active-cameras-count'),
  localPreviewsGrid: document.getElementById('local-previews-grid'),

  // Settings Modal DOM
  settingsModal: document.getElementById('settings-modal'),
  btnCloseSettings: document.getElementById('btn-close-settings'),
  btnSaveSettings: document.getElementById('btn-save-settings'),
  settingRoomId: document.getElementById('setting-room-id'),
  settingRoomPassword: document.getElementById('setting-room-password'),
  settingHostLabel: document.getElementById('setting-host-label')
};

// ==========================================
// 1. Clock & UI Utilities
// ==========================================
function updateClock() {
  const now = new Date();
  dom.liveClock.textContent = now.toTimeString().split(' ')[0] + ' UTC';
}
setInterval(updateClock, 1000);
updateClock();

function formatTime(totalSeconds) {
  const mins = Math.floor(totalSeconds / 60).toString().padStart(2, '0');
  const secs = (totalSeconds % 60).toString().padStart(2, '0');
  return `${mins}:${secs}`;
}

// ==========================================
// 2. Socket.io & Room Management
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
    console.log('[Socket] Connected to signaling server:', socket.id);
    dom.badgeStatus.textContent = 'CONNECTED';
    dom.badgeStatus.className = 'badge badge-connected';

    joinRoom();
  });

  socket.on('disconnect', () => {
    console.log('[Socket] Disconnected from signaling server');
    dom.badgeStatus.textContent = 'DISCONNECTED';
    dom.badgeStatus.className = 'badge badge-disconnected';
  });

  // Signaling Events for Viewer
  socket.on('broadcaster-joined', ({ broadcasterId, label, feeds }) => {
    console.log('[Viewer] Broadcaster joined:', label, feeds);
    if (state.role === 'viewer') {
      feeds.forEach(feed => handleNewRemoteFeed(broadcasterId, feed));
    }
  });

  socket.on('broadcaster-updated', ({ broadcasterId, label, feeds }) => {
    console.log('[Viewer] Broadcaster updated feeds:', feeds);
    if (state.role === 'viewer') {
      // Refresh current feeds from this broadcaster
      feeds.forEach(feed => {
        if (!state.viewer.remoteFeeds.has(feed.feedId)) {
          handleNewRemoteFeed(broadcasterId, feed);
        }
      });
    }
  });

  socket.on('broadcaster-left', ({ broadcasterId }) => {
    console.log('[Viewer] Broadcaster left:', broadcasterId);
    if (state.role === 'viewer') {
      // Remove all feeds belonging to this broadcaster
      for (const [feedId, feedData] of state.viewer.remoteFeeds.entries()) {
        if (feedData.broadcasterId === broadcasterId) {
          removeRemoteFeedCard(feedId);
        }
      }
    }
  });

  // Signaling Events for Broadcaster
  socket.on('viewer-request-feed', async ({ viewerId, feedId }) => {
    console.log(`[Broadcaster] Viewer ${viewerId} requested feed ${feedId}`);
    if (state.role === 'broadcaster' && state.broadcaster.feeds.has(feedId)) {
      await handleViewerRequestFeed(viewerId, feedId);
    }
  });

  socket.on('viewer-left', ({ viewerId }) => {
    if (state.role === 'broadcaster') {
      for (const feed of state.broadcaster.feeds.values()) {
        if (feed.pcMap.has(viewerId)) {
          feed.pcMap.get(viewerId).close();
          feed.pcMap.delete(viewerId);
        }
      }
    }
  });

  // Common WebRTC Signals
  socket.on('webrtc-offer', async ({ senderId, feedId, sdp }) => {
    if (state.role === 'viewer') {
      await handleRemoteOffer(senderId, feedId, sdp);
    }
  });

  socket.on('webrtc-answer', async ({ senderId, feedId, sdp }) => {
    if (state.role === 'broadcaster') {
      await handleRemoteAnswer(senderId, feedId, sdp);
    }
  });

  socket.on('ice-candidate', async ({ senderId, feedId, candidate }) => {
    await handleIceCandidate(senderId, feedId, candidate);
  });
}

function joinRoom() {
  const payload = {
    roomId: state.roomId,
    role: state.role,
    password: state.password,
    clientInfo: {
      label: state.hostLabel,
      feeds: Array.from(state.broadcaster.feeds.values()).map(f => ({
        feedId: f.feedId,
        label: f.label
      }))
    }
  };

  state.socket.emit('join-room', payload, (res) => {
    if (!res?.success) {
      alert(`Room Access Error: ${res?.error || 'Failed to authenticate'}`);
      return;
    }

    if (state.role === 'viewer' && res.broadcasters) {
      clearAllRemoteFeeds();
      res.broadcasters.forEach(b => {
        b.feeds.forEach(f => handleNewRemoteFeed(b.broadcasterId, f));
      });
    }
  });
}

// ==========================================
// 3. Broadcaster Operations (Camera Source)
// ==========================================

// Enumerate all camera video inputs
async function scanCameraDevices() {
  try {
    // Initial permission probe to get human-readable labels
    try {
      const probeStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      probeStream.getTracks().forEach(t => t.stop());
    } catch (e) {
      console.warn('Initial camera probe rejected or pending:', e.message);
    }

    const devices = await navigator.mediaDevices.enumerateDevices();
    const videoInputs = devices.filter(d => d.kind === 'videoinput');
    state.broadcaster.availableDevices = videoInputs;

    dom.cameraDeviceSelect.innerHTML = '';
    if (videoInputs.length === 0) {
      dom.cameraDeviceSelect.innerHTML = '<option value="">No cameras detected</option>';
      return;
    }

    videoInputs.forEach((device, index) => {
      const option = document.createElement('option');
      option.value = device.deviceId;
      option.textContent = device.label || `Camera ${index + 1} (USB/Internal)`;
      dom.cameraDeviceSelect.appendChild(option);
    });
  } catch (err) {
    console.error('Error scanning camera devices:', err);
    dom.cameraDeviceSelect.innerHTML = '<option value="">Error scanning cameras</option>';
  }
}

// Start a single camera stream
async function startCamera(deviceId, label = null) {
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
    const feedLabel = label || dom.cameraDeviceSelect.options[dom.cameraDeviceSelect.selectedIndex]?.text || `Camera ${state.broadcaster.feeds.size + 1}`;

    const feedObj = {
      feedId,
      deviceId,
      label: feedLabel,
      stream,
      pcMap: new Map() // viewerId -> RTCPeerConnection
    };

    state.broadcaster.feeds.set(feedId, feedObj);
    renderLocalPreview(feedObj);
    updateBroadcasterFeedsOnServer();

    dom.btnStopAllCams.disabled = false;
    dom.activeCamerasCount.textContent = `${state.broadcaster.feeds.size} Cameras Streaming`;

    return feedObj;
  } catch (err) {
    console.error('Failed to start camera:', err);
    alert(`Could not start camera "${label || 'selected'}": ${err.message}`);
  }
}

// Start all detected cameras simultaneously
async function startAllCameras() {
  if (state.broadcaster.availableDevices.length === 0) {
    await scanCameraDevices();
  }

  const devices = state.broadcaster.availableDevices;
  if (devices.length === 0) {
    alert('No camera devices detected. Ensure your USB camera is plugged in.');
    return;
  }

  for (let i = 0; i < devices.length; i++) {
    const dev = devices[i];
    // Check if device already active
    const alreadyStreaming = Array.from(state.broadcaster.feeds.values()).some(f => f.deviceId === dev.deviceId);
    if (!alreadyStreaming) {
      await startCamera(dev.deviceId, dev.label || `USB Camera ${i + 1}`);
    }
  }
}

function stopAllCameras() {
  for (const feed of state.broadcaster.feeds.values()) {
    feed.stream.getTracks().forEach(track => track.stop());
    feed.pcMap.forEach(pc => pc.close());
  }

  state.broadcaster.feeds.clear();
  dom.localPreviewsGrid.innerHTML = `
    <div class="preview-placeholder">
      No camera currently broadcasting from this device. Select a camera above and click "Stream".
    </div>
  `;
  dom.btnStopAllCams.disabled = true;
  dom.activeCamerasCount.textContent = '0 Cameras Streaming';

  updateBroadcasterFeedsOnServer();
}

function updateBroadcasterFeedsOnServer() {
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
        <span class="overlay-chip"><span class="live-dot"></span> LOCAL PREVIEW</span>
        <span class="overlay-chip">${feed.label}</span>
      </div>
    </div>
    <div class="card-controls">
      <div class="cam-meta">
        <span class="cam-name">${feed.label}</span>
        <span class="cam-host">Active Feed ID: ${feed.feedId}</span>
      </div>
      <button class="btn btn-danger btn-stop-single" data-feed="${feed.feedId}">Stop Stream</button>
    </div>
  `;

  dom.localPreviewsGrid.appendChild(card);
  const videoEl = document.getElementById(`local-video-${feed.feedId}`);
  videoEl.srcObject = feed.stream;

  card.querySelector('.btn-stop-single').addEventListener('click', () => {
    feed.stream.getTracks().forEach(t => t.stop());
    feed.pcMap.forEach(pc => pc.close());
    state.broadcaster.feeds.delete(feed.feedId);
    card.remove();

    if (state.broadcaster.feeds.size === 0) {
      stopAllCameras();
    } else {
      updateBroadcasterFeedsOnServer();
      dom.activeCamerasCount.textContent = `${state.broadcaster.feeds.size} Cameras Streaming`;
    }
  });
}

// Broadcaster responds to Viewer's feed request by building RTCPeerConnection & Offer
async function handleViewerRequestFeed(viewerId, feedId) {
  const feed = state.broadcaster.feeds.get(feedId);
  if (!feed) return;

  const pc = new RTCPeerConnection(RTC_CONFIG);
  feed.pcMap.set(viewerId, pc);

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

async function handleRemoteAnswer(senderId, feedId, sdp) {
  const feed = state.broadcaster.feeds.get(feedId);
  if (feed && feed.pcMap.has(senderId)) {
    const pc = feed.pcMap.get(senderId);
    await pc.setRemoteDescription(new RTCSessionDescription(sdp));
  }
}

// ==========================================
// 4. Viewer Operations (Remote Surveillance Monitor)
// ==========================================

function handleNewRemoteFeed(broadcasterId, feed) {
  if (state.viewer.remoteFeeds.has(feed.feedId)) return;

  dom.viewerEmptyState.style.display = 'none';

  const feedData = {
    broadcasterId,
    feedId: feed.feedId,
    label: feed.label,
    pc: null,
    stream: null
  };

  state.viewer.remoteFeeds.set(feed.feedId, feedData);
  renderRemoteFeedCard(feedData);

  // Request the stream from broadcaster
  state.socket.emit('request-feed', {
    broadcasterId,
    feedId: feed.feedId
  });
}

function renderRemoteFeedCard(feedData) {
  const card = document.createElement('div');
  card.className = 'camera-card';
  card.id = `remote-card-${feedData.feedId}`;

  card.innerHTML = `
    <div class="video-wrapper">
      <video id="remote-video-${feedData.feedId}" autoplay playsinline></video>
      <div class="video-overlay-top">
        <span class="overlay-chip"><span class="live-dot"></span> LIVE</span>
        <div id="rec-indicator-${feedData.feedId}" class="rec-indicator">
          <span>● REC</span> <span id="rec-timer-${feedData.feedId}">00:00</span>
        </div>
        <span class="overlay-chip">${feedData.label}</span>
      </div>
      <div class="video-overlay-bottom">
        <span class="timestamp-watermark" id="cam-watermark-${feedData.feedId}">CAM-LIVE</span>
      </div>
    </div>
    <div class="card-controls">
      <div class="cam-meta">
        <span class="cam-name">${feedData.label}</span>
        <span class="cam-host">ID: ${feedData.feedId}</span>
      </div>
      <div class="cam-actions">
        <button class="btn btn-secondary btn-snapshot" data-feed="${feedData.feedId}" title="Capture High-Res Photo">
          📸 Snapshot
        </button>
        <button class="btn btn-danger btn-record" id="btn-record-${feedData.feedId}" data-feed="${feedData.feedId}" title="Record Video Footage">
          🔴 Record
        </button>
        <button class="btn btn-secondary btn-fullscreen" data-feed="${feedData.feedId}" title="Fullscreen">
          ⛶
        </button>
      </div>
    </div>
  `;

  dom.viewerStreamsGrid.appendChild(card);

  // Bind Actions
  card.querySelector('.btn-snapshot').addEventListener('click', () => captureSnapshot(feedData.feedId));
  card.querySelector('.btn-record').addEventListener('click', () => toggleRecording(feedData.feedId));
  card.querySelector('.btn-fullscreen').addEventListener('click', () => {
    const video = document.getElementById(`remote-video-${feedData.feedId}`);
    if (video.requestFullscreen) video.requestFullscreen();
  });
}

function removeRemoteFeedCard(feedId) {
  const card = document.getElementById(`remote-card-${feedId}`);
  if (card) card.remove();

  if (state.viewer.remoteFeeds.has(feedId)) {
    const f = state.viewer.remoteFeeds.get(feedId);
    if (f.pc) f.pc.close();
    state.viewer.remoteFeeds.delete(feedId);
  }

  if (state.viewer.remoteFeeds.size === 0) {
    dom.viewerEmptyState.style.display = 'block';
  }
}

function clearAllRemoteFeeds() {
  for (const feedId of state.viewer.remoteFeeds.keys()) {
    removeRemoteFeedCard(feedId);
  }
  dom.viewerEmptyState.style.display = 'block';
}

async function handleRemoteOffer(broadcasterId, feedId, sdp) {
  const feedData = state.viewer.remoteFeeds.get(feedId);
  if (!feedData) return;

  const pc = new RTCPeerConnection(RTC_CONFIG);
  feedData.pc = pc;

  pc.ontrack = (event) => {
    console.log(`[Viewer] Received stream track for ${feedId}`);
    const videoEl = document.getElementById(`remote-video-${feedId}`);
    if (videoEl && event.streams[0]) {
      feedData.stream = event.streams[0];
      videoEl.srcObject = event.streams[0];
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

  await pc.setRemoteDescription(new RTCSessionDescription(sdp));
  const answer = await pc.createAnswer();
  await pc.setLocalDescription(answer);

  state.socket.emit('webrtc-answer', {
    targetId: broadcasterId,
    feedId,
    sdp: pc.localDescription
  });
}

async function handleIceCandidate(senderId, feedId, candidate) {
  let pc = null;
  if (state.role === 'broadcaster' && state.broadcaster.feeds.has(feedId)) {
    pc = state.broadcaster.feeds.get(feedId).pcMap.get(senderId);
  } else if (state.role === 'viewer' && state.viewer.remoteFeeds.has(feedId)) {
    pc = state.viewer.remoteFeeds.get(feedId).pc;
  }

  if (pc && candidate) {
    try {
      await pc.addIceCandidate(new RTCIceCandidate(candidate));
    } catch (e) {
      console.warn('Error adding ICE candidate:', e);
    }
  }
}

// ==========================================
// 5. Footage Storage: Snapshot & Recording
// ==========================================

function captureSnapshot(feedId) {
  const videoEl = document.getElementById(`remote-video-${feedId}`);
  if (!videoEl || !videoEl.videoWidth) {
    alert('Video stream not ready yet.');
    return;
  }

  const canvas = document.createElement('canvas');
  canvas.width = videoEl.videoWidth;
  canvas.height = videoEl.videoHeight;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);

  // Add CCTV Timestamp Watermark on canvas
  const now = new Date();
  const dateStr = now.toISOString().replace('T', ' ').substring(0, 19);
  ctx.font = '24px "JetBrains Mono", monospace';
  ctx.fillStyle = '#f59e0b';
  ctx.fillText(`CAM: ${feedId.toUpperCase()}  |  ${dateStr}`, 30, canvas.height - 30);

  const dataUrl = canvas.toDataURL('image/jpeg', 0.95);
  const filename = `snapshot_${feedId}_${Date.now()}.jpg`;

  // Trigger Instant Download
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  a.click();

  // Add to Local Session Gallery
  addMediaToSessionGallery({
    type: 'image',
    url: dataUrl,
    filename,
    timestamp: dateStr
  });
}

function toggleRecording(feedId) {
  const feedData = state.viewer.remoteFeeds.get(feedId);
  if (!feedData || !feedData.stream) {
    alert('Video stream not active.');
    return;
  }

  const recBtn = document.getElementById(`btn-record-${feedId}`);
  const recIndicator = document.getElementById(`rec-indicator-${feedId}`);
  const recTimer = document.getElementById(`rec-timer-${feedId}`);

  if (state.viewer.recordings.has(feedId)) {
    // STOP RECORDING
    const recObj = state.viewer.recordings.get(feedId);
    recObj.recorder.stop();
    clearInterval(recObj.timerInterval);
    state.viewer.recordings.delete(feedId);

    recBtn.innerHTML = '🔴 Record';
    recBtn.className = 'btn btn-danger btn-record';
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

        // Trigger Instant Download
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.click();

        // Add to Session Gallery
        addMediaToSessionGallery({
          type: 'video',
          url,
          filename,
          timestamp: new Date().toLocaleTimeString()
        });
      };

      recorder.start(1000); // 1-second chunks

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
      recBtn.className = 'btn btn-accent btn-record';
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
// 6. UI Navigation & Role Switching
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

  // Re-join signaling room with new role
  if (state.socket && state.socket.connected) {
    joinRoom();
  }
}

// Setup Event Listeners
function setupEventListeners() {
  dom.tabViewer.addEventListener('click', () => switchRole('viewer'));
  dom.tabBroadcaster.addEventListener('click', () => switchRole('broadcaster'));

  dom.btnRefreshFeeds.addEventListener('click', () => {
    if (state.socket && state.socket.connected) {
      joinRoom();
    }
  });

  // Grid layout buttons
  dom.layoutButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      dom.layoutButtons.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');

      const gridMode = btn.dataset.grid;
      dom.viewerStreamsGrid.className = `streams-grid grid-${gridMode}`;
    });
  });

  // Broadcaster buttons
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

  // Settings modal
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

// Initialize on load
window.addEventListener('DOMContentLoaded', () => {
  setupEventListeners();
  initSocket();
});
