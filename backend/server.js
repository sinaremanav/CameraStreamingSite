const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const cors = require('cors');

const app = express();
const server = http.createServer(app);

// Enable CORS for all origins (allows separate frontend deployments on Vercel/Netlify)
app.use(cors({
  origin: '*',
  methods: ['GET', 'POST']
}));

const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  },
  maxHttpBufferSize: 1e7 // 10 MB for high-fps video frame relays
});

const PORT = process.env.PORT || 3000;
const ACCESS_PASSWORD = process.env.ROOM_PASSWORD || 'cctv123';

app.use(express.json());

// Optionally serve frontend if running together
const frontendPath = path.join(__dirname, '../frontend');
app.use(express.static(frontendPath));

// In-memory room management
const rooms = new Map();

function getOrCreateRoom(roomId) {
  if (!rooms.has(roomId)) {
    rooms.set(roomId, {
      broadcasters: new Map(),
      viewers: new Set()
    });
  }
  return rooms.get(roomId);
}

// Health check endpoint (for Render / Railway / Uptime monitoring)
app.get('/health', (req, res) => {
  res.json({
    status: 'online',
    timestamp: new Date().toISOString(),
    activeRooms: rooms.size,
    uptimeSeconds: Math.floor(process.uptime())
  });
});

io.on('connection', (socket) => {
  let currentRoom = null;
  let userRole = null;

  console.log(`[Socket] Connected: ${socket.id}`);

  // Client joins a room
  socket.on('join-room', ({ roomId, role, password, clientInfo }, callback) => {
    if (ACCESS_PASSWORD && password !== ACCESS_PASSWORD) {
      if (typeof callback === 'function') {
        return callback({ success: false, error: 'Invalid room security password' });
      }
      return;
    }

    currentRoom = roomId || 'main-hub';
    userRole = role; // 'broadcaster' or 'viewer'

    socket.join(currentRoom);
    const room = getOrCreateRoom(currentRoom);

    if (role === 'broadcaster') {
      room.viewers.delete(socket.id);
      room.broadcasters.set(socket.id, {
        socketId: socket.id,
        label: clientInfo?.label || 'Camera Host',
        feeds: clientInfo?.feeds || []
      });

      console.log(`[Room: ${currentRoom}] Broadcaster registered: ${socket.id} (${clientInfo?.feeds?.length || 0} feeds)`);

      socket.to(currentRoom).emit('broadcaster-joined', {
        broadcasterId: socket.id,
        label: clientInfo?.label || 'Camera Host',
        feeds: clientInfo?.feeds || []
      });

      if (typeof callback === 'function') {
        callback({ success: true });
      }
    } else {
      room.broadcasters.delete(socket.id);
      room.viewers.add(socket.id);

      console.log(`[Room: ${currentRoom}] Viewer registered: ${socket.id}`);

      const activeBroadcasters = [];
      for (const [bId, bData] of room.broadcasters.entries()) {
        activeBroadcasters.push({
          broadcasterId: bId,
          label: bData.label,
          feeds: bData.feeds
        });
      }

      if (typeof callback === 'function') {
        callback({ success: true, broadcasters: activeBroadcasters });
      }
    }
  });

  // Broadcaster updates active feeds
  socket.on('update-feeds', ({ feeds }) => {
    if (!currentRoom || userRole !== 'broadcaster') return;
    const room = rooms.get(currentRoom);
    if (room && room.broadcasters.has(socket.id)) {
      const bData = room.broadcasters.get(socket.id);
      bData.feeds = feeds;
      console.log(`[Room: ${currentRoom}] Broadcaster ${socket.id} feeds updated (${feeds.length} feeds)`);
      socket.to(currentRoom).emit('broadcaster-updated', {
        broadcasterId: socket.id,
        label: bData.label,
        feeds: feeds
      });
    }
  });

  // HIGH-RELIABILITY ZERO-LAG PROTOCOL: Volatile WebSocket Direct Frame Streaming
  // socket.volatile.to(...) ensures outdated frames are dropped during network congestion, preventing buffer queue stucks in RAM
  socket.on('video-frame', ({ feedId, frame }) => {
    if (!currentRoom) return;
    socket.volatile.to(currentRoom).emit('video-frame', { feedId, frame });
  });

  // WebRTC Signaling
  socket.on('request-feed', ({ broadcasterId, feedId }) => {
    console.log(`[Signaling] Request-feed: viewer ${socket.id} -> broadcaster ${broadcasterId} (feed: ${feedId})`);
    io.to(broadcasterId).emit('viewer-request-feed', {
      viewerId: socket.id,
      feedId: feedId
    });
  });

  socket.on('webrtc-offer', ({ targetId, feedId, sdp }) => {
    console.log(`[Signaling] Relay Offer: ${socket.id} -> ${targetId}`);
    io.to(targetId).emit('webrtc-offer', {
      senderId: socket.id,
      feedId,
      sdp
    });
  });

  socket.on('webrtc-answer', ({ targetId, feedId, sdp }) => {
    console.log(`[Signaling] Relay Answer: ${socket.id} -> ${targetId}`);
    io.to(targetId).emit('webrtc-answer', {
      senderId: socket.id,
      feedId,
      sdp
    });
  });

  socket.on('ice-candidate', ({ targetId, feedId, candidate }) => {
    io.to(targetId).emit('ice-candidate', {
      senderId: socket.id,
      feedId,
      candidate
    });
  });

  // Disconnection handler
  socket.on('disconnect', () => {
    console.log(`[Socket] Disconnected: ${socket.id}`);
    if (!currentRoom) return;
    const room = rooms.get(currentRoom);
    if (!room) return;

    if (userRole === 'broadcaster') {
      room.broadcasters.delete(socket.id);
      socket.to(currentRoom).emit('broadcaster-left', {
        broadcasterId: socket.id
      });
    } else if (userRole === 'viewer') {
      room.viewers.delete(socket.id);
      socket.to(currentRoom).emit('viewer-left', {
        viewerId: socket.id
      });
    }

    if (room.broadcasters.size === 0 && room.viewers.size === 0) {
      rooms.delete(currentRoom);
    }
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`====================================================`);
  console.log(` Surveillance Camera Streaming Backend Ready`);
  console.log(` Port:         ${PORT}`);
  console.log(` Mode:         Hybrid (UDP WebRTC + TCP WebSocket Relay)`);
  console.log(` Default Pass: ${ACCESS_PASSWORD}`);
  console.log(`====================================================`);
});
