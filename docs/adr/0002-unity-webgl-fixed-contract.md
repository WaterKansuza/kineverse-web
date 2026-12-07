# 0002. Fixed Unity WebGL Binary Contract

The prebuilt `unity-build/Build/SpaceMotion-WebGL-temp.*` binary is treated as a fixed external contract, and all `SendMessage` calls plus synthetic DOM `PointerEvent`/`MouseEvent`/`KeyboardEvent` synthesis are encapsulated inside `UnitySceneHost`.

## Considered Options

- **Modify and rebuild Unity C#**: eliminates synthetic DOM input and `KeyP`/`Q`/`E`/`S` workarounds, but requires synchronized Unity Editor builds across team workflows.
- **Encapsulate inside `UnitySceneHost`**: keeps the current WebGL build working immediately while preventing `SendMessage` calls and canvas input timing hacks from leaking into `app.js`, `VoiceSession`, or `LabController`.

## Consequences

- `UnitySceneHost` owns both `UnityHostBridge` and `createUnityCanvasInput` (`Parts` tray drag, `PlaceAtCentre`, `Q`/`E` rotation, `S`+`+/-` scaling, `X`/`Y`/`Z` axis drags).
- Capture-phase keyboard guards for `<input>`/`<textarea>` remain required in `app.js` before Unity boots because Unity WebGL captures `window` keyboard events globally.
