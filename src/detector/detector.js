// Forward-head posture detector using MediaPipe Pose.
//
// Detection model:
//   MediaPipe Pose returns 3D landmarks. In landmark space, smaller z = closer to camera.
//   For forward-head posture (turtle neck), the ears move forward of the shoulders, so
//   (ear_z - shoulder_z) becomes MORE NEGATIVE relative to a calibrated baseline.
//
// Calibration:
//   First N samples after pose is reliably detected are averaged as the user's neutral.
//
// Trigger:
//   Live "forwardness" exceeds neutral + ENTER_THRESHOLD for ENTER_SUSTAIN_MS  -> turtle in.
//   Live "forwardness" drops below neutral + EXIT_THRESHOLD  for EXIT_SUSTAIN_MS  -> turtle out.

const LANDMARK = {
  LEFT_EAR: 7,
  RIGHT_EAR: 8,
  LEFT_SHOULDER: 11,
  RIGHT_SHOULDER: 12,
};

const CONFIG = {
  CALIBRATION_SAMPLES: 60,         // ~2s at 30fps
  ENTER_THRESHOLD: 0.06,           // how much more forward than baseline before alarming
  EXIT_THRESHOLD: 0.03,            // hysteresis: must drop back below this to clear
  ENTER_SUSTAIN_MS: 400,
  EXIT_SUSTAIN_MS: 300,
  MIN_VISIBILITY: 0.5,
};

const statusEl = document.getElementById('status');
const videoEl = document.getElementById('cam');
const canvasEl = document.getElementById('overlay');
const ctx = canvasEl.getContext('2d');

let calibrationSum = 0;
let calibrationCount = 0;
let baseline = null;             // mean forwardness when sitting straight
let lastForwardness = null;

let postureBad = false;          // current debounced state
let badSince = null;             // timestamp when "bad" condition first appeared
let goodSince = null;            // timestamp when "good" condition first appeared

function setStatus(msg) {
  statusEl.textContent = msg;
  window.turtle.sendStatus({ message: msg, calibrated: baseline !== null });
}

function landmarkOk(lm) {
  return lm && lm.visibility !== undefined && lm.visibility >= CONFIG.MIN_VISIBILITY;
}

function computeForwardness(landmarks) {
  const lEar = landmarks[LANDMARK.LEFT_EAR];
  const rEar = landmarks[LANDMARK.RIGHT_EAR];
  const lSh  = landmarks[LANDMARK.LEFT_SHOULDER];
  const rSh  = landmarks[LANDMARK.RIGHT_SHOULDER];

  // Need at least one ear + one shoulder visible.
  const ears = [lEar, rEar].filter(landmarkOk);
  const shs  = [lSh,  rSh ].filter(landmarkOk);
  if (ears.length === 0 || shs.length === 0) return null;

  const earZ = ears.reduce((s, p) => s + p.z, 0) / ears.length;
  const shZ  = shs.reduce((s, p) => s + p.z, 0) / shs.length;

  // forwardness > 0 means the ears sit closer to the camera than the shoulders,
  // i.e. head pushed forward relative to the torso line.
  return shZ - earZ;
}

function onResults(results) {
  // Draw mirrored preview for the debug window.
  canvasEl.width  = videoEl.videoWidth  || 480;
  canvasEl.height = videoEl.videoHeight || 360;
  ctx.save();
  ctx.clearRect(0, 0, canvasEl.width, canvasEl.height);
  ctx.translate(canvasEl.width, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(results.image, 0, 0, canvasEl.width, canvasEl.height);
  ctx.restore();

  if (!results.poseLandmarks) {
    setStatus('no person detected');
    return;
  }

  const forwardness = computeForwardness(results.poseLandmarks);
  if (forwardness === null) {
    setStatus('ears or shoulders not visible — sit so both shoulders are in frame');
    return;
  }
  lastForwardness = forwardness;

  // Calibration phase: average the first N samples.
  if (baseline === null) {
    calibrationSum += forwardness;
    calibrationCount += 1;
    setStatus(`calibrating… sit up straight (${calibrationCount}/${CONFIG.CALIBRATION_SAMPLES})`);
    if (calibrationCount >= CONFIG.CALIBRATION_SAMPLES) {
      baseline = calibrationSum / calibrationCount;
      setStatus(`calibrated. baseline=${baseline.toFixed(3)}`);
    }
    return;
  }

  const delta = forwardness - baseline;
  const now = performance.now();

  if (!postureBad) {
    if (delta > CONFIG.ENTER_THRESHOLD) {
      if (badSince === null) badSince = now;
      if (now - badSince >= CONFIG.ENTER_SUSTAIN_MS) {
        postureBad = true;
        goodSince = null;
        window.turtle.sendPosture({ bad: true, delta, baseline });
      }
    } else {
      badSince = null;
    }
  } else {
    if (delta < CONFIG.EXIT_THRESHOLD) {
      if (goodSince === null) goodSince = now;
      if (now - goodSince >= CONFIG.EXIT_SUSTAIN_MS) {
        postureBad = false;
        badSince = null;
        window.turtle.sendPosture({ bad: false, delta, baseline });
      }
    } else {
      goodSince = null;
    }
  }

  setStatus(
    `live=${forwardness.toFixed(3)}  Δ=${delta.toFixed(3)}  ${postureBad ? '🐢 TURTLE' : 'ok'}`
  );
}

async function main() {
  if (typeof Pose === 'undefined') {
    setStatus('failed to load MediaPipe Pose (check internet for first run)');
    return;
  }

  const pose = new Pose({
    locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/pose@0.5.1675469404/${file}`,
  });
  pose.setOptions({
    modelComplexity: 1,
    smoothLandmarks: true,
    enableSegmentation: false,
    minDetectionConfidence: 0.6,
    minTrackingConfidence: 0.6,
  });
  pose.onResults(onResults);

  setStatus('requesting camera…');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { width: 640, height: 480, facingMode: 'user' },
      audio: false,
    });
  } catch (err) {
    setStatus(`camera error: ${err.message}`);
    return;
  }
  videoEl.srcObject = stream;
  await new Promise((res) => (videoEl.onloadedmetadata = res));
  await videoEl.play();

  setStatus('camera ready — starting pose tracking');

  // Manual pump loop; avoids needing @mediapipe/camera_utils to be loaded.
  const tick = async () => {
    if (videoEl.readyState >= 2) {
      await pose.send({ image: videoEl });
    }
    requestAnimationFrame(tick);
  };
  tick();
}

main().catch((err) => setStatus(`fatal: ${err.message}`));
