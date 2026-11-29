# OmniCam Live - Multi-Camera Surveillance & Streaming Platform

A real-time, multi-camera surveillance and streaming platform built with **Node.js**, **Socket.io**, and **WebRTC**.

The project is structured into **`frontend/`** and **`backend/`** folders for easy independent cloud deployment (e.g., Frontend on Vercel/Netlify, Backend on Render/Railway) or single-service deployment.

---

## 📁 Project Structure

```
CameraStreamingSite/
├── backend/                       # Node.js Streaming & Signaling Backend
│   ├── server.js                  # Express + Socket.io server (WebRTC + WebSocket relay)
│   ├── package.json               # Backend dependencies
│   └── .env.example               # Backend environment variables
│
├── frontend/                      # Standalone Client Dashboard (HTML/CSS/JS)
│   ├── index.html                 # Surveillance UI (Single Camera Stage + Selector Strip)
│   ├── style.css                  # CCTV dark security dashboard theme
│   └── app.js                     # Multi-camera capture, WebRTC/WS streaming, recording
│
├── package.json                   # Root convenience runner
└── README.md                      # Deployment & setup documentation
```

---

## 🌐 Cloud Deployment (Zero Private Domains)

This codebase contains **no hardcoded private domain names or local IPs**. It dynamically connects to whichever public domain your cloud provider assigns to your service.

### Option 1: Separate Cloud Deployment (Frontend on Vercel/Netlify + Backend on Render)

#### Step 1: Deploy Backend (Render / Railway)
1. In your [Render Dashboard](https://dashboard.render.com/), click **New +** → **Web Service**.
2. Connect your GitHub repository (`CameraStreamingSite`).
3. Set the following build options:
   - **Root Directory**: `backend`
   - **Environment**: `Node`
   - **Build Command**: `npm install`
   - **Start Command**: `node server.js`
4. Render will generate your public HTTPS backend URL (e.g. `https://omnicam-backend.onrender.com`).

#### Step 2: Deploy Frontend (Vercel / Netlify / Cloudflare Pages)
1. On [Vercel](https://vercel.com/) or [Netlify](https://netlify.com/), click **Add New Project** and connect your repository.
2. Set the **Root Directory** to `frontend`.
3. Deploy! You will receive your public HTTPS frontend URL (e.g. `https://omnicam.vercel.app`).
4. Open your live frontend, click **⚙️ Settings**, and enter your Render backend URL (e.g. `https://omnicam-backend.onrender.com`).

---

### Option 2: Unified 1-Click Deployment (Render / Railway)

If you prefer deploying both frontend and backend as a single service:
1. In [Render](https://render.com/), create a **Web Service** connected to the root of the repository.
2. Settings:
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
3. Render automatically starts the backend, which serves the `frontend/` directory statically on the same public domain.

---

## 💻 Local Development

1. **Install backend dependencies**:
   ```bash
   cd backend
   npm install
   ```

2. **Start the server**:
   ```bash
   npm start
   ```

3. **Open the application**:
   Open [http://localhost:3000](http://localhost:3000) in your browser.

---

## 📹 How to Use

1. **Broadcaster (Camera Node)**:
   - On the device connected to USB webcams, open your deployed website.
   - Click **"Broadcast Camera Feeds (Source Node)"**.
   - Grant browser camera permissions.
   - Click **"Stream Selected Camera"** or **"Stream ALL Detected Cameras"**.
2. **Viewer (Monitor Dashboard)**:
   - On any phone, tablet, or PC, open the website.
   - The primary active camera is displayed on the main stage.
   - Click any camera from the **Available Cameras Strip** at the top to switch feeds.
   - Click **📸 Snapshot** to download watermarked photos.
   - Click **🔴 Record** to capture and download `.webm` surveillance footage.
