const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { v4: uuidv4 } = require('uuid');

class TrackingEngine {
  constructor(wsManager) {
    this.wsManager = wsManager;
    this.sessions = new Map(); // sessionId -> { process, config, status, objects, stats }
    this.pythonScript = path.join(__dirname, 'object-tracker.py');
    
    // Ensure Python script exists
    if (!fs.existsSync(this.pythonScript)) {
      console.error('⚠️ Python tracker script not found:', this.pythonScript);
    }
  }
  
  startSession(config) {
    const sessionId = uuidv4();
    const {
      source = 'simulated', // 'camera', 'video', 'simulated'
      path: sourcePath = '0',
      trackerType = 'CSRT',
      fps = 30,
      confidence = 0.5
    } = config;
    
    console.log(`🚀 Starting session: ${sessionId}`, { source, sourcePath, trackerType });
    
    let pythonProcess = null;
    let sessionStatus = 'starting';
    let trackedObjects = [];
    let statistics = {
      startTime: new Date().toISOString(),
      frameCount: 0,
      objectsTracked: 0,
      avgConfidence: 0,
      fps: 0,
      lostTracks: 0
    };
    
    // For simulated mode (no Python)
    if (source === 'simulated') {
      sessionStatus = 'running';
      this.startSimulatedTracking(sessionId);
    } else {
      // Start Python process for real OpenCV tracking
      pythonProcess = spawn('python', [
        this.pythonScript,
        '--session', sessionId,
        '--source', source,
        '--path', sourcePath,
        '--tracker', trackerType,
        '--fps', fps,
        '--confidence', confidence
      ]);
      
      pythonProcess.stdout.on('data', (data) => {
        try {
          const output = data.toString().trim();
          const updates = JSON.parse(output);
          
          if (updates.type === 'frame') {
            trackedObjects = updates.objects || [];
            statistics = {
              ...statistics,
              frameCount: statistics.frameCount + 1,
              objectsTracked: trackedObjects.length,
              avgConfidence: trackedObjects.reduce((sum, o) => sum + (o.confidence || 0), 0) / (trackedObjects.length || 1),
              fps: updates.stats?.frame_rate || fps
            };
            
            // Send update via WebSocket
            this.wsManager.broadcastToSession(sessionId, 'tracking-update', {
              type: 'frame',
              timestamp: new Date().toISOString(),
              objects: trackedObjects,
              stats: statistics
            });
          } else if (updates.type === 'error') {
            console.error(`Python error for session ${sessionId}:`, updates.error);
            sessionStatus = 'error';
          }
        } catch (e) {
          // Not JSON, ignore (debug output)
          if (data.toString().trim()) {
            console.log(`Python output: ${data.toString().trim()}`);
          }
        }
      });
      
      pythonProcess.stderr.on('data', (data) => {
        console.error(`Python stderr (${sessionId}):`, data.toString());
      });
      
      pythonProcess.on('close', (code) => {
        console.log(`Python process ended for session ${sessionId} with code ${code}`);
        if (code !== 0) {
          sessionStatus = 'crashed';
          this.wsManager.broadcastToSession(sessionId, 'tracking-error', {
            error: `Process exited with code ${code}`
          });
        } else {
          sessionStatus = 'ended';
        }
        
        // Clean up after delay
        setTimeout(() => {
          if (this.sessions.has(sessionId)) {
            this.sessions.delete(sessionId);
          }
        }, 5000);
      });
    }
    
    // Store session info
    this.sessions.set(sessionId, {
      process: pythonProcess,
      config,
      status: sessionStatus,
      objects: trackedObjects,
      stats: statistics,
      startTime: new Date()
    });
    
    return sessionId;
  }
  
  startSimulatedTracking(sessionId) {
    // Simulated tracking for testing without Python
    let objects = this.generateMockObjects();
    let frameCount = 0;
    
    const interval = setInterval(() => {
      const session = this.sessions.get(sessionId);
      if (!session || session.status !== 'running') {
        clearInterval(interval);
        return;
      }
      
      frameCount++;
      
      // Update object positions
      objects = objects.map(obj => {
        // Update position
        let newX = obj.x + obj.vx;
        let newY = obj.y + obj.vy;
        
        // Boundary collision
        if (newX < 30 || newX > 610) {
          obj.vx *= -1;
          newX = Math.max(30, Math.min(610, newX));
        }
        if (newY < 30 || newY > 370) {
          obj.vy *= -1;
          newY = Math.max(30, Math.min(370, newY));
        }
        
        // Random velocity changes
        if (Math.random() < 0.02) {
          obj.vx += (Math.random() - 0.5) * 0.5;
          obj.vy += (Math.random() - 0.5) * 0.5;
          const speed = Math.hypot(obj.vx, obj.vy);
          if (speed > 6) {
            obj.vx = (obj.vx / speed) * 6;
            obj.vy = (obj.vy / speed) * 6;
          }
        }
        
        // Update confidence
        obj.confidence += (Math.random() - 0.5) * 2;
        obj.confidence = Math.max(65, Math.min(99, obj.confidence));
        
        // Update status
        if (obj.confidence < 70) obj.status = 'uncertain';
        else if (Math.abs(obj.vx) < 0.1 && Math.abs(obj.vy) < 0.1) obj.status = 'stationary';
        else obj.status = 'tracking';
        
        return {
          ...obj,
          x: newX,
          y: newY
        };
      });
      
      // Update session objects
      const sessionData = this.sessions.get(sessionId);
      if (sessionData) {
        sessionData.objects = objects;
        sessionData.stats = {
          ...sessionData.stats,
          frameCount,
          objectsTracked: objects.length,
          avgConfidence: objects.reduce((sum, o) => sum + o.confidence, 0) / objects.length,
          fps: 30
        };
        this.sessions.set(sessionId, sessionData);
      }
      
      // Send WebSocket update
      this.wsManager.broadcastToSession(sessionId, 'tracking-update', {
        type: 'frame',
        timestamp: new Date().toISOString(),
        objects,
        stats: sessionData?.stats || {}
      });
      
    }, 1000 / 30);
    
    // Store interval in session for cleanup
    const session = this.sessions.get(sessionId);
    if (session) {
      session.simulatedInterval = interval;
      session.status = 'running';
      this.sessions.set(sessionId, session);
    }
  }
  
  generateMockObjects() {
    const objectsData = [
      { label: "Person A", color: "#22d3ee", vx: 2.1, vy: 0.4, status: "tracking" },
      { label: "Vehicle 1", color: "#4ade80", vx: 3.5, vy: -1.2, status: "tracking" },
      { label: "Person B", color: "#fbbf24", vx: 1.2, vy: 2.8, status: "tracking" },
      { label: "Package", color: "#c084fc", vx: 0, vy: 0, status: "stationary" },
      { label: "Drone", color: "#f87171", vx: -2.5, vy: -1.5, status: "tracking" }
    ];
    
    return objectsData.map((data, i) => ({
      id: `OBJ-${String(i + 1).padStart(3, '0')}`,
      label: data.label,
      x: 150 + Math.random() * 340,
      y: 100 + Math.random() * 240,
      vx: data.vx,
      vy: data.vy,
      confidence: 80 + Math.random() * 15,
      color: data.color,
      status: data.status
    }));
  }
  
  stopSession(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    
    console.log(`🛑 Stopping session: ${sessionId}`);
    
    if (session.simulatedInterval) {
      clearInterval(session.simulatedInterval);
    }
    
    if (session.process) {
      session.process.kill();
    }
    
    session.status = 'stopped';
    this.sessions.set(sessionId, session);
    
    this.wsManager.broadcastToSession(sessionId, 'tracking-stopped', {
      sessionId,
      timestamp: new Date().toISOString()
    });
    
    // Schedule cleanup
    setTimeout(() => {
      if (this.sessions.has(sessionId) && this.sessions.get(sessionId).status === 'stopped') {
        this.sessions.delete(sessionId);
      }
    }, 10000);
    
    return true;
  }
  
  getSessionStatus(sessionId) {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    
    return {
      sessionId,
      status: session.status,
      startTime: session.startTime,
      config: session.config,
      stats: session.stats
    };
  }
  
  getTrackedObjects(sessionId) {
    const session = this.sessions.get(sessionId);
    return session ? session.objects : [];
  }
  
  getStatistics(sessionId) {
    const session = this.sessions.get(sessionId);
    return session ? session.stats : null;
  }
  
  getActiveSessions() {
    const active = [];
    for (const [id, session] of this.sessions) {
      if (session.status === 'running') {
        active.push(id);
      }
    }
    return active;
  }
  
  async processSingleImage(imagePath) {
    // Return mock detection for now
    return this.generateMockObjects().map(obj => ({
      ...obj,
      confidence: 70 + Math.random() * 25
    }));
  }
  
  shutdown() {
    console.log('Shutting down tracking engine...');
    for (const [id, session] of this.sessions) {
      if (session.simulatedInterval) {
        clearInterval(session.simulatedInterval);
      }
      if (session.process) {
        session.process.kill();
      }
    }
    this.sessions.clear();
  }
}

module.exports = TrackingEngine;