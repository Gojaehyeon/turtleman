const { app, BrowserWindow, ipcMain, screen, systemPreferences } = require('electron');
const path = require('path');

let detectorWin = null;
let overlayWin = null;

function createDetectorWindow() {
  detectorWin = new BrowserWindow({
    width: 480,
    height: 360,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'src', 'detector', 'preload.js'),
    },
  });
  detectorWin.loadFile(path.join(__dirname, 'src', 'detector', 'index.html'));

  // Toggle dev visibility with env var
  if (process.env.TURTLE_DEBUG === '1') {
    detectorWin.show();
    detectorWin.webContents.openDevTools({ mode: 'detach' });
  }
}

function createOverlayWindow() {
  const display = screen.getPrimaryDisplay();
  const { width, height } = display.workAreaSize;

  overlayWin = new BrowserWindow({
    x: 0,
    y: 0,
    width,
    height,
    transparent: true,
    frame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    closable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    focusable: false,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'src', 'overlay', 'preload.js'),
    },
  });

  // Always on top above normal windows; "screen-saver" sits over fullscreen apps too.
  overlayWin.setAlwaysOnTop(true, 'screen-saver');
  overlayWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  overlayWin.setIgnoreMouseEvents(true, { forward: true });

  overlayWin.loadFile(path.join(__dirname, 'src', 'overlay', 'index.html'));
  overlayWin.once('ready-to-show', () => overlayWin.show());
}

async function ensureCameraPermission() {
  if (process.platform !== 'darwin') return true;
  const status = systemPreferences.getMediaAccessStatus('camera');
  if (status === 'granted') return true;
  if (status === 'not-determined') {
    return await systemPreferences.askForMediaAccess('camera');
  }
  return false;
}

app.whenReady().then(async () => {
  const ok = await ensureCameraPermission();
  if (!ok) {
    console.warn('[turtleman] camera permission not granted — detector will not function');
  }
  createDetectorWindow();
  createOverlayWindow();
});

ipcMain.on('posture-update', (_event, payload) => {
  if (!overlayWin || overlayWin.isDestroyed()) return;
  overlayWin.webContents.send('posture-update', payload);
});

ipcMain.on('detector-status', (_event, payload) => {
  if (!overlayWin || overlayWin.isDestroyed()) return;
  overlayWin.webContents.send('detector-status', payload);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
