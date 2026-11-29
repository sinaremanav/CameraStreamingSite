# OmniCam Live - Multi-Camera Surveillance & WebRTC Streaming Platform

A real-time, low-latency multi-camera surveillance and streaming web application built with **Node.js**, **Express**, **Socket.io**, and **WebRTC**.

Turn any laptop, PC with USB webcams, or Raspberry Pi into a live broadcast node, and monitor all your camera feeds remotely from any browser on phone, tablet, or desktop with instant footage recording and snapshots.

---

## ✨ Features

- **Multi-Camera USB Detection**: Automatically discovers all video inputs (USB webcams, integrated laptop cameras, external capture cards, virtual cameras) via `navigator.mediaDevices.enumerateDevices()`.
- **Stream All Cameras Simultaneously**: One-click broadcast for all plugged-in USB cameras at once.
- **Ultra-Low Latency (< 1s)**: Streams audio and video in real time using WebRTC with public Google STUN fallback (`stun:stun.l.google.com:19302`).
- **Remote Monitor Dashboard**:
  - Auto-responsive grid layout (Auto, 1x1 Focus, 2x2 CCTV Grid).
  - High-res **Snapshot** capture with automated CCTV timestamp watermark.
  - Live **Footage Recording** using `MediaRecorder` API — saves directly to `.webm` video files on your computer.
  - Fullscreen support per camera.
- **PIN / Password Protection**: Rooms are secured with access passwords to prevent unauthorized access.
- **Cloud-Ready**: Ready for 1-click deployment on **Render**, **Railway**, or any VPS.

---

## 🛠️ Architecture

```
[ Client Device with USB Webcams ]
             │
             │ (1) Browser opens deployed HTTPS site & grants camera access
             │ (2) WebRTC audio/video tracks generated (getUserMedia)
             ▼
[ Cloud Signaling Server (Node.js + Socket.io) ] ── Render / Railway
             ▲
             │ (3) Relays WebRTC Offer/Answer/ICE Candidates
             │
[ Remote Monitor / Viewer (Phone, Laptop, etc.) ]
             │
             └── Watches live feed, captures snapshots, records footage
```

> **Important Note on Cloud Deployment & HTTPS**:
> Browsers enforce security: `navigator.mediaDevices.getUserMedia` **only works over `localhost` or secure `HTTPS`**.
> When deployed to cloud providers like Render or Railway, you automatically receive a free SSL/HTTPS certificate (`https://your-app.onrender.com`), allowing USB cameras to broadcast from anywhere.

---

## 🚀 Quick Start (Local Run)

1. **Clone or navigate into the folder**:
   ```bash
   cd CameraStreamingSite
   ```

2. **Install dependencies**:
   ```bash
   npm install
   ```

3. **Start the server**:
   ```bash
   npm start
   ```

4. **Open in browser**:
   Navigate to [http://localhost:3000](http://localhost:3000)

---

## 📦 How to Push to GitHub

1. Create a new repository on [GitHub](https://github.com/new) (e.g. `camera-streaming-site`).
2. In your project terminal, initialize Git and push:
   ```bash
   git init
   git add .
   git commit -m "feat: Initial commit for multi-camera WebRTC streaming site"
   git branch -M main
   git remote add origin https://github.com/<YOUR_GITHUB_USERNAME>/camera-streaming-site.git
   git push -u origin main
   ```

---

## 🌐 Deploying to the Cloud for Free (Render / Railway)

### Option A: Render (Recommended - Free)
1. Sign up / Log in to [Render](https://render.com/).
2. Click **New +** > **Web Service**.
3. Connect your GitHub repository (`camera-streaming-site`).
4. Configure:
   - **Environment**: `Node`
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
5. Under **Environment Variables**, you can optionally set:
   - `ROOM_PASSWORD`: `your_secure_password`
6. Click **Deploy Web Service**. You will get a live public HTTPS URL!

### Option B: Railway
1. Log in to [Railway](https://railway.app/).
2. Click **New Project** > **Deploy from GitHub repo**.
3. Select `camera-streaming-site`. Railway automatically detects Node.js and starts it with HTTPS.

---

## 📹 How to Use

### 1. Broadcast USB Cameras (The Stream Source)
1. On the PC/device connected to your USB camera(s), open your deployed site (e.g. `https://your-app.onrender.com`).
2. Click **"Broadcast Camera Feeds (Source Node)"**.
3. Allow the browser camera/microphone permission prompt.
4. Select a specific USB camera and click **"Stream Selected Camera"**, or click **"Stream ALL Detected Cameras"**.
5. The device is now live and broadcasting into your room!

### 2. View & Access Footage (From anywhere in the world)
1. On your phone, tablet, or another computer, open the same site.
2. Under **"Monitor Dashboard (Viewer)"**, you will immediately see all live camera feeds.
3. Click **📸 Snapshot** to download a stamped picture.
4. Click **🔴 Record** to capture high-definition footage, and click again to save the video file directly to your device.
