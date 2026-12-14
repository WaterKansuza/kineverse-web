# SpaceMotion · Virtual Engineering Lab (Web Edition)

> **Dự án Nghiên cứu Khoa học (NCKH UTT)** — Phòng thí nghiệm mô hình kỹ thuật 3D trên nền tảng Web dành cho học sinh, sinh viên thực hành lắp ghép và tương tác không cần phần cứng đắt tiền.
>
> Triển khai **100% phía trình duyệt (Zero-Server AI & 3D)** kết hợp **Unity WebGL**, **MediaPipe Tasks Vision JS**, **Rust WebAssembly (`.wasm`)**, **Web Serial API** và **Vercel Edge CDN + Serverless API nhẹ**.

---

## Mục lục

1. [Mục tiêu & Điểm nổi bật](#-mục-tiêu--điểm-nổi-bật)
2. [Những gì đang có trong `kineverse-web`](#-những-gì-đang-có-trong-kineverse-web)
3. [Kiến trúc hệ thống & Luồng dữ liệu](#-kiến-trúc-hệ-thống--luồng-dữ-liệu)
4. [Cách hoạt động chi tiết của từng cơ chế](#-cách-hoạt-động-chi-tiết-của-từng-cơ-chế)
5. [Bảng ánh xạ cử chỉ & Điều khiển 3D](#-bảng-ánh-xạ-cử-chỉ--điều-khiển-3d)
6. [Yêu cầu hệ thống & Trình duyệt](#-yêu-cầu-hệ-thống--trình-duyệt)
7. [Hướng dẫn chạy Local & Deploy lên Vercel](#-hướng-dẫn-chạy-local--deploy-lên-vercel)
8. [Quy trình cập nhật Rust WASM & Unity WebGL](#-quy-trình-cập-nhật-rust-wasm--unity-webgl)
9. [Giới hạn kỹ thuật & Lưu ý quan trọng](#-giới-hạn-kỹ-thuật--lưu-ý-quan-trọng)
10. [Cập nhật & Tối ưu so với bản trước](#-cập-nhật--tối-ưu-so-với-bản-trước)

---

## 🎯 Mục tiêu & Điểm nổi bật

- **Miễn phí thiết bị thực hành**: Sinh viên chỉ cần mở trình duyệt (không cần cài Unity, Python hay Rust) để thao tác với mô hình lắp ghép kỹ thuật 3D (hiện có mô hình **Cầu Rồng — Dragon Bridge** gồm Trụ cầu, Mặt cầu, Thân/Đầu/Đuôi Rồng).
- **Hợp nhất 3 phương thức điều khiển trên cùng 1 giao diện**:
  1. **① Chuột & Bàn phím**: Điều khiển trực tiếp trong không gian 3D.
  2. **② Cử chỉ tay qua Webcam**: Nhận diện 21 điểm khớp tay bằng **MediaPipe JS** và xử lý toán học tốc độ cao bằng **Rust WebAssembly (`.wasm`)** ngay tại trình duyệt (hình ảnh webcam không gửi ra ngoài).
  3. **③ Găng tay cảm biến ESP32 (`glove_esp32`)**: Đọc trực tiếp qua **Web Serial API** (USB `115200 baud`), đồng thời có sẵn **bộ giả lập (Glove Mock) & 5 thanh trượt ngón tay** để trình diễn khi chưa có phần cứng.
- **Tối ưu triển khai lên Vercel**: Toàn bộ lõi tính toán chạy ở client giúp server không bị quá tải; Vercel chỉ phân phối file tĩnh nén Brotli (`.br`) qua CDN và cung cấp 2 API Serverless nhẹ (`/api/models`, `/api/experiment`).
- **Có sẵn 3D Fallback thông minh**: Tự động ưu tiên nạp **Unity WebGL** (`./unity-build/manifest.json`); nếu không nạp được sẽ tự chuyển sang cảnh **Three.js 3D Dragon Bridge** hỗ trợ tải dần theo tầng (Progressive Loading).

---

## 📦 Những gì đang có trong `kineverse-web`

```text
kineverse-web/
├── index.html                  # Giao diện chính: Viewport 3D + Sidebar 3 chế độ điều khiển + Import Map Three.js
├── styles.css                  # Giao diện dark engineering lab tối giản, responsive
├── package.json                # Khai báo ES module ("type": "module")
├── vercel.json                 # Cấu hình header Brotli (.br), Gzip (.gz), WASM MIME & cache CDN cho Vercel
├── .gitignore                  # Bỏ qua unity-build/*_DoNotShip/ và .vercel/
├── README.md                   # Tài liệu tổng quan dự án
├── GLOSSARY.md                 # Bảng thuật ngữ miền chuẩn hóa cho toàn repo
├── docs/                       # Tài liệu chuyên sâu & quyết định kiến trúc
│   ├── architecture-and-technologies.md  # Chi tiết công nghệ, cơ chế & ví dụ cả 6 phân hệ
│   ├── presentation-voice-control.md     # Slide & phản biện phân hệ Giọng nói
│   └── adr/                    # Architecture Decision Records (ADR-0001, ADR-0002)
│
├── api/                        # Vercel Serverless Functions (Node.js)
│   ├── models.js               # GET /api/models — danh sách mô hình & 8 chi tiết lắp ghép
│   ├── experiment.js           # GET/POST /api/experiment — nhận & tóm tắt log thực nghiệm NCKH
│   └── tts.js                  # GET/POST /api/tts — đọc tiếng Việt (vi-VN-HoaiMyNeural + Google TTS fallback)
│
├── js/                         # Logic điều phối Frontend (thuần ES Modules, không cần bundler)
│   ├── app.js                  # Lớp vỏ DOM mỏng gắn sự kiện giao diện & popup điều khiển
│   ├── lab-controller.js       # Bộ điều phối thuần không phụ thuộc DOM (trọng tài đa phương thức & telemetry)
│   ├── parts-catalog.js        # Danh mục 8 chi tiết chuẩn hóa dùng chung cho Parts Tray, Voice NLU & API
│   ├── unity-scene-host.js     # SceneHost adapter cho Unity WebGL (SendMessage + thao tác Voice)
│   ├── three-scene-host.js     # SceneHost adapter cho Three.js fallback (hỗ trợ cả lệnh Voice cơ bản)
│   ├── unity-canvas-input.js   # Tổng hợp Pointer/Mouse/Keyboard trên #unity-canvas cho Unity build cố định
│   ├── voice-control.js        # Phiên giọng nói Hybrid (Web Speech + tự chuyển Whisper WASM)
│   ├── voice-nlu.js            # Bộ phân tích lệnh tiếng Việt tại chỗ (không cần mạng)
│   ├── vietnamese-tts.js       # Trình phát đọc to tiếng Việt (/api/tts + cache Blob URL + chặn echo mic)
│   ├── whisper-stt.js          # Audio VAD 16kHz + điều phối Whisper chạy trên trình duyệt
│   ├── whisper-worker.js       # Web Worker nạp onnx-community/whisper-tiny (q8 -> fp32 fallback)
│   ├── controls-panel.js       # Quản lý ghim (📌) docked / popup nổi + lưu localStorage
│   ├── boot-screen.js          # Màn hình chờ Engineering Blueprint HUD 0% -> 100%
│   ├── gesture-core.js         # Loader nạp Rust WASM + JsFallbackPipeline (OneEuro3D & trung điểm pinch)
│   ├── camera-hand.js          # MediaPipe Tasks Vision JS (~30 FPS) + vẽ skeleton + Tay giả lập (Synthetic)
│   ├── glove-processor.js      # Bộ xử lý găng tay thuần (debounce, hysteresis, calibration, IMU 2 trục)
│   ├── glove-serial.js         # Adapter Web Serial API (115200 baud) + Glove Mock + 5 sliders
│   ├── synthetic-mouse.js      # Điều khiển khay Parts Unity bằng cử chỉ tay (extendLeftReach + pinch-drag)
│   ├── fullscreen.js           # Toàn màn hình Unity giữ tỉ lệ 16:10 + PiP camera preview
│   ├── unity-bridge.js         # Tự phát hiện & boot Unity WebGL, xử lý PointerLock & SendMessage
│   └── scene-dragon.js         # Cảnh 3D Three.js Cầu Rồng tải dần theo tầng + Magnetic Snap (fallback)
│
├── tests/                      # Bộ kiểm thử tự động Node built-in (`node --test tests/*.test.js`)
│   ├── parts-catalog-and-nlu.test.js
│   ├── glove-processor.test.js
│   ├── gesture-core.test.js
│   ├── voice-session.test.js
│   └── lab-controller.test.js
│
├── pkg/                        # Gói Rust WebAssembly biên dịch từ rust-kineverse (wasm-pack --target web)
│   ├── kineverse_core.js       # Glue JS của wasm-bindgen (xuất WasmHandPipeline)
│   ├── kineverse_core_bg.wasm  # Binary Rust WASM (~54 KB) chứa extract_features, OneEuro3D, GestureEngine
│   ├── kineverse_core.d.ts     # TypeScript definitions
│   ├── kineverse_core_bg.wasm.d.ts
│   └── package.json
│
├── models/
│   └── hand_landmarker.task    # Model MediaPipe HandLandmarker local (~7.8 MB)
│
└── unity-build/                # Bản xuất Unity WebGL mới nhất (từ feature/voice-control)
    ├── manifest.json           # Cấu hình URL loader, data.br, framework.js.br, wasm.br cho unity-bridge.js
    ├── core-link.js            # Script liên kết ngữ cảnh khi chạy bản standalone
    ├── serve.py                # HTTP server thử nghiệm local kèm header Brotli
    ├── index.html              # Trang HTML gốc do Unity sinh ra
    ├── TemplateData/           # Tài nguyên giao diện mặc định của Unity WebGL
    └── Build/
        ├── SpaceMotion-WebGL-temp.loader.js         # (~27 KB)
        ├── SpaceMotion-WebGL-temp.data.br           # (~19.6 MB, nén Brotli)
        ├── SpaceMotion-WebGL-temp.framework.js.br   # (~66.6 KB, nén Brotli)
        └── SpaceMotion-WebGL-temp.wasm.br           # (~6.37 MB, nén Brotli)
```

> **Tài liệu kỹ thuật chuyên sâu (NCKH):** Xem phân tích chi tiết công nghệ, thuật toán, sơ đồ luồng và ví dụ từng bước cho cả 6 phân hệ tại [docs/architecture-and-technologies.md](docs/architecture-and-technologies.md).

---

## 🏗 Kiến trúc hệ thống & Luồng dữ liệu

### 1. Sơ đồ tổng thể

```mermaid
flowchart TB
  subgraph INPUT["Lớp 1 · Nguồn đầu vào (3 phương thức)"]
    M["① Chuột & Bàn phím<br/>(Tương tác trực tiếp trên Canvas)"]
    C["② Webcam<br/>MediaPipe Tasks Vision JS<br/>(models/hand_landmarker.task)"]
    G["③ Găng tay ESP32<br/>Web Serial API (115200 baud)<br/>hoặc Glove Mock / Sliders"]
  end

  subgraph CORE["Lớp 2 · Xử lý toán học & Trạng thái"]
    WASM["Rust WebAssembly (pkg/kineverse_core_bg.wasm)<br/>WasmHandPipeline: extract_features · OneEuro3D · GestureEngine<br/>(Fallback sang JsFallbackPipeline nếu trình duyệt chặn WASM)"]
    GLV_LOGIC["glove-serial.js<br/>Chuẩn hóa ADC -> EMA -> Hysteresis -> classifyGlovePattern"]
  end

  subgraph DISPATCH["Lớp 3 · Điều phối giao diện (js/app.js)"]
    APP["dispatchTo3D() & UnityHostBridge<br/>Chuyển nguồn (Phím 1/2/3) · Đo thời gian tính (µs) · Xuất Log"]
  end

  subgraph RENDER["Lớp 4 · Môi trường 3D (Tự động chọn)"]
    UNITY["Ưu tiên 1: Unity WebGL (KineverseBridge)<br/>SendMessage: OnWebControlMode · OnWebPointer · OnWebCommand"]
    THREE["Ưu tiên 2 (Fallback): Three.js DragonScene3D<br/>Progressive Loader 3 tầng + Magnetic Snap"]
  end

  subgraph VERCEL["Vercel Hosting & API"]
    CDN["Edge CDN + vercel.json (Brotli .br / WASM MIME)"]
    API["/api/models · /api/experiment"]
  end

  M --> UNITY & THREE
  C -->|"21 điểm (x,y,z) ~30 FPS"| WASM --> APP
  G -->|"JSON f[5], imu[6]"| GLV_LOGIC --> APP
  APP -->|"Unity đang chạy"| UNITY
  APP -->|"Fallback"| THREE
  APP <-->|"HTTP JSON"| API
  CDN -.->|"Phân phối tài nguyên tĩnh"| RENDER
```

### 2. Trình tự khởi động trang Web (`js/app.js` → `init()`)

```mermaid
sequenceDiagram
  participant U as Người dùng / Trình duyệt
  participant APP as js/app.js
  participant WASM as gesture-core.js + .wasm
  participant UB as unity-bridge.js
  participant UGL as Unity WebGL (KineverseBridge)
  participant T3D as Three.js (scene-dragon.js)

  U->>APP: Mở index.html
  APP->>WASM: createGestureCore()
  WASM-->>APP: Sẵn sàng (backend: "rust-wasm" hoặc "js-fallback")
  APP->>UB: tryBoot(unityCanvas)
  UB->>UB: fetch("./unity-build/manifest.json")
  alt Có Unity WebGL & tải thành công
    UB->>UGL: createUnityInstance(canvas, config)
    UGL-->>UB: Kineverse_OnUnityReady()
    UB-->>APP: hasUnity = true (ẩn Three.js, hiện #unity-canvas)
  else Thiếu manifest hoặc lỗi tải Unity
    UB-->>APP: hasUnity = false
    APP->>T3D: new DragonScene3D() (Load Địa hình -> Cụm Cầu -> Cụm Rồng)
  end
```

---

## ⚙ Cách hoạt động chi tiết của từng cơ chế

### 1. Khởi tạo & Nối sang Unity WebGL (`js/unity-bridge.js`)
- Khi tải trang, `UnityHostBridge.tryBoot()` đọc `./unity-build/manifest.json`, nạp `unity-build.loader.js` và gọi `createUnityInstance(...)`.
- Trong suốt quá trình chơi, trình duyệt giao tiếp **hai chiều không độ trễ mạng** với `GameObject` tên `KineverseBridge` trong Unity:
  - **JS → Unity** (qua `unityInstance.SendMessage`):
    - `OnWebControlMode(source)`: chuyển đổi giữa `"mouse"`, `"camera"`, `"glove"`. Khi chuyển sang `camera` hoặc `glove`, Unity chuyển `PlayerInteractor` sang chế độ `HandPointer`, mở khóa con trỏ chuột (`CursorLockMode.None`) để người dùng vẫn bấm được nút trên Web UI.
    - `OnWebPointer("x,y")`: cập nhật tọa độ con trỏ tay chuẩn hóa `[0..1]` mỗi khi tay dịch chuyển vượt ngưỡng `0.0015` (giảm spam `SendMessage`). Trong Unity, trục `Y` được lật `1 - y` để khớp `ViewportPointToRay`.
    - `OnWebCommand(json)`: gửi lệnh nghiệp vụ theo định dạng:
      ```json
      {
        "type": "interaction",
        "message_id": "web_1733200000000",
        "source": "camera",
        "command": "GRAB",
        "timestamp": 1733200000.0,
        "payload": {
          "dx": 12.4, "dy": -5.2, "delta": 0,
          "hand": "right", "gesture": "PINCH",
          "position": { "x": 0.48, "y": 0.52, "z": -0.03 }
        }
      }
      ```
    - `OnWebPointerLockLost("")`: lắng nghe sự kiện trình duyệt `pointerlockchange`; nếu người dùng nhấn `Esc` thoát Pointer Lock trong chế độ chuột, Unity nhận thông báo để mở menu tạm dừng / đồng bộ trạng thái con trỏ.
  - **Unity → JS** (qua `KineverseWebGL.jslib` gọi `window.KineverseWebHost`):
    - `onUnityReady()`: báo Unity đã khởi tạo xong để JS bắt đầu cho phép gửi `sendPointer`.
    - `onUnityState(json)`: cập nhật HUD trên web khi Unity đổi công cụ (`tool_mode`: `MOVE`/`ROTATE`/`SCALE`) hoặc báo tiến độ tải AssetBundle (`bundle_progress`, `bundle_ready`).

### 2. Nhận diện cử chỉ tay bằng MediaPipe JS + Rust WASM (`camera-hand.js` + `gesture-core.js`)
1. **Thu nhận khung hình (`CameraHandController`)**:
   - Sử dụng `@mediapipe/tasks-vision@0.10.18` (tải bundle JS/WASM từ `cdn.jsdelivr.net`) kết hợp file model local `./models/hand_landmarker.task` với `delegate: "GPU"`, `runningMode: "VIDEO"`, `numHands: 1`.
   - Giới hạn nhịp suy luận tối đa ~30 FPS (`detectIntervalMs = 33 ms`) và kiểm tra `videoEl.currentTime !== lastVideoTime` để tránh xử lý lặp frame cũ, nhường tài nguyên GPU cho WebGL 3D.
   - Tọa độ `x` của 21 khớp tay được lật gương (`1 - rawLm[i].x`) để chuyển động tay trên màn hình tự nhiên như soi gương, rồi ghi thẳng vào `Float32Array(63)` (không cấp phát mảng mới mỗi frame).
   - **Chế độ Tay giả lập (`startSyntheticDemo`)**: sinh bộ 21 điểm tổng hợp theo chu kỳ 9 giây (`OPEN_PALM → POINTING → PINCH kéo → TWO_FINGERS → FIST`) và đẩy qua **đúng pipeline Rust WASM** để kiểm thử ngay cả khi máy không có webcam.
2. **Xử lý toán học trong Rust WASM (`WasmHandPipeline` trong `pkg/kineverse_core_bg.wasm`)**:
   - Đưa 21 điểm về hệ đẳng hướng theo tỷ lệ khung hình `aspect = width / height`.
   - Tính kích thước bàn tay tham chiếu `hand_size` (trung bình khoảng cách từ cổ tay `0` tới gốc ngón `5, 9, 13`).
   - Phân biệt chính xác **`PINCH`** và **`FIST`** bằng chỉ số khoảng cách cái–trỏ (`pinch_ratio`) kết hợp hình học vòng chụm (`ring_shape`, độ nhô của điểm chạm ra khỏi tâm lòng bàn tay) và ngưỡng trễ **hysteresis** (`pinch_on = 0.36`, `pinch_off = 0.50`).
   - Máy trạng thái **`NO_HAND → IDLE → ACTIVE ⇄ GRABBING`**: yêu cầu cử chỉ giữ ổn định `4` frame liên tiếp (`5` frame khi thả pinch, `8` frame nếu từ pinch chuyển sang nắm đấm để chống hủy nhầm) + cooldown theo lệnh.
   - **Lọc nhiễu `OneEuro3D`** (`min_cutoff = 1.5`, `beta = 20.0`, `d_cutoff = 2.0`): mượt khi tay giữ yên, ít trễ khi di chuyển nhanh.
   - Khi đang `GRABBING` và khung hiện tại là `PINCH`: phát lệnh `MOVE` ở tần số tối đa 20 Hz (`move_interval_s = 0.05`, `move_deadzone = 0.004`) mang cả `position` tuyệt đối lẫn `dx, dy` quy đổi theo khung tham chiếu `640×480`.
   - Khi mất tay quá `8` frame (`on_hand_lost`), tự động phát `RELEASE (reason: "tracking_lost")` để tránh kẹt vật thể đang cầm.
   - Thời gian tính toán Rust WASM (đơn vị `µs`) được đo và hiển thị trực tiếp tại mục **Thời gian tính Rust** trên giao diện.

### 3. Điều khiển bằng Găng tay ESP32 (`js/glove-serial.js`)
- **Kết nối phần cứng thật (Web Serial API)**:
  - Mở cổng COM qua `navigator.serial.requestPort()` ở tốc độ `115200 baud`, đọc từng dòng JSON do firmware `glove_esp32.ino` gửi lên theo định dạng:
    ```json
    {"t":12345,"f":[thumb,index,middle,ring,pinky],"imu":[ax,ay,az,gx,gy,gz]}
    ```
  - Chuẩn hóa từng kênh ADC (`0..4095`) theo ngưỡng hiệu chuẩn `[lo, hi]`, lọc nhiễu bằng **EMA** (`alpha = 0.4`), áp dụng hysteresis (`curl_on = 0.60`, `curl_off = 0.45`) để xác định 5 ngón đang duỗi hay gập (`classifyGlovePattern`), và đọc `imu[5]` (`gz`, ngưỡng `>= 180 dps`) khi bàn tay đang `OPEN_PALM` để phát `MOVE_LEFT` / `MOVE_RIGHT`.
  - Hỗ trợ nút **Hiệu chuẩn (`startCalibration`)** trong 5 giây (xòe tay hết cỡ rồi nắm chặt để tự ghi nhận biên độ `lo`/`hi` thực tế của từng cảm biến uốn).
- **Chế độ giả lập & Thử nghiệm không cần phần cứng**:
  - **Giả lập tự động (`startMockAuto`)**: lặp tuần tự các mẫu cảm biến tương ứng `OPEN_PALM → POINTING → PINCH (di chuyển con trỏ) → TWO_FINGERS → FIST`.
  - **5 thanh trượt ngón tay & 4 nút preset**: kéo độ gập của từng ngón (`Cái`, `Trỏ`, `Giữa`, `Nhẫn`, `Út`) hoặc bấm nhanh `OPEN_PALM`, `POINTING`, `PINCH`, `TWO_FINGERS` để kiểm tra phản hồi 3D tức thì.

### 4. Cảnh 3D Three.js dự phòng & Progressive Loading (`js/scene-dragon.js`)
- Khi không chạy Unity WebGL, `DragonScene3D` trình diễn cơ chế **tải dần theo tầng**:
  1. **Tầng 1 (0 ms)**: Dựng ngay sàn phòng Lab, bàn thí nghiệm và khung wireframe gợi ý vị trí lắp ghép.
  2. **Tầng 2**: Gọi `GET /api/models` lấy danh sách stage, tải cụm Cầu (**Trụ cầu**, **Mặt cầu 1**, **Mặt cầu 2**) và thả xuống bàn.
  3. **Tầng 3**: Tải tiếp cụm Rồng (**Thân Rồng**, **Đầu Rồng**, **Đuôi Rồng**).
- Hỗ trợ raycasting theo con trỏ tay hoặc chuột, 3 công cụ (`MOVE`, `ROTATE`, `SCALE`), di chuyển góc nhìn (`WASD` / chuột phải / swipe), và **hít tự động (Magnetic Snap)** khi đưa mảnh tới gần vị trí đích (`dist < 0.58`), cập nhật bộ đếm `Lắp ghép: X / 6`.

### 5. Lưu & Xuất dữ liệu thực nghiệm (`api/experiment.js` & `api/models.js`)
- Nút **Xuất Log** tổng hợp JSON gồm: nguồn đang dùng (`source`), engine xử lý (`rust-wasm` / `js-fallback`), số bước lắp ghép hoàn thành (`completedSteps / totalSteps`), thời gian xử lý trung bình (`meanComputeUs`), đồng thời gửi `POST ./api/experiment` lên Vercel Serverless Function và tải xuống file `spacemotion-demo-<timestamp>.json` về máy.

---

## 🎮 Bảng ánh xạ cử chỉ & Điều khiển 3D

| Nguồn | Thao tác / Cử chỉ | Lệnh (`command`) | Tác dụng trong không gian 3D |
|---|---|---|---|
| **Chuột / Phím** | `Click trái` | — | Chọn chi tiết (Three.js) / Khóa chuột & Tương tác (Unity) |
| **Chuột / Phím** | `Giữ chuột trái + kéo` | — | Nhấc và di chuyển chi tiết tới vùng lắp ghép |
| **Chuột / Phím** | `Shift + kéo` / `R + RMB` | — | Xoay chi tiết |
| **Chuột / Phím** | `Cuộn chuột` | — | Nâng/hạ hoặc chỉnh khoảng cách cầm (`holdDistance`) |
| **Chuột / Phím** | `WASD` / `Chuột phải` | — | Di chuyển / xoay góc nhìn quanh bàn thí nghiệm |
| **Chuột / Phím** | `1` / `2` / `3` | — | Đổi nhanh nguồn: Chuột ↔ Camera AI ↔ Găng tay |
| **Chuột / Phím** | `M` / `R` | — | Đổi công cụ (`MOVE → ROTATE → SCALE`) / Reset |
| **Camera / Glove** | Xòe bàn tay (`OPEN_PALM`) | `ACTIVATE` | Kích hoạt chế độ con trỏ tay (`HandPointer`) |
| **Camera / Glove** | Chỉ ngón trỏ (`POINTING`) | `SELECT` | Chọn / bỏ chọn chi tiết tại vị trí con trỏ tay |
| **Camera / Glove** | Chụm cái + trỏ (`PINCH`) | `GRAB` | Nhấc chi tiết tại con trỏ (hoặc chi tiết đang chọn) |
| **Camera / Glove** | Giữ chụm & di chuyển tay | `MOVE` | Kéo chi tiết (ở mode `MOVE`), xoay (`ROTATE`), hoặc thu phóng (`SCALE`) |
| **Camera / Glove** | Mở tay rời chụm | `RELEASE` | Thả chi tiết (tự snap nếu đã vào vùng hít) |
| **Camera / Glove** | Giơ 2 ngón (`TWO_FINGERS`) | `SWITCH_MODE` | Chuyển vòng công cụ: `MOVE → ROTATE → SCALE` |
| **Camera / Glove** | Vung tay khi `OPEN_PALM` | `MOVE_LEFT/RIGHT/UP/DOWN` | Xoay góc nhìn camera quanh mô hình |
| **Camera / Glove** | Nắm đấm (`FIST`) | `CANCEL` | Hủy thao tác / thả & bỏ chọn chi tiết |

---

## 💻 Yêu cầu hệ thống & Trình duyệt

| Mục | Yêu cầu | Ghi chú |
|---|---|---|
| **Trình duyệt (Chế độ 1 & 2)** | Chrome, Edge, Firefox mới có **WebGL 2.0** & **WebAssembly** | Khuyến nghị **Chrome / Edge Desktop** |
| **Trình duyệt (Chế độ 3 USB)** | **Chrome hoặc Edge Desktop** (hỗ trợ **Web Serial API**) | Safari/Firefox không hỗ trợ Web Serial (vẫn dùng được Glove Mock/Sliders) |
| **Giao thức mạng** | **HTTPS** (như Vercel) hoặc `http://127.0.0.1` / `localhost` | Trình duyệt chặn `getUserMedia` (Webcam) và Web Serial nếu mở qua `file://` hoặc `http://` IP LAN |
| **Kết nối Internet** | Cần ở lần tải đầu tiên | Dùng để tải Three.js (`0.170.0`) và `@mediapipe/tasks-vision` (`0.10.18`) từ `cdn.jsdelivr.net` cùng gói Unity WebGL |
| **Phần cứng đề xuất** | GPU hỗ trợ WebGL2, RAM ≥ 4–8 GB, Webcam 720p (nếu dùng chế độ 2) | ESP32 + dây USB dữ liệu nếu test găng tay thật |

---

## 🚀 Hướng dẫn chạy Local & Deploy lên Vercel

### 1. Chạy thử trên máy cá nhân (Khuyến nghị dùng `vercel dev`)

Do bản build Unity trong `unity-build/Build/` đang sử dụng nén **Brotli (`.br`)**, server chạy local **bắt buộc phải trả đúng HTTP header `Content-Encoding: br`** (đã cấu hình sẵn trong `vercel.json`):

```powershell
cd E:\0. Study_code\2. Applications\utt-nckh\kineverse-web
npx vercel dev
```

Sau đó mở trình duyệt tại `http://localhost:3000` (hoặc cổng mà Vercel CLI thông báo). Cách này chạy được **đầy đủ cả Unity WebGL `.br`, Rust `.wasm`, Webcam, Web Serial và 2 Serverless API (`/api/models`, `/api/experiment`)**.

> [!WARNING]
> **Lưu ý nếu dùng `python -m http.server`:** HTTP server mặc định của Python **không** gửi header `Content-Encoding: br` cho các file `.wasm.br`, `.data.br`, `.framework.js.br`, nên trình duyệt sẽ không giải nén được gói Unity WebGL này (sẽ báo lỗi tải Unity và rơi về chế độ Three.js fallback, đồng thời các endpoint `/api/*` không chạy). Nếu muốn test Unity trên static server thường, cần bật **Decompression Fallback** trong Unity *Player Settings → Publishing Settings* trước khi build.

### 2. Deploy lên Vercel

Dự án này là ứng dụng thuần tĩnh + Serverless Functions, **không cần bước build (`npm run build`)**:

- **Cách A — Qua GitHub (Tự động deploy khi push)**:
  1. Push thư mục `kineverse-web` lên repository GitHub (ví dụ `WaterKansuza/kineverse-web`).
  2. Trên trang [Vercel Dashboard](https://vercel.com/), chọn **Add New Project** → Import repository.
  3. Tại mục **Framework Preset**, chọn **Other** (để trống *Build Command*, *Output Directory* là `.`).
  4. Bấm **Deploy** — Vercel tự động áp dụng `vercel.json` và cấp HTTPS miễn phí.

- **Cách B — Qua Vercel CLI**:
  ```powershell
  cd E:\0. Study_code\2. Applications\utt-nckh\kineverse-web
  npx vercel --prod
  ```

---

## 🔄 Quy trình cập nhật Rust WASM & Unity WebGL

> Chỉ thực hiện trên **máy phát triển** khi bạn chỉnh sửa mã nguồn Rust hoặc Scene Unity ở các repo gốc.

1. **Khi sửa code xử lý cử chỉ trong `kineverse-ai/rust-kineverse`**:
   ```powershell
   wasm-pack build "E:\0. Study_code\2. Applications\utt-nckh\kineverse-ai\rust-kineverse" `
     --target web `
     --out-dir "E:\0. Study_code\2. Applications\utt-nckh\kineverse-web\pkg" `
     -- --features wasm
   ```
2. **Khi sửa mô hình / script C# trong `KINEVERSE-PROJECT-`**:
   - Mở project bằng **Unity `6000.5.6f1`** (có module *WebGL Build Support*).
   - Đảm bảo trong scene có `KineverseBridge` (script tự khởi tạo `[RuntimeInitializeOnLoadMethod]` nếu chưa gắn sẵn), `PlayerInteractor`, `PlayerController`, `HUD`, `HighlightManager`, `AssemblyManager`.
   - Build WebGL vào thư mục `kineverse-web/unity-build/`.
   - Kiểm tra lại tên file trong `unity-build/manifest.json` khớp với các file sinh ra trong `unity-build/Build/`. (Thư mục `*_DoNotShip` đã được ignore trong `.gitignore`.)

---

## ⚠ Giới hạn kỹ thuật & Lưu ý quan trọng

1. **Phụ thuộc CDN cho thư viện JS bên thứ ba**: `index.html` và `camera-hand.js` đang import `three@0.170.0` và `@mediapipe/tasks-vision@0.10.18` từ `cdn.jsdelivr.net`, nên lần đầu mở web cần có kết nối Internet (riêng file `models/hand_landmarker.task` và `pkg/kineverse_core_bg.wasm` được lưu trực tiếp trong repo).
2. **Dữ liệu API `/api/experiment` không lưu vào Database**: Hiện `api/experiment.js` là Serverless endpoint nhẹ nhận POST và trả về JSON tóm tắt để kiểm chứng luồng client–server; file log thực tế được tải thẳng về máy người dùng dạng `.json`. Nếu cần lưu tập trung kết quả của nhiều sinh viên, có thể nối thêm Vercel Postgres / Supabase / Google Sheets trong `api/experiment.js`.
3. **Nén & Dung lượng Unity WebGL**: Gói `unity-build.data.br` hiện nặng ~`22 MB` (toàn bộ scene được đóng gói chung). Nếu muốn tách tải trước phòng Lab và tải sau từng cụm mô hình thực hành, cần chạy công cụ `Tools > Assembly > Build WebGL Progressive Bundles` trong `KINEVERSE-PROJECT-` để xuất AssetBundles vào `unity-build/StreamingAssets/Bundles/` và gắn `ProgressiveModelLoader` vào scene.
4. **Hiệu năng khi chạy song song Camera AI + Unity WebGL**: Trên máy cấu hình yếu, chạy đồng thời MediaPipe GPU và Unity WebGL URP trong 1 tab có thể làm giảm FPS; khi thuyết trình không cần Camera AI, nên chuyển về chế độ `① Chuột & Bàn phím` hoặc tắt Camera (`btn-cam-stop`) để đạt FPS tối đa.

---

## 📝 Cập nhật & Tối ưu so với bản trước

### 1. Tính năng & sửa lỗi mới được merge từ `nhomnguoididauutt/kineverse-ai` (`feature/voice-control`, commit `20a835d`)

- **Điều khiển bằng giọng nói tiếng Việt (`voice-control.js`, `voice-nlu.js`)**:
  - Phân tích lệnh tiếng Việt trực tiếp tại trình duyệt (không cần mạng) với hỗ trợ câu ghép nhiều mệnh đề và đại từ nối tiếp (ví dụ: *"phóng to đầu rồng rồi xoay nó 360 độ"*).
  - Hỗ trợ phím tắt `F2`, nút **🎤 Nói (F2)**, chế độ **Luôn nghe**, ô nhập lệnh văn bản, chấm đỏ `#mic-indicator` báo trạng thái micro đang thu âm thực tế (`onaudiostart` / `onaudioend`, `interimResults = false`), và đọc phản hồi bằng `speechSynthesis` (`vi-VN`).
  - Thêm capture-phase keyboard guard trước khi Unity WebGL boot để chặn Unity nuốt phím khi người dùng đang gõ vào ô text.
- **Bảng điều khiển dạng popup nổi (`#controls-toggle` / `#controls-popup`)**:
  - Biến thanh sidebar cố định thành popup nổi có nút đóng/mở trên thanh topbar, tự đóng khi click ra ngoài hoặc nhấn `Esc`, giải phóng **100% chiều rộng viewport** cho khung 3D trên cả desktop lẫn màn hình nhỏ.
- **Cập nhật gói Unity WebGL (`unity-build/`)**:
  - Đồng bộ toàn bộ `unity-build/` (`SpaceMotion-WebGL-temp.*`) từ nhánh `feature/voice-control`, đồng thời giữ nguyên `unity-build/manifest.json` để cơ chế tự phát hiện và boot Unity WebGL hoạt động trơn tru.
- **Cải thiện Dwell Click bằng Camera AI trên khay Parts**:
  - Bổ sung dung sai chống rung tay (`DWELL_SLOP = 28px`, hàm `partsButtonAt`) giúp giữ chọn nút trên giao diện ổn định hơn khi tay hơi dao động.

### 2. Những điểm đã được tối ưu & tái cấu trúc kiến trúc

- **Hợp nhất `SceneHost` seam (`unity-scene-host.js` + `three-scene-host.js`)**:
  - Loại bỏ toàn bộ các nhánh rẽ `if (appState.unityActive)` rải rác trong `app.js`; tách giao diện hiển thị theo `sceneHost.capabilities`.
  - Cô lập toàn bộ `SendMessage` và logic tổng hợp `PointerEvent`/`MouseEvent`/`KeyboardEvent` trên `#unity-canvas` vào `unity-canvas-input.js` và `UnitySceneHost`.
  - Mở rộng Voice Control chạy được cả trên chế độ **Three.js fallback** (`ThreeSceneHost`), đồng thời sửa lỗi các nút công cụ `Move`/`Rotate`/`Scale` và đồng bộ trạng thái chọn chi tiết.
- **Tách `LabController` thuần không phụ thuộc DOM (`lab-controller.js`)**:
  - Bổ sung cơ chế **trọng tài đa phương thức**: khi `VoiceSession` đang thực thi chuỗi lệnh (`voiceBusy`), `LabController` tự động tạm dừng chuyển tiếp pointer/lệnh từ Camera và Glove để tránh xung đột thao tác trên Unity (nhả lại ngay khi hoàn tất, vẫn giữ phím thoát nhanh về chuột `Ctrl+Alt+M`).
- **Chuẩn hóa danh mục 8 chi tiết duy nhất (`parts-catalog.js`)**:
  - Gom danh sách 8 chi tiết Cầu Rồng về một nguồn chân lý duy nhất dùng chung cho khay Parts, `voice-nlu.js`, `ThreeSceneHost`, `api/models.js` và `api/experiment.js` (khắc phục tình trạng lệch giữa 6 / 7 / 8 chi tiết ở bản trước).
- **Tối ưu bộ xử lý găng tay `GloveProcessor` (`glove-processor.js` & `glove-serial.js`)**:
  - Tách phần toán học/trạng thái khỏi Web Serial I/O và đồng hồ hệ thống; bổ sung debounce nhiều khung (`stableFrames`), miễn cooldown cho lệnh an toàn (`RELEASE`, `CANCEL`), loại bỏ lỗi spam gói `MOVE` 0-delta mỗi 40ms khi giữ pinch đứng yên, và hỗ trợ IMU swipe 2 trục (`LEFT`/`RIGHT`/`UP`/`DOWN`) kèm cooldown `700ms`.
- **Căn chỉnh `JsFallbackPipeline` trong `gesture-core.js`**:
  - Thay bộ lọc EMA cố định (`0.28/0.72`) bằng bộ lọc `OneEuro3D` khớp tham số Rust (`minCutoff = 0.85, beta = 1.5, dCutoff = 1.0`), dùng trung điểm ngón cái–trỏ cho cả `GRAB` và `RELEASE`, và miễn cooldown cho `CANCEL`.
- **Loại bỏ lỗi `404` console khi chạy thuần client**:
  - `VoiceSession` mặc định chạy bộ hiểu lệnh tại chỗ và không tự động gọi `fetch("/api/voice/status")` gây lỗi 404 trên trình duyệt trừ khi cấu hình tường minh `aiEndpoint` hoặc `askAI`.
- **Bổ sung tài liệu miền & kiểm thử tự động không cần cài đặt ngoài**:
  - Thêm `GLOSSARY.md`, `docs/adr/0001-zero-build-native-esm.md`, `docs/adr/0002-unity-webgl-fixed-contract.md`, và bộ test dùng Node built-in (`tests/*.test.js`). Chạy kiểm thử bất kỳ lúc nào bằng:
    ```powershell
    node --test tests/*.test.js
    ```
- **Ghim thanh điều khiển (`controls-panel.js`) & Màn hình chờ Engineering Blueprint (`boot-screen.js`)**:
  - Thêm nút **📌 Ghim** trong `#controls-popup`: khi ghim sẽ tự cố định bảng điều khiển sang cột phải (`2 cột` không che khung 3D, lưu trạng thái vào `localStorage`) và không bị đóng khi bấm ra ngoài hoặc nhấn `Esc`.
  - Thêm màn hình khởi động Blueprint HUD với wireframe Cầu Rồng vẽ dần từ `0% → 100%`, thanh tiến độ 3 chặng chạy song song Rust WASM + Unity WebGL, hiệu ứng shimmer ở 90% và thẻ mẹo 4 chế độ.
- **Nhận dạng giọng nói Hybrid Web Speech + Whisper WASM (`whisper-stt.js`, `whisper-worker.js`)**:
  - Sửa lỗi `onaudiostart` xóa `networkRetries` khiến Web Speech lặp vô hạn khi mất kết nối Google Speech; tự động chuyển sang **Whisper** qua Web Worker (`numThreads = 1`, tương thích Vercel HTTPS, không cần API key), lưu backend hoạt động vào `localStorage`, kèm nút chuyển nhanh `STT: Web Speech` / `STT: Whisper`.
  - Hỗ trợ **song ngữ Anh – Việt độc lập**: chọn riêng ngôn ngữ **Nghe (`EN` / `VI`)** và ngôn ngữ **Trả lời & Đọc to (`EN` / `VI`)** (mặc định `EN` để demo chuẩn xác), tải model chuyên biệt `onnx-community/whisper-base.en` cho tiếng Anh và `huuquyet/PhoWhisper-tiny` (fallback `whisper-tiny`) cho tiếng Việt.
  - Bổ sung **VAD thích ứng theo tiếng ồn nền**, chuẩn hóa biên độ câu nói (`normalizeUtterance`), lọc hallucination, bộ hiểu lệnh **NLU song ngữ mờ & gần âm tiếng Việt (`voice-nlu.js`)** và hàng chip **lệnh mẫu bấm thử nhanh**.
- **Đọc to song ngữ tự nhiên (`api/tts.js`, `vietnamese-tts.js`)**:
  - Bổ sung Vercel Serverless `/api/tts` dùng `edge-tts-universal` (`vi-VN-HoaiMyNeural` / `en-US-JennyNeural`) kết hợp fallback Google Translate TTS (`tl=vi` / `tl=en`) trả về `audio/mpeg`, kèm cache Blob URL ở client và phân tách giọng theo ngôn ngữ để không bao giờ đọc sai giọng.
