# Hand Energy Sphere (Webcam + MediaPipe + Three.js)

Real-time browser app that tracks up to 2 hands from webcam input and drives a high-fidelity GPU particle energy sphere effect.

## Stack
- TypeScript
- Vite
- Three.js (WebGL2 renderer)
- `@mediapipe/hands`
- Unreal bloom postprocessing

## Install and Run
```bash
npm install
npm run dev
```

Open the local URL Vite prints (usually `http://localhost:5173`).

The app does not auto-start the camera. Click `Start Camera` to request permission.
Camera processing runs locally in your browser.

## Controls
- `Start Camera` / `Stop Camera` button
- `Voice: Off/On (V)` button (microphone activity fallback)
- `D`: toggle debug landmark overlay
- `F`: toggle FPS panel

## Gesture Behavior
- `FIST`: recruits particles and forms the energy sphere around palm center
- `OPEN` (fist release): dissolves the sphere with outward impulse then returns to idle drift
- `PINCH`: detected and shown in gesture status
- `TWO_HAND_ACTIVE`: with sphere active, palm distance controls radius smoothly
- If no hands are detected, microphone voice activity can drive sphere pulses around scene center
- Voice speech commands: say `bir/ikki/uch/.../o'n` (or `1..10`) to gather particles into that number shape

## Troubleshooting Camera Permission
- If permission prompt was denied, allow camera in browser site settings and reload.
- If camera is busy, close apps using it (Zoom/Teams/OBS/etc.) and retry.
- If no camera is detected, verify OS-level camera access for your browser.
- Some browsers require HTTPS outside localhost.

## Privacy Note
- Webcam frames are processed locally in the browser.
- No backend upload is used by this project.
- MediaPipe runtime assets are served from `public/mediapipe/hands`.

## Performance Tuning
- **Particle count**: edit `src/app/App.ts` via `particleCount` (mobile defaults to `5000`, desktop `9000`).
- **Detection FPS**: edit `src/app/App.ts` via `HandTracker` option `detectionFps` (render loop remains display-rate).
- **Tracking confidence**: tune in `src/tracking/handTracker.ts` (`minDetectionConfidence`, `minTrackingConfidence`).
- **Bloom intensity**: tune in `src/graphics/postprocessing.ts` (`strength`, `radius`, `threshold`).
- For lower-end devices, reduce both `particleCount` and `detectionFps`.

## Project Structure
```
src/
  main.ts
  app/App.ts
  camera/cameraManager.ts
  tracking/handTracker.ts
  tracking/gestureRecognizer.ts
  tracking/filters.ts
  graphics/sceneManager.ts
  graphics/particleSystem.ts
  graphics/energySphere.ts
  graphics/postprocessing.ts
  utils/math.ts
  utils/mapping.ts
  styles/style.css
  types.ts
```
