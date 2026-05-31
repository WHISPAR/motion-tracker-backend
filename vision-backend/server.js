const express = require('express');
const http = require('http');
const cors = require('cors');
const dotenv = require('dotenv');
const path = require('path');
const WebSocketManager = require('./websocket-manager');
const TrackingEngine = require('./tracking-engine');

// Load environment variables
dotenv.config();

const app = express();
const server = http.createServer(app);
const PORT = process.env.PORT || 5001;

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Serve static files
app.use('/frames', express.static(path.join(__dirname, 'frames')));
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// Initialize WebSocket Manager
const wsManager = new WebSocketManager(server);

// Initialize Tracking Engine
const trackingEngine = new TrackingEngine(wsManager);

// ============= REST API ENDPOINTS =============

// Health check
app.get('/api/health', (req, res) => {
  res.json({
    status: 'online',
    timestamp: new Date().toISOString(),
    version: '1.0.0',
    activeSessions: trackingEngine.getActiveSessions(),
    uptime: process.uptime()
  });
});

// Start tracking session
app.post('/api/tracking/start', (req, res) => {
  const { source = 'camera', path: sourcePath = '0', trackerType = 'CSRT' } = req.body;
  
  const sessionId = trackingEngine.startSession({
    source,
    path: sourcePath,
    trackerType,
    fps: req.body.fps || 30
  });
  
  res.json({
    success: true,
    sessionId,
    message: 'Tracking session started'
  });
});

// Stop tracking session
app.post('/api/tracking/stop/:sessionId', (req, res) => {
  const { sessionId } = req.params;
  const stopped = trackingEngine.stopSession(sessionId);
  
  res.json({
    success: stopped,
    message: stopped ? 'Session stopped' : 'Session not found'
  });
});

// Get session status
app.get('/api/tracking/status/:sessionId', (req, res) => {
  const { sessionId } = req.params;
  const status = trackingEngine.getSessionStatus(sessionId);
  
  if (status) {
    res.json(status);
  } else {
    res.status(404).json({ error: 'Session not found' });
  }
});

// Get all tracked objects
app.get('/api/tracking/objects/:sessionId', (req, res) => {
  const { sessionId } = req.params;
  const objects = trackingEngine.getTrackedObjects(sessionId);
  
  res.json({
    sessionId,
    count: objects.length,
    objects
  });
});

// Get tracking statistics
app.get('/api/tracking/stats/:sessionId', (req, res) => {
  const stats = trackingEngine.getStatistics(req.params.sessionId);
  
  if (stats) {
    res.json(stats);
  } else {
    res.status(404).json({ error: 'Session not found' });
  }
});

// Upload video for processing
const multer = require('multer');
const upload = multer({ dest: 'uploads/' });
app.post('/api/upload/video', upload.single('video'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No video file uploaded' });
  }
  
  const sessionId = trackingEngine.startSession({
    source: 'video',
    path: req.file.path,
    trackerType: req.body.trackerType || 'CSRT'
  });
  
  res.json({
    success: true,
    sessionId,
    file: req.file,
    message: 'Video uploaded and tracking started'
  });
});

// Upload image for single frame detection
app.post('/api/upload/image', upload.single('image'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No image file uploaded' });
  }
  
  const result = await trackingEngine.processSingleImage(req.file.path);
  
  res.json({
    success: true,
    objects: result
  });
});

// ============= ERROR HANDLING =============

app.use((req, res) => {
  res.status(404).json({ error: 'Endpoint not found' });
});

app.use((err, req, res, next) => {
  console.error('Server error:', err);
  res.status(500).json({ error: 'Internal server error' });
});

// ============= START SERVER =============

server.listen(PORT, () => {
  console.log(`
╔═══════════════════════════════════════════════════════╗
║                                                       ║
║   🎯 Vision Backend Server                           ║
║   📡 Port: ${PORT}                                       ║
║   🔌 WebSocket: ws://localhost:${PORT}                  ║
║   🌐 REST API: http://localhost:${PORT}/api            ║
║                                                       ║
║   Status: ✅ Running                                  ║
║   Mode: ${process.env.NODE_ENV || 'development'}                        ║
║                                                       ║
╚═══════════════════════════════════════════════════════╝
  `);
});

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log('SIGTERM received, shutting down gracefully');
  trackingEngine.shutdown();
  server.close(() => {
    console.log('Server closed');
    process.exit(0);
  });
});

module.exports = { app, server, wsManager, trackingEngine };