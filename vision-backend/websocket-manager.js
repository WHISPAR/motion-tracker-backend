const socketIO = require('socket.io');

class WebSocketManager {
  constructor(server) {
    this.io = socketIO(server, {
      cors: {
        origin: process.env.CLIENT_URL || "http://localhost:3000",
        methods: ["GET", "POST"],
        credentials: true
      },
      transports: ['websocket', 'polling']
    });
    
    this.sessions = new Map(); // sessionId -> Set of socket ids
    this.socketSessions = new Map(); // socketId -> sessionId
    
    this.setupEventHandlers();
  }
  
  setupEventHandlers() {
    this.io.on('connection', (socket) => {
      console.log(`🔌 Client connected: ${socket.id}`);
      
      // Join a tracking session
      socket.on('join-session', (data) => {
        const { sessionId } = data;
        socket.join(`session:${sessionId}`);
        
        // Track session membership
        if (!this.sessions.has(sessionId)) {
          this.sessions.set(sessionId, new Set());
        }
        this.sessions.get(sessionId).add(socket.id);
        this.socketSessions.set(socket.id, sessionId);
        
        console.log(`📡 Client ${socket.id} joined session: ${sessionId}`);
        socket.emit('session-joined', { sessionId, success: true });
      });
      
      // Leave a tracking session
      socket.on('leave-session', (data) => {
        const { sessionId } = data;
        socket.leave(`session:${sessionId}`);
        
        if (this.sessions.has(sessionId)) {
          this.sessions.get(sessionId).delete(socket.id);
        }
        this.socketSessions.delete(socket.id);
        
        console.log(`👋 Client ${socket.id} left session: ${sessionId}`);
        socket.emit('session-left', { sessionId, success: true });
      });
      
      // Request current frame data
      socket.on('request-frame', (data) => {
        const { sessionId } = data;
        socket.emit('frame-requested', { sessionId, timestamp: new Date().toISOString() });
      });
      
      // Control tracking
      socket.on('control-tracking', (data) => {
        const { sessionId, action, params } = data;
        console.log(`🎮 Tracking control: ${action} on session ${sessionId}`, params);
        
        // Broadcast control command to the session
        this.broadcastToSession(sessionId, 'control-ack', {
          action,
          status: 'received',
          timestamp: new Date().toISOString()
        });
      });
      
      // Disconnect
      socket.on('disconnect', () => {
        console.log(`❌ Client disconnected: ${socket.id}`);
        
        // Remove from session tracking
        const sessionId = this.socketSessions.get(socket.id);
        if (sessionId && this.sessions.has(sessionId)) {
          this.sessions.get(sessionId).delete(socket.id);
        }
        this.socketSessions.delete(socket.id);
      });
      
      // Error handling
      socket.on('error', (error) => {
        console.error(`Socket error for ${socket.id}:`, error);
      });
    });
  }
  
  // Broadcast to all clients in a session
  broadcastToSession(sessionId, event, data) {
    this.io.to(`session:${sessionId}`).emit(event, data);
  }
  
  // Send to specific client
  sendToClient(socketId, event, data) {
    const socket = this.io.sockets.sockets.get(socketId);
    if (socket) {
      socket.emit(event, data);
    }
  }
  
  // Get session info
  getSessionClients(sessionId) {
    const clients = this.sessions.get(sessionId);
    return clients ? Array.from(clients) : [];
  }
  
  // Get all active sessions
  getActiveSessions() {
    const sessions = [];
    for (const [id, clients] of this.sessions) {
      sessions.push({
        sessionId: id,
        clientCount: clients.size
      });
    }
    return sessions;
  }
  
  // Get statistics
  getStatistics() {
    return {
      totalConnections: this.io.sockets.sockets.size,
      totalSessions: this.sessions.size,
      sessions: this.getActiveSessions()
    };
  }
}

module.exports = WebSocketManager;