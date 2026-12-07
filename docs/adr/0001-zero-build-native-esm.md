# 0001. Zero-Build Native Browser ES Modules

`kineverse-web` ships directly as static native ES modules with JSDoc type contracts and Node's built-in `node --test` runner instead of introducing TypeScript or a Vite bundler.

## Considered Options

- **TypeScript + Vite**: stronger compile-time checks, but adds a build step, `node_modules`, and bundler config for Vercel deployment and conflicts with Unity WebGL static asset layout.
- **Native ES modules + JSDoc + `node --test`**: runs unmodified on Vercel and any static HTTP server, while keeping every core module pure enough to unit-test directly in Node.

## Consequences

- Browser imports in `js/` must use explicit `.js` relative paths and zero Node-only built-in imports.
- Three.js browser URL imports stay isolated inside `js/scene-dragon.js` so `ThreeSceneHost` and `LabController` remain testable in Node via dependency injection.
