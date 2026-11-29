const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const cors = require('cors');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});

const PORT = process.env.PORT || 3000;
const ACCESS_PASSWORD = process.env.ROOM_PASSWORD || 'cctv123';

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// In-memory room management
// roomId -> { broadcasters: Map(socketId -> { label, feeds: [] }), viewers: Set(socketId) }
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

// Health check endpoint (for Render / cloud pingers)
app.get('/health', (req, res) => {
  res.json({
    status: 'online',
    timestamp: new Date().toISOString(),
    activeRooms: rooms.size,
    uptimeSeconds: Math.floor(process.uptime())
  });
});

// Socket.io Real-Time Signaling
io.on('connection', (socket) => {
  let currentRoom = null;
  let userRole = null;

  // Client joins a surveillance room
  socket.on('join-room', ({ roomId, role, password, clientInfo }, callback) => {
    // Password check if configured
    if (ACCESS_PASSWORD && password !== ACCESS_PASSWORD) {
      if (typeof callback === 'function') {
        return callback({ success: false, error: 'Invalid room security password' });
      }
      return;
    }

    currentRoom = roomId || 'default-room';
    userRole = role; // 'broadcaster' or 'viewer'

    socket.join(currentRoom);
    const room = getOrCreateRoom(currentRoom);

    if (role === 'broadcaster') {
      room.broadcasters.set(socket.id, {
        socketId: socket.id,
        label: clientInfo?.label || 'Camera Host',
        feeds: clientInfo?.feeds || []
      });

      // Notify viewers in the room about the new broadcaster
      socket.to(currentRoom).emit('broadcaster-joined', {
        broadcasterId: socket.id,
        label: clientInfo?.label || 'Camera Host',
        feeds: clientInfo?.feeds || []
      });
    } else {
      room.viewers.add(socket.id);

      // Send the newly joined viewer a list of all currently active feeds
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
      return;
    }

    if (typeof callback === 'function') {
      callback({ success: true });
    }
  });

  // Broadcaster updates their active feeds (e.g., added/removed USB cameras)
  socket.on('update-feeds', ({ feeds }) => {
    if (!currentRoom || userRole !== 'broadcaster') return;
    const room = rooms.get(currentRoom);
    if (room && room.broadcasters.has(socket.id)) {
      const bData = room.broadcasters.get(socket.id);
      bData.feeds = feeds;
      socket.to(currentRoom).emit('broadcaster-updated', {
        broadcasterId: socket.id,
        label: bData.label,
        feeds: feeds
      });
    }
  });

  // Viewer requests a connection for a specific camera feed from a broadcaster
  socket.on('request-feed', ({ broadcasterId, feedId }) => {
    io.to(broadcasterId).emit('viewer-request-feed', {
      viewerId: socket.id,
      feedId: feedId
    });
  });

  // WebRTC Signaling: Offer from Broadcaster -> Viewer
  socket.on('webrtc-offer', ({ targetId, feedId, sdp }) => {
    io.to(targetId).emit('webrtc-offer', {
      senderId: socket.id,
      feedId,
      sdp
    });
  });

  // WebRTC Signaling: Answer from Viewer -> Broadcaster
  socket.on('webrtc-answer', ({ targetId, feedId, sdp }) => {
    io.to(targetId).emit('webrtc-answer', {
      senderId: socket.id,
      feedId,
      sdp
    });
  });

  // WebRTC Signaling: ICE Candidate Exchange
  socket.on('ice-candidate', ({ targetId, feedId, candidate }) => {
    io.to(targetId).emit('ice-candidate', {
      senderId: socket.id,
      feedId,
      candidate
    });
  });

  // Disconnection handler
  socket.on('disconnect', () => {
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
      // Notify broadcasters so they can close unused RTCPeerConnections
      socket.to(currentRoom).emit('viewer-left', {
        viewerId: socket.id
      });
    }

    // Clean up empty room
    if (room.broadcasters.size === 0 && room.viewers.size === 0) {
      rooms.delete(currentRoom);
    }
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`====================================================`);
  console.log(` Surveillance Camera Streaming Server`);
  console.log(` Local URL:    http://localhost:${PORT}`);
  console.log(` Port:         ${PORT}`);
  console.log(` Default Pass: ${ACCESS_PASSWORD}`);
  console.log(`====================================================`);
});
