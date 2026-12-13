/**
 * Three.js 3D Dragon Bridge Progressive Lab:
 * - Tầng 1 (0ms): Load địa hình phòng Lab & bàn thí nghiệm + khung Ghost gợi ý.
 * - Tầng 2 (async): Load cụm Cầu (4 nhịp mặt cầu + 4 trụ cầu).
 * - Tầng 3 (async): Load cụm Rồng (Đầu Rồng, Thân Rồng, Đuôi Rồng).
 * Hỗ trợ đầy đủ 3 nguồn điều khiển: Chuột/Phím, Camera AI (con trỏ tay 2D/3D), và Glove ESP32.
 */

import * as THREE from "https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js";
import { OrbitControls } from "https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/controls/OrbitControls.js";
import { smoothDamp1D } from "./motion-smoother.js";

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
  constructor(containerEl, { onStageStatus, onProgress, onSelectInfo, theme = "light", environment = "lab" }) {
    this.container = containerEl;
    this.onStageStatus = onStageStatus;
    this.onProgress = onProgress;
    this.onSelectInfo = onSelectInfo;
    this.theme = theme === "dark" ? "dark" : "light";
    this.environment = ["lab", "river", "studio"].includes(environment) ? environment : "lab";
    this.paused = false;
    this._rafId = null;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xedeae2);
    this.scene.fog = new THREE.FogExp2(0xedeae2, 0.042);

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
    this._dragTargetPos = null;
    this._dragVel = { x: 0, z: 0 };
    this._grabOffsetXZ = { x: 0, z: 0 };
    this._lastAnimMs = performance.now();

    this._envGroup = new THREE.Group();
    this.scene.add(this._envGroup);
    this._waterMesh = null;
    this._waterBaseZ = null;
    this._lampMat = null;
    this._studioSpot = null;
    this._envRefs = {};

    this._buildLabEnvironment();
    this.setEnvironment(this.environment);
    this._bindMouseEvents();
    this._onResize = () => {
      if (!this.paused && !this.disposed) this._resize();
    };
    window.addEventListener("resize", this._onResize);

    this.disposed = false;
    this._animate();
    this._startProgressiveLoad();
  }

  _buildLabEnvironment() {
    this._ambientLight = new THREE.AmbientLight(0xfffdf8, 0.9);
    this.scene.add(this._ambientLight);

    this._dirLight = new THREE.DirectionalLight(0xffffff, 1.35);
    this._dirLight.position.set(4.5, 8.5, 5.5);
    this._dirLight.castShadow = true;
    this._dirLight.shadow.mapSize.set(1024, 1024);
    this.scene.add(this._dirLight);

    this._rimLight = new THREE.PointLight(0x1d4ed8, 0.65, 16);
    this._rimLight.position.set(-4, 4, -3);
    this.scene.add(this._rimLight);

    // Vùng Ghost định hướng lắp ghép trên bàn
    this.ghostGroup = new THREE.Group();
    this._ghostMat = new THREE.MeshBasicMaterial({
      color: 0x1d4ed8,
      wireframe: true,
      transparent: true,
      opacity: 0.28,
    });
    for (const spec of PIECE_SPECS) {
      const g = new THREE.Mesh(new THREE.BoxGeometry(...spec.size), this._ghostMat);
      g.position.set(...spec.target);
      this.ghostGroup.add(g);
    }
    this.scene.add(this.ghostGroup);

    this.onStageStatus?.({ id: "environment", label: "Địa hình Lab", status: "ready", progress: 100 });
  }

  _clearEnvGroup() {
    this._waterMesh = null;
    this._waterBaseZ = null;
    this._lampMat = null;
    if (this._studioSpot) {
      this.scene.remove(this._studioSpot.target);
      this.scene.remove(this._studioSpot);
      this._studioSpot = null;
    }
    this._envRefs = {};
    while (this._envGroup.children.length > 0) {
      const child = this._envGroup.children.pop();
      child?.traverse?.((obj) => {
        obj.geometry?.dispose?.();
        if (Array.isArray(obj.material)) obj.material.forEach((m) => m?.dispose?.());
        else obj.material?.dispose?.();
      });
    }
  }

  _rebuildEnvironment() {
    this._clearEnvGroup();

    if (this.environment === "river") {
      const riverBedMat = new THREE.MeshStandardMaterial({ color: 0x162436, roughness: 0.95 });
      const riverBed = new THREE.Mesh(new THREE.PlaneGeometry(36, 26), riverBedMat);
      riverBed.rotation.x = -Math.PI / 2;
      riverBed.position.y = -0.62;
      this._envGroup.add(riverBed);

      const waterGeo = new THREE.PlaneGeometry(30, 22, 28, 20);
      const posAttr = waterGeo.attributes.position;
      this._waterBaseZ = new Float32Array(posAttr.count);
      for (let i = 0; i < posAttr.count; i++) {
        this._waterBaseZ[i] = posAttr.getZ(i);
      }
      const waterMat = new THREE.MeshStandardMaterial({
        color: 0x1f5c85,
        roughness: 0.22,
        metalness: 0.45,
        transparent: true,
        opacity: 0.9,
      });
      this._waterMesh = new THREE.Mesh(waterGeo, waterMat);
      this._waterMesh.rotation.x = -Math.PI / 2;
      this._waterMesh.position.y = -0.24;
      this._waterMesh.receiveShadow = true;
      this._envGroup.add(this._waterMesh);

      const concreteMat = new THREE.MeshStandardMaterial({ color: 0xc2bdb0, roughness: 0.78, metalness: 0.08 });
      const roadMat = new THREE.MeshStandardMaterial({ color: 0x3b4048, roughness: 0.85, metalness: 0.06 });
      const stripeMat = new THREE.MeshBasicMaterial({ color: 0xe2e8f0 });
      const railMat = new THREE.MeshStandardMaterial({ color: 0x717882, metalness: 0.55, roughness: 0.35 });
      const poleMat = new THREE.MeshStandardMaterial({ color: 0x4b5563, metalness: 0.6, roughness: 0.35 });
      this._lampMat = new THREE.MeshStandardMaterial({
        color: 0xfef3c7,
        emissive: 0xf59e0b,
        emissiveIntensity: 0.15,
        roughness: 0.2,
      });

      // Bệ trung tâm nhẹ tại cao độ y = 0 hỗ trợ chi tiết chưa ghép
      const apronMat = new THREE.MeshStandardMaterial({
        color: 0x94a3b8,
        roughness: 0.65,
        metalness: 0.15,
        transparent: true,
        opacity: 0.48,
      });
      const apron = new THREE.Mesh(new THREE.BoxGeometry(5.8, 0.06, 3.6), apronMat);
      apron.position.set(0, -0.03, 0);
      apron.receiveShadow = true;
      this._envGroup.add(apron);

      // 2 bờ kè sông Hàn + đường dẫn + lan can + đèn bờ
      for (const side of [-1, 1]) {
        const bank = new THREE.Mesh(new THREE.BoxGeometry(5.6, 0.7, 14), concreteMat);
        bank.position.set(side * 5.7, -0.35, 0);
        bank.receiveShadow = true;
        this._envGroup.add(bank);

        const road = new THREE.Mesh(new THREE.BoxGeometry(5.2, 0.04, 2.2), roadMat);
        road.position.set(side * 5.7, 0.02, 0);
        road.receiveShadow = true;
        this._envGroup.add(road);

        for (let sx = -1.6; sx <= 1.6; sx += 1.1) {
          const dash = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.01, 0.09), stripeMat);
          dash.position.set(side * 5.7 + sx, 0.045, 0);
          this._envGroup.add(dash);
        }

        const wallRail = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.22, 13.8), railMat);
        wallRail.position.set(side * 2.95, 0.11, 0);
        this._envGroup.add(wallRail);

        for (const lz of [-4.5, -1.8, 1.8, 4.5]) {
          const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.05, 0.9, 8), poleMat);
          pole.position.set(side * 3.15, 0.45, lz);
          const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.09, 10, 10), this._lampMat);
          bulb.position.set(side * 3.15, 0.94, lz);
          this._envGroup.add(pole, bulb);
        }
      }

      // Skyline Đà Nẵng phía xa
      const skyMat = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.75, metalness: 0.15 });
      const towerSpecs = [
        [-8.2, 2.6, -9.2, 1.2, 1.0],
        [-6.1, 3.8, -9.6, 1.1, 1.1],
        [-3.9, 2.2, -10.1, 1.4, 1.0],
        [-1.6, 4.4, -10.5, 1.15, 1.15],
        [0.9, 3.1, -9.8, 1.3, 1.0],
        [3.3, 4.9, -10.4, 1.1, 1.1],
        [5.8, 2.7, -9.5, 1.35, 1.0],
        [8.1, 3.5, -9.3, 1.2, 1.0],
      ];
      for (const [tx, th, tz, tw, td] of towerSpecs) {
        const b = new THREE.Mesh(new THREE.BoxGeometry(tw, th, td), skyMat);
        b.position.set(tx, th / 2 - 0.55, tz);
        this._envGroup.add(b);
      }

      this._envRefs = { riverBedMat, waterMat, concreteMat, roadMat, apronMat, skyMat };
      return;
    }

    if (this.environment === "studio") {
      const floorMat = new THREE.MeshStandardMaterial({ color: 0xe6e3da, roughness: 0.88, metalness: 0.05 });
      const floor = new THREE.Mesh(new THREE.CylinderGeometry(14, 14, 0.08, 64), floorMat);
      floor.position.y = -0.36;
      floor.receiveShadow = true;
      this._envGroup.add(floor);

      const plinthBaseMat = new THREE.MeshStandardMaterial({ color: 0xd4cfc3, roughness: 0.55, metalness: 0.15 });
      const plinthTopMat = new THREE.MeshStandardMaterial({ color: 0xf4f1ea, roughness: 0.42, metalness: 0.18 });
      const rimMetalMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.25, metalness: 0.72 });

      const lower = new THREE.Mesh(new THREE.CylinderGeometry(4.5, 4.7, 0.16, 64), plinthBaseMat);
      lower.position.y = -0.24;
      lower.receiveShadow = true;
      this._envGroup.add(lower);

      const upper = new THREE.Mesh(new THREE.CylinderGeometry(3.75, 3.85, 0.16, 64), plinthTopMat);
      upper.position.y = -0.08;
      upper.receiveShadow = true;
      this._envGroup.add(upper);

      const outerRing = new THREE.Mesh(new THREE.TorusGeometry(3.76, 0.025, 10, 72), rimMetalMat);
      outerRing.rotation.x = Math.PI / 2;
      outerRing.position.y = 0.005;
      this._envGroup.add(outerRing);

      // Vòng chia vạch góc 0°–360° hỗ trợ kiểm tra xoay
      const tickMat = new THREE.MeshBasicMaterial({ color: 0x1d4ed8, transparent: true, opacity: 0.55 });
      const majorTickMat = new THREE.MeshBasicMaterial({ color: 0xb4690e, transparent: true, opacity: 0.85 });
      for (let deg = 0; deg < 360; deg += 10) {
        const isMajor = deg % 90 === 0;
        const rad = (deg * Math.PI) / 180;
        const len = isMajor ? 0.34 : deg % 30 === 0 ? 0.22 : 0.12;
        const tick = new THREE.Mesh(
          new THREE.BoxGeometry(isMajor ? 0.045 : 0.02, 0.006, len),
          isMajor ? majorTickMat : tickMat
        );
        const r = 3.55 - len / 2;
        tick.position.set(Math.sin(rad) * r, 0.004, Math.cos(rad) * r);
        tick.rotation.y = rad;
        this._envGroup.add(tick);
      }

      this._studioSpot = new THREE.SpotLight(0xfffbeb, 2.2, 22, Math.PI / 4.2, 0.45, 1.1);
      this._studioSpot.position.set(0, 9.5, 3.5);
      this._studioSpot.castShadow = true;
      this._studioSpot.shadow.mapSize.set(1024, 1024);
      this._studioSpot.target.position.set(0, 0.5, 0);
      this.scene.add(this._studioSpot);
      this.scene.add(this._studioSpot.target);

      this._envRefs = { floorMat, plinthBaseMat, plinthTopMat, rimMetalMat, tickMat, majorTickMat };
      return;
    }

    // Mặc định: "lab" (Bàn thí nghiệm + lưới kỹ thuật)
    const grid = new THREE.GridHelper(18, 24, 0xbcb6a8, 0xdad5c8);
    grid.position.y = -0.85;
    this._envGroup.add(grid);

    const tableMat = new THREE.MeshStandardMaterial({ color: 0xdad5c8, roughness: 0.65, metalness: 0.12 });
    const tableTop = new THREE.Mesh(new THREE.BoxGeometry(6.8, 0.16, 4.2), tableMat);
    tableTop.position.set(0, -0.08, 0);
    tableTop.receiveShadow = true;
    this._envGroup.add(tableTop);

    const legGeo = new THREE.BoxGeometry(0.16, 0.75, 0.16);
    const legMat = new THREE.MeshStandardMaterial({ color: 0x8c877c, metalness: 0.35, roughness: 0.45 });
    for (const lx of [-3.1, 3.1]) {
      for (const lz of [-1.8, 1.8]) {
        const leg = new THREE.Mesh(legGeo, legMat);
        leg.position.set(lx, -0.47, lz);
        this._envGroup.add(leg);
      }
    }

    this._envRefs = { grid, tableMat, legMat };
  }

  setEnvironment(envId = "lab") {
    const next = ["lab", "river", "studio"].includes(envId) ? envId : "lab";
    this.environment = next;
    this._rebuildEnvironment();
    this.setTheme(this.theme);
  }

  setPaused(paused) {
    const next = Boolean(paused);
    if (this.paused === next) return;
    this.paused = next;
    if (next) {
      this.keys.clear();
      if (this.held) this._releaseHeld();
      this.mouseDrag = false;
      this.controls.enabled = false;
      if (this._rafId != null) {
        cancelAnimationFrame(this._rafId);
        this._rafId = null;
      }
    } else {
      this.controls.enabled = this.controlSource === "mouse";
      this._resize();
      if (this._rafId == null && !this.disposed) {
        this._animate();
      }
    }
  }

  setTheme(theme = "light") {
    this.theme = theme === "dark" ? "dark" : "light";
    const isDark = this.theme === "dark";

    const bgHex =
      this.environment === "river"
        ? isDark ? 0x0b1220 : 0xdde8f2
        : this.environment === "studio"
          ? isDark ? 0x16171b : 0xe9e6de
          : isDark ? 0x141518 : 0xedeae2;

    this.scene.background?.setHex?.(bgHex);
    if (this.scene.fog?.color) {
      this.scene.fog.color.setHex(bgHex);
      this.scene.fog.density = this.environment === "river" ? (isDark ? 0.032 : 0.022) : (isDark ? 0.045 : 0.036);
    }
    if (this._ambientLight) {
      this._ambientLight.color.setHex(isDark ? 0xe6e4df : 0xfffdf8);
      this._ambientLight.intensity = isDark ? 0.68 : 0.92;
    }
    if (this._rimLight) {
      this._rimLight.color.setHex(isDark ? 0xe5a429 : 0x1d4ed8);
      this._rimLight.intensity = isDark ? 0.95 : 0.65;
    }
    if (this._ghostMat) {
      this._ghostMat.color.setHex(isDark ? 0x60a5fa : 0x1d4ed8);
      this._ghostMat.opacity = isDark ? 0.24 : 0.28;
    }

    const r = this._envRefs;
    if (this.environment === "lab") {
      r.tableMat?.color?.setHex(isDark ? 0x22252b : 0xdad5c8);
      r.legMat?.color?.setHex(isDark ? 0x3a3e47 : 0x8c877c);
      if (r.grid) {
        this._envGroup.remove(r.grid);
        r.grid.geometry?.dispose?.();
        r.grid.material?.dispose?.();
        const nextGrid = new THREE.GridHelper(
          18,
          24,
          isDark ? 0x343842 : 0xbcb6a8,
          isDark ? 0x21242b : 0xdad5c8
        );
        nextGrid.position.y = -0.85;
        this._envGroup.add(nextGrid);
        r.grid = nextGrid;
      }
    } else if (this.environment === "river") {
      r.riverBedMat?.color?.setHex(isDark ? 0x09111c : 0x1e3b56);
      r.waterMat?.color?.setHex(isDark ? 0x133857 : 0x2c78a8);
      r.concreteMat?.color?.setHex(isDark ? 0x2d323b : 0xc2bdb0);
      r.roadMat?.color?.setHex(isDark ? 0x1c2026 : 0x454a54);
      r.apronMat?.color?.setHex(isDark ? 0x2a313d : 0xa3b1c2);
      r.skyMat?.color?.setHex(isDark ? 0x1b2434 : 0x8da0b5);
      if (this._lampMat) {
        this._lampMat.emissiveIntensity = isDark ? 2.1 : 0.15;
      }
    } else if (this.environment === "studio") {
      r.floorMat?.color?.setHex(isDark ? 0x17191d : 0xe6e3da);
      r.plinthBaseMat?.color?.setHex(isDark ? 0x23262d : 0xd4cfc3);
      r.plinthTopMat?.color?.setHex(isDark ? 0x2c3039 : 0xf4f1ea);
      r.rimMetalMat?.color?.setHex(isDark ? 0x64748b : 0x94a3b8);
      r.tickMat?.color?.setHex(isDark ? 0x60a5fa : 0x1d4ed8);
      r.majorTickMat?.color?.setHex(isDark ? 0xe5a429 : 0xb4690e);
      if (this._studioSpot) {
        this._studioSpot.intensity = isDark ? 3.2 : 2.1;
      }
    }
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
    this.controls.enabled = !this.paused && src === "mouse";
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
        this._dragTargetPos = hit.mesh.position.clone();
        this._dragVel = { x: 0, z: 0 };
        const rayPt = this._intersectDragPlane(this.pointerNorm.x, this.pointerNorm.y, hit.spec.target[1]);
        this._grabOffsetXZ = rayPt
          ? { x: hit.mesh.position.x - rayPt.x, z: hit.mesh.position.z - rayPt.z }
          : { x: 0, z: 0 };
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
        this._moveEntryToNorm(this.held, this.pointerNorm.x, this.pointerNorm.y, true);
      }
    } else if (act === "SCALE") {
      const target = this.held || this.selected;
      const delta = Number(ev.delta || 0);
      if (target && !target.snapped) {
        const factor = ev.scale_factor ? Number(ev.scale_factor) : 1 + delta * 0.16;
        const next = THREE.MathUtils.clamp(target.mesh.scale.x * factor, 0.5, 2.0);
        target.mesh.scale.setScalar(next);
      } else if (delta !== 0) {
        const dir = new THREE.Vector3().subVectors(this.camera.position, this.controls.target);
        const dist = THREE.MathUtils.clamp(
          dir.length() * (1 - delta * 0.12),
          this.controls.minDistance,
          this.controls.maxDistance
        );
        dir.setLength(dist);
        this.camera.position.copy(this.controls.target).add(dir);
        this.controls.update();
      }
    } else if (act === "ROTATE") {
      const target = this.held || this.selected;
      const deg = Number(ev.delta ?? ev.dx ?? 0);
      const rad = THREE.MathUtils.degToRad(deg);
      if (target && !target.snapped) {
        target.mesh.rotation.y += rad * 1.35;
        if (ev.dy) target.mesh.rotation.x += Number(ev.dy) * 0.015;
      } else if (Math.abs(rad) > 1e-4) {
        const offset = new THREE.Vector3().subVectors(this.camera.position, this.controls.target);
        offset.applyAxisAngle(new THREE.Vector3(0, 1, 0), rad * 0.9);
        this.camera.position.copy(this.controls.target).add(offset);
        this.controls.update();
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
      if (this.paused || this.disposed || this.controlSource !== "mouse" || e.button !== 0) return;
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
      if (this.paused || this.disposed || this.controlSource !== "mouse" || !this.mouseDrag || !this.held) return;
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
        if (!this.paused && this.controlSource === "mouse") this.controls.enabled = true;
      }
    });

    dom.addEventListener(
      "wheel",
      (e) => {
        if (this.paused || this.disposed || this.controlSource !== "mouse" || !this.held) return;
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
      if (this.paused || this.disposed) return;
      if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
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

  _intersectDragPlane(nx, ny, targetY) {
    const ndc = new THREE.Vector2(nx * 2 - 1, -(ny * 2 - 1));
    this.raycaster.setFromCamera(ndc, this.camera);
    this.dragPlane.constant = -targetY;
    const pt = new THREE.Vector3();
    return this.raycaster.ray.intersectPlane(this.dragPlane, pt) ? pt : null;
  }

  _moveEntryToNorm(entry, nx, ny, smooth = false) {
    const targetY = entry.spec.target[1];
    const pt = this._intersectDragPlane(nx, ny, targetY);
    if (pt) {
      const offX = smooth ? this._grabOffsetXZ.x : 0;
      const offZ = smooth ? this._grabOffsetXZ.z : 0;
      const tx = THREE.MathUtils.clamp(pt.x + offX, -3.2, 3.2);
      const tz = THREE.MathUtils.clamp(pt.z + offZ, -2.0, 2.0);
      const ty = targetY + 0.12;
      if (smooth) {
        if (!this._dragTargetPos) this._dragTargetPos = new THREE.Vector3(tx, ty, tz);
        else this._dragTargetPos.set(tx, ty, tz);
      } else {
        entry.mesh.position.set(tx, ty, tz);
        this._tryMagneticSnap(entry);
      }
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
    this._dragTargetPos = null;
    this._dragVel = { x: 0, z: 0 };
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
    if (this.disposed || this.paused) {
      this._rafId = null;
      return;
    }
    this._rafId = requestAnimationFrame(() => this._animate());

    const nowMs = performance.now();
    const dt = Math.min(0.05, Math.max(0.001, (nowMs - this._lastAnimMs) / 1000));
    this._lastAnimMs = nowMs;

    if (this.held && this._dragTargetPos && this.controlSource !== "mouse") {
      const sx = smoothDamp1D(this.held.mesh.position.x, this._dragTargetPos.x, this._dragVel.x, 0.045, dt);
      const sz = smoothDamp1D(this.held.mesh.position.z, this._dragTargetPos.z, this._dragVel.z, 0.045, dt);
      this.held.mesh.position.set(sx.value, this._dragTargetPos.y, sz.value);
      this._dragVel.x = sx.velocity;
      this._dragVel.z = sz.velocity;
      if (this._tryMagneticSnap(this.held)) {
        this._dragTargetPos = null;
      }
    }

    if (this._waterMesh && this._waterBaseZ) {
      const t = performance.now() * 0.0014;
      const pos = this._waterMesh.geometry.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const y = pos.getY(i);
        pos.setZ(i, this._waterBaseZ[i] + Math.sin(x * 0.65 + t) * 0.025 + Math.cos(y * 0.8 + t * 0.85) * 0.018);
      }
      pos.needsUpdate = true;
    }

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
    if (this._rafId != null) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    this._clearEnvGroup();
    window.removeEventListener("resize", this._onResize);
    this.renderer.dispose();
  }
}
