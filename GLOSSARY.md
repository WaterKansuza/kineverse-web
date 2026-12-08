# SpaceMotion Web Virtual Lab

The browser-based 3D assembly lab for SpaceMotion, supporting Unity WebGL (primary), Three.js fallback, webcam hand gestures, ESP32 sensor gloves, and bilingual EN/VI voice control.

## Language

**Part**:
An individual assembly element of the Dragon Bridge model, indexed `0..7` in the canonical catalog.
_Avoid_: Piece, item, object, block

**Part Tray**:
The Unity UI drawer listing all **Parts** so a user can place or drag them onto the scene.
_Avoid_: Drawer, palette, sidebar tray

**Control Source**:
The active input channel driving scene manipulation: `mouse`, `camera`, or `glove`.
_Avoid_: Input mode, device mode, channel

**Scene Host**:
The adapter that translates normalized pointer, gesture, tool, and **Voice Session** actions into either Unity WebGL or Three.js scene operations.
_Avoid_: Renderer, 3D backend, canvas bridge

**Lab Controller**:
The DOM-free orchestrator that arbitrates **Control Source** switches, **Voice Session** priority, and telemetry across input adapters and the active **Scene Host**.
_Avoid_: App state, manager, coordinator

**Voice Session**:
The stateful Vietnamese speech-to-action queue that parses utterances into **Part** and viewport commands and executes them sequentially on the **Scene Host**.
_Avoid_: Voice helper, NLU engine

**Gesture Core**:
The 21-landmark hand tracking evaluator (Rust WASM or JS fallback) that outputs smoothed pointers, gesture labels, and edge-triggered actions.
_Avoid_: Hand tracker, WASM wrapper

**Glove Processor**:
The stateful flex-sensor and IMU evaluator that converts raw ESP32 packets into calibrated, debounced gestures and rate-limited swipes.
_Avoid_: Glove driver, serial parser

**Dwell Click**:
Activating a **Part Tray** button by holding a camera hand pointer within its hit slop for the dwell threshold.
_Avoid_: Hover click, auto tap
