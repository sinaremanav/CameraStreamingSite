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
// roomId -> { broadcasters: Map(socketId -> { socketId, label, feeds: [] }), viewers: Set(socketId) }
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

// Health check endpoint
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

  console.log(`[Socket] New connection: ${socket.id}`);

  // Client joins a surveillance room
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
      // Clean up viewer role if previously joined as viewer
      room.viewers.delete(socket.id);

      room.broadcasters.set(socket.id, {
        socketId: socket.id,
        label: clientInfo?.label || 'Camera Host',
        feeds: clientInfo?.feeds || []
      });

      console.log(`[Room: ${currentRoom}] Broadcaster registered: ${socket.id} (${clientInfo?.feeds?.length || 0} feeds)`);

      // Notify viewers in the room
      socket.to(currentRoom).emit('broadcaster-joined', {
        broadcasterId: socket.id,
        label: clientInfo?.label || 'Camera Host',
        feeds: clientInfo?.feeds || []
      });

      if (typeof callback === 'function') {
        callback({ success: true });
      }
    } else {
      // Role is viewer
      room.broadcasters.delete(socket.id);
      room.viewers.add(socket.id);

      console.log(`[Room: ${currentRoom}] Viewer joined: ${socket.id}`);

      // Collect all active broadcaster feeds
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

  // Broadcaster updates their active feeds
  socket.on('update-feeds', ({ feeds }) => {
    if (!currentRoom || userRole !== 'broadcaster') return;
    const room = rooms.get(currentRoom);
    if (room && room.broadcasters.has(socket.id)) {
      const bData = room.broadcasters.get(socket.id);
      bData.feeds = feeds;
      console.log(`[Room: ${currentRoom}] Broadcaster ${socket.id} updated feeds count: ${feeds.length}`);
      socket.to(currentRoom).emit('broadcaster-updated', {
        broadcasterId: socket.id,
        label: bData.label,
        feeds: feeds
      });
    }
  });

  // Viewer requests a stream from broadcaster
  socket.on('request-feed', ({ broadcasterId, feedId }) => {
    console.log(`[Signaling] Viewer ${socket.id} requested feed ${feedId} from ${broadcasterId}`);
    io.to(broadcasterId).emit('viewer-request-feed', {
      viewerId: socket.id,
      feedId: feedId
    });
  });

  // WebRTC Offer
  socket.on('webrtc-offer', ({ targetId, feedId, sdp }) => {
    console.log(`[Signaling] Offer from ${socket.id} to ${targetId} for feed ${feedId}`);
    io.to(targetId).emit('webrtc-offer', {
      senderId: socket.id,
      feedId,
      sdp
    });
  });

  // WebRTC Answer
  socket.on('webrtc-answer', ({ targetId, feedId, sdp }) => {
    console.log(`[Signaling] Answer from ${socket.id} to ${targetId} for feed ${feedId}`);
    io.to(targetId).emit('webrtc-answer', {
      senderId: socket.id,
      feedId,
      sdp
    });
  });

  // WebRTC ICE Candidate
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
  console.log(` Surveillance Camera Streaming Server Ready`);
  console.log(` Local URL:    http://localhost:${PORT}`);
  console.log(` Port:         ${PORT}`);
  console.log(` Default Pass: ${ACCESS_PASSWORD}`);
  console.log(`====================================================`);
});
