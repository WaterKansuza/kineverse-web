/**
 * Three.js 3D Dragon Bridge Progressive Lab:
 * - Tầng 1 (0ms): Load địa hình phòng Lab & bàn thí nghiệm + khung Ghost gợi ý.
 * - Tầng 2 (async): Load cụm Cầu (4 nhịp mặt cầu + 4 trụ cầu).
 * - Tầng 3 (async): Load cụm Rồng (Đầu Rồng, Thân Rồng, Đuôi Rồng).
 * Hỗ trợ đầy đủ 3 nguồn điều khiển: Chuột/Phím, Camera AI (con trỏ tay 2D/3D), và Glove ESP32.
 */

import * as THREE from "https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js";
import { OrbitControls } from "https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/controls/OrbitControls.js";

const PIECE_SPECS = [
  {
    id: "pillars",
    stage: "bridge",
    label: "Trụ cầu (4 trụ)",
    size: [2.8, 0.75, 0.9],
    target: [0, 0.38, 0],
    start: [-2.4, 0.38, 1.4],
    startRotY: 0.45,
    color: 0x64748b,
  },
  {
    id: "deck_1",
    stage: "bridge",
    label: "Mặt cầu 1",
    size: [1.45, 0.18, 1.05],
    target: [-0.85, 0.84, 0],
    start: [-2.1, 0.1, -1.35],
    startRotY: -0.3,
    color: 0x94a3b8,
  },
  {
    id: "deck_2",
    stage: "bridge",
    label: "Mặt cầu 2",
    size: [1.45, 0.18, 1.05],
    target: [0.85, 0.84, 0],
    start: [2.1, 0.1, -1.25],
    startRotY: 0.35,
    color: 0x94a3b8,
  },
  {
    id: "dragon_body",
    stage: "dragon",
    label: "Thân Rồng",
    size: [1.55, 0.58, 0.42],
    target: [0, 1.24, 0],
    start: [0.1, 0.3, 1.55],
    startRotY: -0.4,
    color: 0xf59e0b,
  },
  {
    id: "dragon_head",
    stage: "dragon",
    label: "Đầu Rồng",
    size: [0.75, 0.68, 0.48],
    target: [-1.15, 1.38, 0],
    start: [-2.3, 0.35, -0.15],
    startRotY: 0.55,
    color: 0xfbbf24,
  },
  {
    id: "dragon_tail",
    stage: "dragon",
    label: "Đuôi Rồng",
    size: [0.8, 0.5, 0.36],
    target: [1.15, 1.28, 0],
    start: [2.35, 0.28, 0.95],
    startRotY: -0.5,
    color: 0xd97706,
  },
];

export class DragonScene3D {
  constructor(containerEl, { onStageStatus, onProgress, onSelectInfo }) {
    this.container = containerEl;
    this.onStageStatus = onStageStatus;
    this.onProgress = onProgress;
    this.onSelectInfo = onSelectInfo;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x090f1c);
    this.scene.fog = new THREE.FogExp2(0x090f1c, 0.045);

    const w = containerEl.clientWidth || 800;
    const h = containerEl.clientHeight || 520;
    this.camera = new THREE.PerspectiveCamera(48, w / h, 0.1, 80);
    this.camera.position.set(0, 3.6, 6.2);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    this.renderer.setSize(w, h);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    containerEl.appendChild(this.renderer.domElement);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.target.set(0, 0.8, 0);
    this.controls.maxPolarAngle = Math.PI * 0.48;
    this.controls.minDistance = 2.5;
    this.controls.maxDistance = 14;

    this.raycaster = new THREE.Raycaster();
    this.dragPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    this.pieces = [];
    this.selected = null;
    this.held = null;
    this.toolMode = "MOVE"; // MOVE | ROTATE | SCALE
    this.controlSource = "mouse";
    this.pointerNorm = { x: 0.5, y: 0.5 };
    this.keys = new Set();
    this.mouseDrag = false;
    this.lastMouse = { x: 0, y: 0 };

    this._buildLabEnvironment();
    this._bindMouseEvents();
    this._onResize = () => this._resize();
    window.addEventListener("resize", this._onResize);

    this.disposed = false;
    this._animate();
    this._startProgressiveLoad();
  }

  _buildLabEnvironment() {
    const ambient = new THREE.AmbientLight(0xdbeafe, 0.65);
    this.scene.add(ambient);

    const dirLight = new THREE.DirectionalLight(0xffffff, 1.35);
    dirLight.position.set(4.5, 8.5, 5.5);
    dirLight.castShadow = true;
    dirLight.shadow.mapSize.set(1024, 1024);
    this.scene.add(dirLight);

    const rimLight = new THREE.PointLight(0x38bdf8, 1.2, 16);
    rimLight.position.set(-4, 4, -3);
    this.scene.add(rimLight);

    // Sàn phòng Lab
    const grid = new THREE.GridHelper(18, 24, 0x1e3a5f, 0x111d33);
    grid.position.y = -0.85;
    this.scene.add(grid);

    // Bàn thí nghiệm trung tâm (mặt bàn ở y = 0)
    const tableTop = new THREE.Mesh(
      new THREE.BoxGeometry(6.8, 0.16, 4.2),
      new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.55, metalness: 0.25 })
    );
    tableTop.position.set(0, -0.08, 0);
    tableTop.receiveShadow = true;
    this.scene.add(tableTop);

    const legGeo = new THREE.BoxGeometry(0.16, 0.75, 0.16);
    const legMat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.5, roughness: 0.4 });
    for (const lx of [-3.1, 3.1]) {
      for (const lz of [-1.8, 1.8]) {
        const leg = new THREE.Mesh(legGeo, legMat);
        leg.position.set(lx, -0.47, lz);
        this.scene.add(leg);
      }
    }

    // Vùng Ghost định hướng lắp ghép trên bàn
    this.ghostGroup = new THREE.Group();
    const ghostMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      wireframe: true,
      transparent: true,
      opacity: 0.22,
    });
    for (const spec of PIECE_SPECS) {
      const g = new THREE.Mesh(new THREE.BoxGeometry(...spec.size), ghostMat);
      g.position.set(...spec.target);
      this.ghostGroup.add(g);
    }
    this.scene.add(this.ghostGroup);

    this.onStageStatus?.({ id: "environment", label: "Địa hình Lab", status: "ready", progress: 100 });
  }

  async _startProgressiveLoad() {
    let stages = [
      { id: "bridge", label: "Cụm Cầu (Trụ & Mặt cầu)", delayMs: 450 },
      { id: "dragon", label: "Cụm Rồng (Đầu, Thân, Đuôi)", delayMs: 700 },
    ];
    try {
      const res = await fetch("./api/models");
      if (res.ok) {
        const data = await res.json();
        const model = data?.models?.[0];
        if (model?.stages?.length) {
          const remote = model.stages.filter((s) => s.id !== "environment");
          if (remote.length) {
            stages = remote.map((s, idx) => ({ id: s.id, label: s.name, delayMs: 450 + idx * 250 }));
          }
        }
      }
    } catch {}

    for (const st of stages) {
      if (this.disposed) return;
      await this._loadStageWithProgress(st.id, st.label, st.delayMs);
    }
  }

  async _loadStageWithProgress(stageId, label, durationMs) {
    this.onStageStatus?.({ id: stageId, label, status: "loading", progress: 0 });
    const steps = 10;
    for (let i = 1; i <= steps; i++) {
      if (this.disposed) return;
      await new Promise((r) => setTimeout(r, durationMs / steps));
      this.onStageStatus?.({ id: stageId, label, status: "loading", progress: Math.round((i / steps) * 100) });
    }
    for (const spec of PIECE_SPECS.filter((p) => p.stage === stageId)) {
      this._spawnPiece(spec);
    }
    this.onStageStatus?.({ id: stageId, label, status: "ready", progress: 100 });
    this._emitProgress();
  }

  async reloadProgressive() {
    for (const p of this.pieces) this.scene.remove(p.mesh);
    this.pieces = [];
    this.selected = null;
    this.held = null;
    this._emitProgress();
    await this._startProgressiveLoad();
  }

  _spawnPiece(spec) {
    const mesh = this._createStylizedMesh(spec);
    mesh.position.set(spec.start[0], spec.start[1] + 0.6, spec.start[2]);
    mesh.rotation.y = spec.startRotY;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.scene.add(mesh);

    const entry = {
      spec,
      mesh,
      snapped: false,
      dropTargetY: spec.start[1],
    };
    mesh.userData.pieceEntry = entry;
    this.pieces.push(entry);
  }

  _createStylizedMesh(spec) {
    const group = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({
      color: spec.color,
      roughness: 0.35,
      metalness: 0.35,
    });

    if (spec.id === "pillars") {
      for (const px of [-1.05, -0.35, 0.35, 1.05]) {
        const col = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.18, 0.72, 16), mat);
        col.position.set(px, 0, 0);
        col.castShadow = true;
        group.add(col);
      }
      const beam = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.12, 0.55), mat);
      beam.position.y = 0.32;
      group.add(beam);
    } else if (spec.id === "dragon_head") {
      const snout = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.42, 0.44), mat);
      const crest = new THREE.Mesh(new THREE.ConeGeometry(0.18, 0.45, 5), mat);
      crest.position.set(0.1, 0.3, 0);
      crest.rotation.z = -0.5;
      group.add(snout, crest);
    } else if (spec.id === "dragon_body") {
      for (let i = -2; i <= 2; i++) {
        const seg = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.32 + (i % 2 === 0 ? 0.16 : 0), 0.36), mat);
        seg.position.set(i * 0.28, Math.sin(i * 0.9) * 0.12, 0);
        group.add(seg);
      }
    } else if (spec.id === "dragon_tail") {
      const tail = new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.85, 6), mat);
      tail.rotation.z = -Math.PI / 2.3;
      group.add(tail);
    } else {
      const deck = new THREE.Mesh(new THREE.BoxGeometry(...spec.size), mat);
      const railMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.5, roughness: 0.3 });
      const r1 = new THREE.Mesh(new THREE.BoxGeometry(spec.size[0], 0.08, 0.05), railMat);
      r1.position.set(0, 0.12, spec.size[2] * 0.46);
      const r2 = r1.clone();
      r2.position.z = -spec.size[2] * 0.46;
      group.add(deck, r1, r2);
    }

    // Hitbox vô hình giúp raycast chọn dễ dàng
    const hitbox = new THREE.Mesh(
      new THREE.BoxGeometry(...spec.size),
      new THREE.MeshBasicMaterial({ visible: false })
    );
    group.add(hitbox);
    return group;
  }

  setControlSource(src) {
    this.controlSource = src;
    this.controls.enabled = src === "mouse";
    if (src !== "mouse" && this.held) {
      this._releaseHeld();
    }
  }

  setToolMode(mode) {
    this.toolMode = mode;
    this.onSelectInfo?.({
      selected: this.selected?.spec.label || null,
      toolMode: this.toolMode,
      snapped: this.pieces.filter((p) => p.snapped).length,
      total: PIECE_SPECS.length,
    });
  }

  cycleToolMode() {
    const order = ["MOVE", "ROTATE", "SCALE"];
    const next = order[(order.indexOf(this.toolMode) + 1) % order.length];
    this.setToolMode(next);
    return next;
  }

  resetAssembly() {
    this.held = null;
    this.selected = null;
    for (const p of this.pieces) {
      p.snapped = false;
      p.mesh.position.set(...p.spec.start);
      p.mesh.rotation.set(0, p.spec.startRotY, 0);
      p.mesh.scale.set(1, 1, 1);
      this._tintPiece(p, false, false);
    }
    this._emitProgress();
  }

  handleAiCommand(ev) {
    if (ev.position) {
      this.pointerNorm = { x: ev.position.x, y: ev.position.y };
    }
    const act = ev.action;
    if (act === "SELECT") {
      const hit = this._pickAtNorm(this.pointerNorm.x, this.pointerNorm.y);
      this._selectPiece(hit);
    } else if (act === "GRAB") {
      const hit = this._pickAtNorm(this.pointerNorm.x, this.pointerNorm.y) || this.selected;
      if (hit && !hit.snapped) {
        this._selectPiece(hit);
        this.held = hit;
        this._tintPiece(hit, true, true);
      }
    } else if (act === "MOVE") {
      if (this.toolMode === "ROTATE" && (this.held || this.selected)) {
        const target = this.held || this.selected;
        target.mesh.rotation.y += (ev.dx || 0) * 0.015;
        target.mesh.rotation.x += (ev.dy || 0) * 0.01;
      } else if (this.toolMode === "SCALE" && (this.held || this.selected)) {
        const target = this.held || this.selected;
        const f = Math.max(0.5, Math.min(1.8, target.mesh.scale.x - (ev.dy || 0) * 0.004));
        target.mesh.scale.setScalar(f);
      } else if (this.held) {
        this._moveEntryToNorm(this.held, this.pointerNorm.x, this.pointerNorm.y);
      }
    } else if (act === "RELEASE") {
      this._releaseHeld();
    } else if (act === "SWITCH_MODE") {
      this.cycleToolMode();
    } else if (act === "MOVE_LEFT" || act === "MOVE_RIGHT") {
      const angle = act === "MOVE_LEFT" ? 0.25 : -0.25;
      this.camera.position.applyAxisAngle(new THREE.Vector3(0, 1, 0), angle);
      this.controls.update();
    } else if (act === "CANCEL") {
      if (this.held) this._releaseHeld();
      this._selectPiece(null);
    } else if (act === "RESET") {
      this.resetAssembly();
    }
  }

  _bindMouseEvents() {
    const dom = this.renderer.domElement;
    const toNorm = (e) => {
      const r = dom.getBoundingClientRect();
      return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
    };

    dom.addEventListener("pointerdown", (e) => {
      if (this.controlSource !== "mouse" || e.button !== 0) return;
      const n = toNorm(e);
      const hit = this._pickAtNorm(n.x, n.y);
      if (hit && !hit.snapped) {
        this._selectPiece(hit);
        this.held = hit;
        this.mouseDrag = true;
        this.lastMouse = { x: e.clientX, y: e.clientY };
        this.controls.enabled = false;
        this._tintPiece(hit, true, true);
      } else {
        this._selectPiece(hit);
      }
    });

    window.addEventListener("pointermove", (e) => {
      if (this.controlSource !== "mouse" || !this.mouseDrag || !this.held) return;
      const dx = e.clientX - this.lastMouse.x;
      const dy = e.clientY - this.lastMouse.y;
      this.lastMouse = { x: e.clientX, y: e.clientY };
      if (e.shiftKey || this.toolMode === "ROTATE") {
        this.held.mesh.rotation.y += dx * 0.012;
        this.held.mesh.rotation.x += dy * 0.008;
      } else {
        const n = toNorm(e);
        this._moveEntryToNorm(this.held, n.x, n.y);
      }
    });

    window.addEventListener("pointerup", () => {
      if (this.mouseDrag) {
        this.mouseDrag = false;
        this._releaseHeld();
        if (this.controlSource === "mouse") this.controls.enabled = true;
      }
    });

    dom.addEventListener(
      "wheel",
      (e) => {
        if (this.controlSource !== "mouse" || !this.held) return;
        e.preventDefault();
        if (e.ctrlKey || this.toolMode === "SCALE") {
          const s = Math.max(0.5, Math.min(1.8, this.held.mesh.scale.x + (e.deltaY < 0 ? 0.06 : -0.06)));
          this.held.mesh.scale.setScalar(s);
        } else {
          this.held.mesh.position.y = Math.max(0.15, Math.min(2.4, this.held.mesh.position.y + (e.deltaY < 0 ? 0.12 : -0.12)));
        }
      },
      { passive: false }
    );

    window.addEventListener("keydown", (e) => {
      if (e.target.tagName === "INPUT") return;
      this.keys.add(e.key.toLowerCase());
      if (e.key.toLowerCase() === "m") this.cycleToolMode();
      if (e.key.toLowerCase() === "r" && !e.shiftKey) this.resetAssembly();
    });
    window.addEventListener("keyup", (e) => this.keys.delete(e.key.toLowerCase()));
  }

  _pickAtNorm(nx, ny) {
    const ndc = new THREE.Vector2(nx * 2 - 1, -(ny * 2 - 1));
    this.raycaster.setFromCamera(ndc, this.camera);
    const meshes = this.pieces.map((p) => p.mesh);
    const hits = this.raycaster.intersectObjects(meshes, true);
    if (!hits.length) return null;
    let obj = hits[0].object;
    while (obj && !obj.userData.pieceEntry) obj = obj.parent;
    return obj ? obj.userData.pieceEntry : null;
  }

  _moveEntryToNorm(entry, nx, ny) {
    const ndc = new THREE.Vector2(nx * 2 - 1, -(ny * 2 - 1));
    this.raycaster.setFromCamera(ndc, this.camera);
    const targetY = entry.spec.target[1];
    this.dragPlane.constant = -targetY;
    const pt = new THREE.Vector3();
    if (this.raycaster.ray.intersectPlane(this.dragPlane, pt)) {
      entry.mesh.position.x = THREE.MathUtils.clamp(pt.x, -3.2, 3.2);
      entry.mesh.position.z = THREE.MathUtils.clamp(pt.z, -2.0, 2.0);
      entry.mesh.position.y = targetY + 0.12;
      this._tryMagneticSnap(entry);
    }
  }

  _tryMagneticSnap(entry) {
    if (entry.snapped) return false;
    const tgt = new THREE.Vector3(...entry.spec.target);
    const dist = entry.mesh.position.distanceTo(tgt);
    if (dist < 0.58) {
      entry.mesh.position.copy(tgt);
      entry.mesh.rotation.set(0, 0, 0);
      entry.mesh.scale.set(1, 1, 1);
      entry.snapped = true;
      if (this.held === entry) this.held = null;
      this._tintPiece(entry, false, false);
      this._emitProgress();
      return true;
    }
    return false;
  }

  _releaseHeld() {
    if (!this.held) return;
    const entry = this.held;
    this.held = null;
    if (!this._tryMagneticSnap(entry)) {
      entry.mesh.position.y = entry.spec.start[1];
      this._tintPiece(entry, this.selected === entry, false);
    }
  }

  _selectPiece(entry) {
    if (this.selected && this.selected !== entry) {
      this._tintPiece(this.selected, false, false);
    }
    this.selected = entry;
    if (entry) this._tintPiece(entry, true, this.held === entry);
    this._emitProgress();
  }

  _tintPiece(entry, isSelected, isHeld) {
    entry.mesh.traverse((child) => {
      if (child.isMesh && child.material && child.material.emissive) {
        child.material.emissive.setHex(isHeld ? 0x7c2d12 : isSelected ? 0x0c4a6e : 0x000000);
      }
    });
  }

  _emitProgress() {
    const snapped = this.pieces.filter((p) => p.snapped).length;
    this.onProgress?.({
      snapped,
      total: PIECE_SPECS.length,
      loaded: this.pieces.length,
      selected: this.selected?.spec.label || null,
      toolMode: this.toolMode,
    });
  }

  _resize() {
    if (!this.container) return;
    const w = this.container.clientWidth || 800;
    const h = this.container.clientHeight || 520;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  _animate() {
    if (this.disposed) return;
    requestAnimationFrame(() => this._animate());

    // Di chuyển nhẹ bằng WASD
    if (this.controlSource === "mouse" && this.keys.size > 0) {
      const fwd = new THREE.Vector3();
      this.camera.getWorldDirection(fwd);
      fwd.y = 0;
      fwd.normalize();
      const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize();
      const speed = 0.06;
      if (this.keys.has("w")) { this.camera.position.addScaledVector(fwd, speed); this.controls.target.addScaledVector(fwd, speed); }
      if (this.keys.has("s")) { this.camera.position.addScaledVector(fwd, -speed); this.controls.target.addScaledVector(fwd, -speed); }
      if (this.keys.has("a")) { this.camera.position.addScaledVector(right, -speed); this.controls.target.addScaledVector(right, -speed); }
      if (this.keys.has("d")) { this.camera.position.addScaledVector(right, speed); this.controls.target.addScaledVector(right, speed); }
    }

    // Hiệu ứng rơi êm khi mảnh vừa tải xong từ Progressive Loader
    for (const p of this.pieces) {
      if (!p.snapped && this.held !== p && p.mesh.position.y > p.dropTargetY + 0.01) {
        p.mesh.position.y = THREE.MathUtils.lerp(p.mesh.position.y, p.dropTargetY, 0.14);
      }
    }

    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    this.disposed = true;
    window.removeEventListener("resize", this._onResize);
    this.renderer.dispose();
  }
}
