#!/usr/bin/env python3
"""
OpenCV Object Tracker Module
Real-time object detection and tracking using OpenCV
"""

import cv2
import numpy as np
import sys
import json
import argparse
import signal
from datetime import datetime
import traceback
import os

class OpenCVObjectTracker:
    def __init__(self, session_id, source_type='camera', source_path=0, 
                 tracker_type='CSRT', fps=30, confidence_threshold=0.5):
        
        self.session_id = session_id
        self.source_type = source_type
        self.source_path = source_path
        self.tracker_type = tracker_type
        self.target_fps = fps
        self.confidence_threshold = confidence_threshold
        
        # Tracking state
        self.trackers = []
        self.tracked_objects = []
        self.object_id_counter = 0
        self.frame_count = 0
        self.running = True
        
        # Colors for different objects (BGR format)
        self.colors = [
            (34, 211, 238),   # cyan
            (74, 222, 128),   # green
            (251, 191, 36),   # amber
            (192, 132, 252),  # purple
            (248, 113, 113)   # red
        ]
        
        # Initialize video capture
        self.init_capture()
        
        # Initialize detector
        self.init_detector()
        
        # Setup signal handler
        signal.signal(signal.SIGINT, self.signal_handler)
        signal.signal(signal.SIGTERM, self.signal_handler)
        
        print(f"Initialized tracker: {tracker_type} on {source_type}: {source_path}", 
              file=sys.stderr)
    
    def init_capture(self):
        """Initialize video capture from source"""
        if self.source_type == 'camera':
            # Convert to integer for camera index
            camera_id = int(self.source_path) if self.source_path.isdigit() else 0
            self.cap = cv2.VideoCapture(camera_id)
        elif self.source_type == 'video':
            self.cap = cv2.VideoCapture(self.source_path)
        else:
            self.cap = cv2.VideoCapture(self.source_path)
        
        if not self.cap.isOpened():
            raise Exception(f"Cannot open {self.source_type}: {self.source_path}")
        
        # Set properties
        self.cap.set(cv2.CAP_PROP_FPS, self.target_fps)
        self.frame_width = int(self.cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        self.frame_height = int(self.cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        
        print(f"Video source opened: {self.frame_width}x{self.frame_height}", file=sys.stderr)
    
    def init_detector(self):
        """Initialize object detector (using background subtraction for simplicity)"""
        self.fgbg = cv2.createBackgroundSubtractorMOG2(
            history=500, 
            varThreshold=36, 
            detectShadows=False
        )
        
        # Optional: Try to load YOLO if available
        self.yolo_net = None
        yolo_config = "yolov3.cfg"
        yolo_weights = "yolov3.weights"
        
        if os.path.exists(yolo_config) and os.path.exists(yolo_weights):
            try:
                self.yolo_net = cv2.dnn.readNet(yolo_weights, yolo_config)
                print("YOLO loaded successfully", file=sys.stderr)
            except:
                print("YOLO load failed, using background subtraction", file=sys.stderr)
    
    def create_tracker(self):
        """Create a new tracker instance based on selected type"""
        if self.tracker_type == 'CSRT':
            return cv2.TrackerCSRT_create()
        elif self.tracker_type == 'KCF':
            return cv2.TrackerKCF_create()
        elif self.tracker_type == 'MOSSE':
            return cv2.TrackerMOSSE_create()
        else:
            return cv2.TrackerCSRT_create()
    
    def detect_objects(self, frame):
        """Detect new objects in frame"""
        detected = []
        
        # Method 1: Background subtraction
        fgmask = self.fgbg.apply(frame)
        
        # Clean up mask
        kernel = np.ones((5,5), np.uint8)
        fgmask = cv2.morphologyEx(fgmask, cv2.MORPH_OPEN, kernel)
        fgmask = cv2.morphologyEx(fgmask, cv2.MORPH_CLOSE, kernel)
        
        # Find contours
        contours, _ = cv2.findContours(fgmask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        
        for contour in contours:
            area = cv2.contourArea(contour)
            if 500 < area < 50000:  # Filter by area
                x, y, w, h = cv2.boundingRect(contour)
                
                # Calculate confidence based on area and shape
                confidence = min(95, int(area / 100))
                
                if confidence > self.confidence_threshold * 100:
                    detected.append({
                        'bbox': (x, y, w, h),
                        'confidence': confidence,
                        'center': (x + w//2, y + h//2)
                    })
        
        # Method 2: YOLO if available (for better detection)
        if self.yolo_net and self.frame_count % 30 == 0:  # Every 30 frames
            blob = cv2.dnn.blobFromImage(frame, 1/255.0, (416, 416), swapRB=True, crop=False)
            self.yolo_net.setInput(blob)
            # Would need to process outputs here
            
        return detected
    
    def add_new_object(self, bbox, confidence):
        """Add a new tracked object"""
        tracker = self.create_tracker()
        tracker.init(self.current_frame, bbox)
        
        self.object_id_counter += 1
        color = self.colors[self.object_id_counter % len(self.colors)]
        
        obj = {
            'id': f"OBJ-{self.object_id_counter:03d}",
            'label': f"Object_{self.object_id_counter}",
            'tracker': tracker,
            'bbox': bbox,
            'confidence': confidence,
            'color': color,
            'history': [],
            'velocity': (0, 0),
            'status': 'tracking',
            'lost_frames': 0
        }
        
        self.trackers.append(tracker)
        self.tracked_objects.append(obj)
        
        return obj
    
    def update_trackers(self):
        """Update all active trackers"""
        updated_objects = []
        new_trackers = []
        new_objects = []
        
        for i, (tracker, obj) in enumerate(zip(self.trackers, self.tracked_objects)):
            success, bbox = tracker.update(self.current_frame)
            
            if success:
                x, y, w, h = [int(v) for v in bbox]
                center_x = x + w // 2
                center_y = y + h // 2
                
                # Calculate velocity (moving average)
                if len(obj['history']) > 0:
                    prev_center = obj['history'][-1]['center']
                    vx = center_x - prev_center[0]
                    vy = center_y - prev_center[1]
                    obj['velocity'] = (vx, vy)
                
                # Store history
                obj['history'].append({
                    'center': (center_x, center_y),
                    'timestamp': datetime.now().isoformat()
                })
                
                # Keep last 40 positions
                if len(obj['history']) > 40:
                    obj['history'].pop(0)
                
                # Update object data
                obj['bbox'] = (x, y, w, h)
                obj['center'] = (center_x, center_y)
                obj['confidence'] = min(99, obj['confidence'] + 1)
                obj['lost_frames'] = 0
                
                # Update status
                speed = np.hypot(obj['velocity'][0], obj['velocity'][1])
                if speed < 0.5:
                    obj['status'] = 'stationary'
                else:
                    obj['status'] = 'tracking'
                
                new_trackers.append(tracker)
                new_objects.append(obj)
                
                updated_objects.append({
                    'id': obj['id'],
                    'label': obj['label'],
                    'x': center_x,
                    'y': center_y,
                    'vx': obj['velocity'][0],
                    'vy': obj['velocity'][1],
                    'confidence': obj['confidence'],
                    'color': f"#{obj['color'][2]:02x}{obj['color'][1]:02x}{obj['color'][0]:02x}",
                    'status': obj['status']
                })
            else:
                obj['lost_frames'] += 1
                obj['confidence'] = max(50, obj['confidence'] - 5)
                
                if obj['lost_frames'] > 30:
                    # Object lost permanently
                    print(f"Lost track of {obj['id']}", file=sys.stderr)
                else:
                    # Keep but mark as uncertain
                    obj['status'] = 'uncertain'
                    new_trackers.append(tracker)
                    new_objects.append(obj)
        
        self.trackers = new_trackers
        self.tracked_objects = new_objects
        
        return updated_objects
    
    def run(self):
        """Main tracking loop"""
        detection_interval = 15  # Detect new objects every N frames
        
        while self.running:
            ret, self.current_frame = self.cap.read()
            if not ret:
                print("End of video stream", file=sys.stderr)
                break
            
            self.frame_count += 1
            
            # Update existing trackers
            tracked = self.update_trackers()
            
            # Periodic new object detection
            if self.frame_count % detection_interval == 0:
                detected = self.detect_objects(self.current_frame)
                
                # Match with existing trackers
                for det in detected:
                    matched = False
                    for obj in self.tracked_objects:
                        # Check proximity
                        dx = det['center'][0] - obj['center'][0]
                        dy = det['center'][1] - obj['center'][1]
                        if np.hypot(dx, dy) < 50:
                            matched = True
                            break
                    
                    if not matched:
                        self.add_new_object(det['bbox'], det['confidence'])
            
            # Prepare output
            output = {
                'type': 'frame',
                'timestamp': datetime.now().isoformat(),
                'frame_number': self.frame_count,
                'objects': tracked,
                'stats': {
                    'frame_rate': self.target_fps,
                    'objects_tracked': len(self.tracked_objects),
                    'avg_confidence': sum(o['confidence'] for o in self.tracked_objects) / max(1, len(self.tracked_objects)),
                    'lost_tracks': sum(1 for o in self.tracked_objects if o['status'] == 'uncertain')
                }
            }
            
            # Send to Node.js backend
            print(json.dumps(output))
            sys.stdout.flush()
        
        self.cleanup()
    
    def signal_handler(self, signum, frame):
        """Handle shutdown signals"""
        print(f"Received signal {signum}, shutting down...", file=sys.stderr)
        self.running = False
    
    def cleanup(self):
        """Clean up resources"""
        if hasattr(self, 'cap'):
            self.cap.release()
        cv2.destroyAllWindows()
        print("Tracker cleanup complete", file=sys.stderr)

def main():
    parser = argparse.ArgumentParser(description='OpenCV Object Tracker')
    parser.add_argument('--session', required=True, help='Session ID')
    parser.add_argument('--source', default='camera', choices=['camera', 'video', 'simulated'])
    parser.add_argument('--path', default='0', help='Source path or camera index')
    parser.add_argument('--tracker', default='CSRT', choices=['CSRT', 'KCF', 'MOSSE'])
    parser.add_argument('--fps', type=int, default=30, help='Target FPS')
    parser.add_argument('--confidence', type=float, default=0.5, help='Confidence threshold')
    
    args = parser.parse_args()
    
    try:
        tracker = OpenCVObjectTracker(
            session_id=args.session,
            source_type=args.source,
            source_path=args.path,
            tracker_type=args.tracker,
            fps=args.fps,
            confidence_threshold=args.confidence
        )
        tracker.run()
    except Exception as e:
        error_output = {
            'type': 'error',
            'error': str(e),
            'traceback': traceback.format_exc()
        }
        print(json.dumps(error_output), file=sys.stderr)
        sys.exit(1)

if __name__ == '__main__':
    main()