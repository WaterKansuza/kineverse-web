# Kiến trúc & Công nghệ Hệ thống SpaceMotion (`kineverse-web`)

> Tài liệu kỹ thuật chuẩn NCKH mô tả chi tiết các công nghệ, thuật toán xử lý tín hiệu, cơ chế vận hành và ví dụ minh họa từng bước cho toàn bộ **6 phân hệ** trong `kineverse-web`. Mọi thông số, ngưỡng lọc và tên hàm/module đều đối chiếu trực tiếp từ mã nguồn thực tế của dự án.

---

## Mục lục

1. [Tổng quan kiến trúc & Bảng tra cứu nhanh](#1-tổng-quan-kiến-trúc--bảng-tra-cứu-nhanh)
2. [Nhận diện tay qua Camera AI & Pipeline chống rung 5 tầng](#2-nhận-diện-tay-qua-camera-ai--pipeline-chống-rung-5-tầng)
3. [Nhận diện giọng nói song ngữ EN/VI & Phản hồi đa kênh](#3-nhận-diện-giọng-nói-song-ngữ-envi--phản-hồi-đa-kênh)
4. [Găng tay cảm biến ESP32 (Web Serial API & GloveProcessor)](#4-găng-tay-cảm-biến-esp32-web-serial-api--gloveprocessor)
5. [Động cơ đồ họa 3D song song (Unity WebGL & Three.js Fallback)](#5-động-cơ-đồ-họa-3d-song-song-unity-webgl--threejs-fallback)
6. [Trọng tài đa phương thức, Vercel API & Hạ tầng UI/Kiểm thử](#6-trọng-tài-đa-phương-thức-vercel-api--hạ-tầng-uikiểm-thử)

---

## 1. Tổng quan kiến trúc & Bảng tra cứu nhanh

### 1.1 Triết lý Zero-Build Native ESM & Client-First

`kineverse-web` được xây dựng theo triết lý **Zero-Build Native ES Modules** (khai báo `"type": "module"` trong [`package.json`](../package.json), không dùng Webpack/Vite/Rollup — xem [`ADR-0001`](adr/0001-zero-build-native-esm.md)):

- **100% xử lý nặng chạy trên trình duyệt**: nhận diện bàn tay (`MediaPipe` + `Rust WASM`), giải mã giọng nói ngoại tuyến (`Whisper` trên `ONNX WASM`), hiểu ngôn ngữ tự nhiên (`Local NLU`), xử lý tín hiệu găng tay và render đồ họa 3D (`Unity WebGL` / `Three.js`) đều chạy ở client.
- **Triển khai tĩnh + Serverless nhẹ**: Vercel Edge CDN phân phối toàn bộ module JS thuần, model local, gói Unity WebGL nén Brotli (`.br`) và chỉ gánh 3 hàm Serverless nhẹ dưới `api/` (cung cấp danh mục mô hình, nhận log thực nghiệm và tổng hợp giọng nói Neural TTS).

### 1.2 Sơ đồ kiến trúc tổng thể

```mermaid
flowchart TB
    subgraph INPUT["Lớp 1 · Nguồn đầu vào (4 phương thức)"]
        M["Chuột & Bàn phím (Canvas trực tiếp)"]
        CAM["Webcam -> MediaPipe JS -> Rust WASM"]
        GLV["Găng tay ESP32 (Web Serial 115200 baud / Mock)"]
        MIC["Micro -> Hybrid STT (Web Speech / Whisper WASM) -> Local NLU"]
    end

    subgraph CTRL["Lớp 2 · Trọng tài & Điều phối"]
        LAB["LabController (js/lab-controller.js)"]
        SW["SceneHostSwitcher (js/scene-switcher.js)"]
    end

    subgraph ENGINE["Lớp 3 · Động cơ 3D (Hoán đổi nóng)"]
        UNI["UnitySceneHost (Unity WebGL KineverseBridge)"]
        THR["ThreeSceneHost (Three.js DragonScene3D)"]
    end

    subgraph CLOUD["Vercel Edge CDN & Serverless API"]
        API["api/models.js · api/experiment.js · api/tts.js"]
    end

    M --> UNI
    M --> THR
    CAM --> LAB
    GLV --> LAB
    MIC --> LAB
    LAB --> SW
    SW --> UNI
    SW --> THR
    LAB <--> API
    MIC <--> API
```

### 1.3 Bảng tra cứu Công nghệ ↔ Chức năng ↔ File nguồn

| Phân hệ | Chức năng chính | Công nghệ & Thuật toán lõi | File nguồn chính |
| :--- | :--- | :--- | :--- |
| **1. Nhận diện tay (Camera AI)** | Bắt 21 khớp tay ~30 FPS, phân loại 1 tay / 2 tay, kéo-thả & preview 60–120 FPS | MediaPipe Tasks Vision JS, `requestVideoFrameCallback`, Rust WASM (`OneEuro3D`, `OutlierGate`, `RubberBandDeadzone`, `PinchOnsetTracker`), `SpringCursor2D` (`smoothDamp1D`) | [`camera-hand.js`](../js/camera-hand.js), [`gesture-core.js`](../js/gesture-core.js), [`camera-mapping.js`](../js/camera-mapping.js), [`motion-smoother.js`](../js/motion-smoother.js), [`kineverse_core.js`](../pkg/kineverse_core.js) |
| **2. Giọng nói (Voice EN/VI)** | Thu âm, nhận dạng lai Online/Offline, hiểu lệnh đa mệnh đề, chống tự nghe & tạp âm | Web Speech API (`N-best`, `early-commit`), `AudioWorklet` + FIR Kaiser 49-tap, Transformers.js v3 (`PhoWhisper-tiny` / `whisper-tiny.en` WASM `q8`), `VoiceActivitySegmenter`, Local NLU (`Damerau-Levenshtein`, `viPhoneticKey`), Neural TTS + Web Audio Earcon | [`voice-control.js`](../js/voice-control.js), [`voice-nlu.js`](../js/voice-nlu.js), [`pcm-worklet.js`](../js/pcm-worklet.js), [`whisper-stt.js`](../js/whisper-stt.js), [`whisper-worker.js`](../js/whisper-worker.js), [`vietnamese-tts.js`](../js/vietnamese-tts.js), [`voice-earcon.js`](../js/voice-earcon.js), [`voice-hud.js`](../js/voice-hud.js) |
| **3. Găng tay ESP32** | Đọc cảm biến uốn 5 ngón & IMU 6 trục qua USB hoặc chế độ giả lập | Web Serial API (`115200 baud`, JSON line), Hiệu chuẩn động 5s, EMA + Hysteresis (`bendHi`/`bendLo`), Debounce khung ổn định, Vuốt IMU 2 trục có cooldown | [`glove-serial.js`](../js/glove-serial.js), [`glove-processor.js`](../js/glove-processor.js) |
| **4. Đồ họa 3D** | Lắp ghép 6 cụm chi tiết Cầu Rồng, xoay/thu phóng, chuyển engine không reload | Unity WebGL (`.br` Brotli, `SendMessage("KineverseBridge", ...)`), Three.js r170 (`OrbitControls`, Progressive Loading 3 tầng, Magnetic Snap), tổng hợp sự kiện Canvas & Parts Tray | [`unity-bridge.js`](../js/unity-bridge.js), [`unity-scene-host.js`](../js/unity-scene-host.js), [`unity-canvas-input.js`](../js/unity-canvas-input.js), [`synthetic-mouse.js`](../js/synthetic-mouse.js), [`scene-dragon.js`](../js/scene-dragon.js), [`three-scene-host.js`](../js/three-scene-host.js), [`scene-switcher.js`](../js/scene-switcher.js) |
| **5. Trọng tài & API** | Khóa xung đột đa phương thức, theo dõi tiến độ & xuất log NCKH | `LabController` + Telemetry, Vercel Serverless (`edge-tts-universal`, Google TTS fallback) | [`lab-controller.js`](../js/lab-controller.js), [`parts-catalog.js`](../js/parts-catalog.js), [`models.js`](../api/models.js), [`experiment.js`](../api/experiment.js), [`tts.js`](../api/tts.js) |
| **6. Giao diện & Kiểm thử** | Boot blueprint, popup ghim, Dark/Light theme, Fullscreen PiP, kiểm thử tự động | CSS Variables theme, Import Map CDN, Node Test Runner (`node --test`) | [`app.js`](../js/app.js), [`boot-screen.js`](../js/boot-screen.js), [`controls-panel.js`](../js/controls-panel.js), [`theme.js`](../js/theme.js), [`fullscreen.js`](../js/fullscreen.js), [`tests/`](../tests/) |

---

## 2. Nhận diện tay qua Camera AI & Pipeline chống rung 5 tầng

Phân hệ này được thiết kế để khắc phục triệt để 5 nguyên nhân gây rung con trỏ ở webcam 30 FPS: phóng đại nhiễu ra màn hình rộng, nhiễu trục Z làm mở bộ lọc XY, hiện tượng nhảy điểm neo khi chụm ngón (*pinch-dip*), giật bậc 30 Hz khi màn hình chạy 60–120 Hz, và sai lệch bước thời gian `dt`.

### 2.1 Công nghệ sử dụng

- **MediaPipe Tasks Vision JS (`HandLandmarker`)**: Nạp ngoại tuyến từ bundle `../vendor/mediapipe/vision_bundle.mjs` và tệp trọng số cục bộ [`models/hand_landmarker.task`](../models/hand_landmarker.task) (~7.8 MB), cấu hình `runningMode: "VIDEO"`, `numHands: 2`, ngưỡng `minHandDetectionConfidence: 0.6`, `minHandPresenceConfidence: 0.6`, `minTrackingConfidence: 0.55`. Tự động ưu tiên `delegate: "GPU"`, và chuyển về `"CPU"` nếu trình duyệt/thiết bị không hỗ trợ WebGL GPU delegate ([`js/camera-hand.js`](../js/camera-hand.js)).
- **Đồng bộ khung hình thực (`requestVideoFrameCallback`)**: Dùng `video.requestVideoFrameCallback` cùng `metadata.mediaTime` (fallback `video.currentTime` + `rAF` ở chu kỳ ~30 ms) để bỏ qua các khung hình lặp và truyền `dt` chuẩn xác cho bộ lọc phụ thuộc vận tốc.
- **Lõi toán học Rust WebAssembly (`pkg/kineverse_core_bg.wasm`)**: Biên dịch từ crate `rust-kineverse` bằng `wasm-pack --target web`, giao tiếp qua [`pkg/kineverse_core.js`](../pkg/kineverse_core.js) (`WasmHandPipeline`). Nếu WASM lỗi hoặc thiếu hàm `wasmhandpipeline_process_two_hands`, hệ thống tự chuyển mượt sang bản tương đương 1:1 bằng JavaScript (`JsFallbackPipeline` trong [`js/gesture-core.js`](../js/gesture-core.js)).
- **Ánh xạ vùng hoạt động (`camera-mapping.js`)**: Mở rộng vùng thao tác ở giữa khung hình camera ra toàn bộ `[0..1] x [0..1]` của viewport web thông qua thanh trượt độ nhạy `sensitivity` trong khoảng `[1.0..2.0]` (mặc định `1.35`).
- **Tách tần số dựng hình (`motion-smoother.js`)**: Dùng lò xo giảm chấn tới hạn `SpringCursor2D` (kết hợp nửa dự đoán vận tốc) và `LandmarkSkeletonSmoother` để nội suy lên 60–120 FPS độc lập với nhịp detect 30 FPS.

### 2.2 Sơ đồ luồng & Pipeline chống rung 5 tầng

```mermaid
flowchart LR
    V["Webcam (~30 FPS) + mediaTime thuc"] --> MP["MediaPipe HandLandmarker (21 khop x 2 tay)"]
    MP -->|"Luồng 1 & 2: Logic & Con trỏ"| ANC["Neo khop goc: 0.5*lm[5] + 0.25*lm[9] + 0.25*lm[0]"]
    ANC --> A["[A] OutlierGate (loc spike >0.10, size >25%)"]
    A --> B["[B] Active Zone Gain (sensitivity 1.35x)"]
    B --> C["[C] OneEuro3D (toc do chi tinh tren XY, tach Z)"]
    C --> D["[D] RubberBand Deadzone + PointerHistory + PinchOnsetTracker"]
    D --> E["[E] SpringCursor2D (smoothTime 0.042s, 60-120 FPS)"]
    E --> OUT["UI Cursor + LabController -> 3D Engine"]

    MP -->|"Luồng 3: Preview (độc lập)"| SK["LandmarkSkeletonSmoother (OneEuro2D + smoothTime 0.038s)"]
    SK --> CVS["Canvas Preview 60-120 FPS"]
```

### 2.3 Chi tiết cơ chế hoạt động từng tầng

1. **Điểm neo thống nhất tại khớp gốc & lòng bàn tay (`stablePointerAnchor`)**:
   - Thay vì đặt con trỏ ở đầu ngón trỏ (`lm[8]`) hay đổi sang trung điểm `(lm[4] + lm[8]) / 2` khi chụm (vốn gây nhảy cóc lúc nhấp/thả), hệ thống tính tâm cố định:
     $$P = 0.5 \cdot lm[5] + 0.25 \cdot lm[9] + 0.25 \cdot lm[0]$$
   - Tọa độ này giữ nguyên cho mọi trạng thái cử chỉ và trung bình cộng 3 khớp giúp giảm nhiễu cảm biến tại nguồn.
2. **Tầng `[A]` Lọc ngoại lai theo cổng dự đoán (`OutlierGate`)**:
   - Dự đoán vị trí hiện tại $\hat{p} = p_{t-1} + v_{t-1} \cdot dt$.
   - Tự động giữ giá trị dự đoán (tối đa **2 frame liên tiếp**) nếu xảy ra: sai số vị trí `err > 0.10`, kích thước bàn tay biến thiên quá `25%` trong 1 frame, hoặc đảo nhãn tay `Left/Right`. Đến frame thứ 3 mới reset sang vị trí mới để tránh độ trễ cố định (0 ms trễ ở trạng thái bình thường).
3. **Tầng `[B]` Ánh xạ Active Zone (`js/camera-mapping.js`)**:
   - Vùng biên bị co vào ở mỗi mép là `margin = 0.5 * (1 - 1 / s)` (tại `s = 1.35`, người dùng chỉ cần đưa tay từ `0.13` đến `0.87` khung camera là con trỏ đã quét trọn `[0..1]` mép web).
   - Công thức `remapAxis(v, s) = clamp(0.5 + (v - 0.5) * s, 0, 1)` được áp dụng trước các bộ lọc phi tuyến để ý nghĩa ngưỡng chết (px/độ lệch màn hình) bất biến khi người dùng đổi `sensitivity`. Tọa độ gốc `raw_pointer` vẫn được giữ riêng cho việc vẽ khung tay khớp với ảnh webcam.
4. **Tầng `[C]` `OneEuro3D` tách trục Z khỏi XY (`js/gesture-core.js`)**:
   - Tốc độ chuyển động chỉ tính trên mặt phẳng ảnh `speed = Math.hypot(dxF, dyF)` (bỏ `z` ra khỏi hàm cắt `cutoff = minCutoff + beta * speed`). Trục `z` (vốn rất nhiễu ở MediaPipe đơn cam) đi qua bộ lọc riêng `OneEuro1D(0.3, 0.5, 1.0)` nên rung theo chiều sâu không bao giờ làm "mở" bộ lọc `x, y` khi đang ngắm chi tiết nhỏ.
5. **Tầng `[D]` Deadzone dây kéo & Khóa ngược thời gian (`RubberBandDeadzone`, `PointerHistory`, `PinchOnsetTracker`)**:
   - `RubberBandDeadzoneJs`: giữ neo trong bán kính khóa `rIn = 0.005` khi tốc độ `< 0.08` kéo dài `150 ms`; khi tay bắt đầu di chuyển nhanh hơn, bán kính co dần về `0.30 * rIn` để đầu ra liên tục, không bị cảm giác "giật khựng" khi nhả khóa.
   - Chống *pinch-dip*: `PinchOnsetTrackerJs` lọc tỉ lệ chụm bằng `OneEuro1D(2.5, 8.0, 1.2)`. Khi thấy ngón cái & trỏ bắt đầu khép nhanh (`r < 0.60` và `drDt < -0.45`), nó đánh dấu vị trí `onsetPos` (giữ hiệu lực `0.30 s`) và siết `minCutoff` của con trỏ xuống. Khi lệnh `GRAB` kích hoạt, vị trí gắp lấy từ `onsetPos` (hoặc `history.atOrBefore(tSec - 0.085)` khi `RELEASE`), giữ con trỏ không bị trôi tụt lúc chụm/nhả ngón.
6. **Tầng `[E]` Nội suy lò xo & Tách luồng Preview (`js/motion-smoother.js`)**:
   - `SpringCursor2D` (dựa trên `smoothDamp1D` không vọt lố, `smoothTime = 0.042 s`) chạy trong vòng lặp `requestAnimationFrame` 60–120 Hz, kết hợp dự đoán nửa vận tốc $0.5 \cdot v \cdot \min(\Delta t, 0.033\text{ s})$ để biến bậc thang 30 FPS thành chuyển động trơn mượt.
   - `LandmarkSkeletonSmoother` dùng bộ lọc `OneEuro2DFilter(1.0, 6.0, 1.2)` + kẹp nhảy + lò xo `smoothTime = 0.038 s` riêng cho 21 điểm vẽ trên `#cam-preview`, tách biệt hoàn toàn khỏi pipeline con trỏ.
7. **Phân loại cử chỉ 1 tay, 2 tay & Tay giả lập (`Synthetic`)**:
   - **1 tay**: Kết hợp tỉ lệ duỗi so với gốc cổ tay, đốt PIP/DIP và độ thẳng vector 3D (`vecDot3D`) để loại tay nắm nhầm thành `OPEN_PALM`. Bao gồm: `OPEN_PALM -> ACTIVATE`, `PINCH -> GRAB/MOVE/RELEASE`, `FIST -> CANCEL` (miễn cooldown), `POINTING -> SELECT`, `TWO_FINGERS -> SWITCH_MODE`. Chuyển từ `FIST` sang `PINCH` bị chặn bởi **grace period 340 ms** + kiểm tra `looksLikeFist` để tránh gắp nhầm khi mới mở tay.
   - **2 tay**: Khi cả 2 tay cùng `PINCH`, `processTwoHands` tự động phát `RELEASE` cho thao tác 1 tay trước đó (nếu đang giữ vật), sau đó khóa trục thành `TWO_HAND_ZOOM` (`action: "SCALE"`) hoặc `TWO_HAND_ROTATE` (`action: "ROTATE"`).
   - **Tay giả lập (`Synthetic`)**: Khi chưa có webcam thật, `CameraHandController` hỗ trợ sinh quỹ đạo tay 21 khớp 3D chuẩn (`syntheticMode`) đi qua đúng pipeline WASM/JS để test hoặc thuyết trình.

### 2.4 Ví dụ minh họa từng bước: Gắp & kéo một chi tiết Cầu Rồng

1. Người dùng đứng trước webcam, chụm ngón cái (`lm[4]`) và ngón trỏ (`lm[8]`) đang đặt gần `"Đầu Rồng"` ở góc trái ảnh (`x = 0.25, y = 0.50`).
2. `requestVideoFrameCallback` bắt đúng khung hình mới tại `mediaTime = 12.400 s` (tránh lặp khung cũ), truyền 63 tọa độ `Float32Array` vào `gestureCore.process(...)`.
3. `stablePointerAnchor` tính điểm neo từ `lm[0], lm[5], lm[9]`, đi qua `OutlierGate` (hợp lệ), phóng theo `sensitivity = 1.35` (`0.5 + (0.25 - 0.5) * 1.35 = 0.1625`).
4. Ngay khoảnh khắc ngón bắt đầu chụm (`r < 0.60`, `drDt < -0.45`), `PinchOnsetTracker` ghi nhớ `onsetPos` trước khi tay bị tụt xuống. Khi đủ ngưỡng `PINCH`, hệ thống phát `{ action: "GRAB", position: onsetPos }` trúng chính xác `"Đầu Rồng"`.
5. Trong 30 frame/giây tiếp theo khi tay kéo sang phải, `MOVE` được phát kèm `dx, dy`; ở tầng hiển thị, `SpringCursor2D` nội suy tọa độ lên 60–120 nhịp/giây nên con trỏ và chi tiết `"Đầu Rồng"` trên màn hình trượt mượt mà không giật bậc.

---

## 3. Nhận diện giọng nói song ngữ EN/VI & Phản hồi đa kênh

Phân hệ giọng nói đạt được độ trễ cảm nhận gần bằng 0 với bộ ~50 từ khóa đóng (tiếng Việt và tiếng Anh), chạy được cả khi trực tuyến lẫn mất mạng mà không tranh chấp GPU với Unity WebGL hay MediaPipe.

### 3.1 Công nghệ sử dụng

- **Hybrid STT 2 tầng (`js/voice-control.js`)**:
  - **Tầng 1 (Online ưu tiên)**: **Web Speech API** (`SpeechRecognition` / `webkitSpeechRecognition`), bật `interimResults: true` và chấm danh sách `N-best` (`maxAlternatives = 2` khi Always Listen, `3` khi Bấm để nói). Khi lỗi `network` vượt `maxWebSpeechNetworkRetries = 1`, hoặc gặp `service-not-allowed` / `language-not-supported`, hệ thống tự động failover sang Whisper.
  - **Tầng 2 (Offline trong Web Worker — [`js/whisper-worker.js`](../js/whisper-worker.js))**: Nạp `@huggingface/transformers@3` với các ứng viên model:
    - Tiếng Anh (`en`): `onnx-community/whisper-tiny.en` (`q8` -> fallback `whisper-base.en` -> `fp32`).
    - Tiếng Việt (`vi`): `huuquyet/PhoWhisper-tiny` (`q8` -> fallback `onnx-community/whisper-tiny` `q8` -> `fp32`).
    - **Cố định chạy WASM 1 luồng (`numThreads = 1`, `allowWebGpu = false` mặc định)** cùng `return_timestamps: false` và `max_new_tokens: 32`. Việc không dùng WebGPU mặc định tránh các xung suy luận 100–400 ms gây tụt FPS cho Unity WebGL và MediaPipe.
- **Thu âm & Tiền xử lý tín hiệu (`js/pcm-worklet.js`, `js/whisper-stt.js`)**:
  - **AudioWorklet off-main-thread**: `PcmCaptureProcessor` (`pcm-capture-processor`) chạy trên luồng audio riêng, gom các khung 128 mẫu thành khối ~32 ms (`512` mẫu tại 16 kHz) truyền zero-copy qua `Transferable` (tự fallback `ScriptProcessor(4096)` nếu thiếu `AudioWorklet`).
  - **Khởi tạo Audio tối ưu**: ưu tiên `new AudioContext({ sampleRate: 16000 })`, tắt `autoGainControl: false` (tránh đẩy nhiễu nền lúc im lặng), và dùng `normalizeUtterance(..., { maxGain: 2.0 })` thay vì `4.0`.
  - **Lọc chống gập phổ (Anti-aliasing)**: hàm `resampleTo16k` khi hạ mẫu từ tần số `> 16 kHz` (như 48 kHz) áp dụng bộ lọc thông thấp **FIR Kaiser 49-tap** ($\beta = 8.0$, $f_c = 7100\text{ Hz}$, cache theo tần số mẫu nguồn) triệt tiêu nhiễu aliasing trên dải 8–16 kHz hơn 40 dB.
  - **VAD thích ứng & Ngắt im lặng động (`VoiceActivitySegmenter`)**: tự ước lượng nền ồn `noiseFloor` (hệ số nhân `2.6`), hỗ trợ `dynamicSilence: true` rút ngắn thời gian chờ dứt câu xuống `380 ms` cho lệnh ngắn (`voicedMs < 600 ms`) và giãn ra `750 ms` cho câu ghép dài (`voicedMs >= 1500 ms`), đồng thời lưu `lastVoicedRatio`.
  - **Chống bịa chữ bằng chỉ số (`isLikelyHallucination`)**: ngoài danh sách chuỗi rác (`WHISPER_HALLUCINATIONS`), bộ lọc loại kết quả khi tỷ lệ nén LZ77 `computeCompressionRatio > 2.4`, lặp cụm 1–2 từ từ 3 lần trở lên, mật độ tốc độ bất thường `> 10` từ/giây, hoặc tỷ lệ tiếng nói `voicedRatio < 0.15`.
- **Hiểu lệnh cục bộ 0 ms (`js/voice-nlu.js`)**:
  - Chuẩn hóa Unicode NFD bỏ dấu tiếng Việt, chuyển số bằng chữ EN/VI thành giá trị số, tách câu ghép qua từ nối (`splitClauses`), ghi nhớ chi tiết cuối để kế thừa đại từ (`nó`, `it`, `this`), khóa ngữ âm tiếng Việt (`viPhoneticKey` gộp `tr/ch`, `gi/d/r`, `x/s`, `l/n`, vần cuối), và khôi phục lỗi gõ/nghe bằng khoảng cách **Damerau-Levenshtein** (bảo vệ chỉ số chi tiết 1–4 để `mat cau 1` không nhảy nhầm thành `mat cau 2`).
- **Phản hồi đa kênh (`voice-earcon.js`, `voice-hud.js`, `vietnamese-tts.js`, `api/tts.js`)**:
  - Web Audio **Earcon** tổng hợp âm sin tức thì 0 ms (`playStart`, `playCommit`, `playError`).
  - **Floating Voice HUD** hiển thị trạng thái sóng âm và chip gợi ý lệnh tiếp theo (`getFollowupSuggestions`).
  - **Neural TTS** gọi `/api/tts` (`edge-tts-universal`: `vi-VN-HoaiMyNeural` / `en-US-JennyNeural`), tự fallback Google Translate TTS và `window.speechSynthesis` cùng bộ nhớ đệm LRU Blob URL (tối đa 48 câu).

### 3.2 Sơ đồ luồng đường ống Giọng nói Lai (Hybrid Voice Pipeline)

```mermaid
flowchart TB
    MIC["Micro (AGC off, ưu tiên 16 kHz)"] --> STT{"Hybrid STT"}
    STT -->|"Tầng 1: Online"| WS["Web Speech API (interimResults + N-best 2/3)"]
    STT -->|"Tầng 2: Offline / Fallback"| AW["AudioWorklet 32ms -> FIR Kaiser 49-tap -> VAD Động"]
    AW --> WH["Web Worker: PhoWhisper-tiny / Whisper-tiny.en (WASM q8)"]
    WH --> HAL["Loc bia chu (LZ77 >2.4, >10 tu/s, VAD <0.15)"]

    WS -->|"Chon N-best / Early-commit"| NLU["Local NLU 0ms (js/voice-nlu.js)"]
    HAL --> NLU

    NLU --> GATE{"Always Listen Gate & Chong tu nghe TTS"}
    GATE -->|"Hợp lệ"| ARB["LabController -> SceneHostSwitcher (Unity / Three.js)"]
    GATE -->|"Tạp âm / Echo TTS"| IGN["Im lặng bỏ qua (HUD giu listening)"]
    ARB --> UX["Voice HUD + Earcon 0ms + Neural TTS (track lastEndedAt)"]
```

### 3.3 Cơ chế an toàn: Always Listen Gate, N-best, Early-commit & Chống tự nghe TTS

- **Chấm N-best (`selectBestAlternative`)**: Câu ở hạng `k = 0` được ưu tiên tuyệt đối nếu parse chính xác (`exactOnly: true`). Chỉ cứu các phương án phụ `k > 0` khi: hạng 0 không parse chính xác, phương án `k` phải khớp chính xác 100% (cấm fuzzy cho rank phụ), và **tuyệt đối không ghi đè nếu chữ số khác nhau** (ví dụ hạng 0 là `"xoay 90..."`, hạng 1 là `"xoay 19 độ"` -> giữ nguyên `90`).
- **Early-commit an toàn (`canEarlyCommitInterim` & `extractRemainingTail`)**:
  - Chặn early-commit nếu câu còn dở từ nối (`rồi`, `và`, `and`, `then`), thiếu đối tượng/tham số, kết thúc bằng tiền tố danh từ ghép (`mat`, `nhip`, `deck`, `tru`), hoặc kết thúc bằng **số trơ chưa có đơn vị** trên lệnh xoay/thu phóng (chặn `"xoay 30"`, chỉ cho phép `"xoay 30 độ"` hoặc `"rotate 90 degrees"`).
  - Các lệnh xoay/thu phóng có chứa số phải giữ nguyên cấu trúc hành động qua **2 sự kiện `interim` liên tiếp** mới được thực thi sớm; khi `isFinal` về, `extractRemainingTail` cắt bỏ vế đã chạy để chỉ thực thi phần đuôi còn lại.
- **Always Listen Gate (`evaluateAlwaysListenGate`)**: Chế độ Luôn nghe kiểm tra câu `<= 12` từ, có hành động thực (loại `type: "none"`), tỉ lệ phủ từ vựng miền `>= 0.78` (nới xuống `0.55` trong cửa sổ chú ý `attentionWindowMs = 7000 ms` sau 1 lệnh thành công). Hội thoại xung quanh hay câu rác không hợp lệ bị **im lặng bỏ qua** (không phát TTS báo lỗi, không kêu earcon lỗi).
- **Chống vòng lặp tự nghe TTS**: [`js/vietnamese-tts.js`](../js/vietnamese-tts.js) ghi nhận `lastEndedAt` và `lastSpokenText`. [`js/voice-control.js`](../js/voice-control.js) khóa nhận kết quả trong suốt thời gian loa đọc cộng thêm khoảng trễ **`ttsHoldoffMs = 300 ms`** sau `lastEndedAt`, và dùng **`isTextEcho`** loại bỏ các transcript có độ trùng lặp token `> 0.6` với câu TTS vừa phát trong vòng 4 giây.

### 3.4 Ví dụ minh họa từng bước

1. **Tình huống A — Câu ghép tiếng Việt qua Web Speech Early-commit**:
   - Người dùng nói: *"phóng to đầu rồng rồi xoay 180 độ"*.
   - Ở khoảnh khắc nói tới `"phóng to đầu rồng"`, không có từ nối cuối câu -> `canEarlyCommitInterim` trả `true`, chờ `350 ms` (`earlyCommitMs`) không thấy từ mới -> thực thi ngay lệnh `scale up dragon head` (`part: 5, amount: 25`) trước cả khi Web Speech kết thúc phiên nói.
   - Khi người dùng nói tiếp xong vế sau, `isFinal` trả `"phóng to đầu rồng rồi xoay 180 độ"`. `extractRemainingTail` đối chiếu vế đã commit, tách ra `"xoay 180 do"` và thực thi tiếp `{ type: "rotate", direction: "cw", amount: 180 }`.
2. **Tình huống B — Always Listen trong phòng ồn & tự nghe TTS**:
   - Người đứng cạnh nói *"hôm nay mọi người hãy phóng to đầu rồng"*: `evaluateAlwaysListenGate` tính tỉ lệ từ vựng miền `< 0.78` -> im lặng bỏ qua, HUD giữ trạng thái nghe bình thường.
   - Ngay sau một lệnh thành công, hệ thống đọc *"Phóng to đầu rồng 25%."* Nếu micro bắt lại tiếng đuôi loa *"đầu rồng 25%"*, hoặc bị rơi vào khoảng `300 ms` sau `lastEndedAt` hoặc bị `isTextEcho` bắt tỉ lệ trùng `> 0.6` -> bị chặn hoàn toàn.
3. **Tình huống C — Mất mạng chuyển sang Whisper WASM**:
   - Khi Web Speech báo lỗi `network` quá 1 lần, `VoiceSession` tự đổi backend sang `"whisper"`. Audio đi qua `pcm-worklet.js` (32 ms) -> `resampleTo16k` (FIR Kaiser 49-tap) -> `VoiceActivitySegmenter` -> worker WASM `PhoWhisper-tiny (q8)` -> lọc `isLikelyHallucination` -> `Local NLU` -> thực thi bình thường trên cảnh 3D.

---

## 4. Găng tay cảm biến ESP32 (`Web Serial API` & `GloveProcessor`)

Phân hệ này cho phép kết nối trực tiếp phần cứng găng tay tự chế dùng vi điều khiển ESP32 thông qua trình duyệt Chrome/Edge mà không cần cài driver hay server trung gian.

### 4.1 Công nghệ sử dụng

- **Web Serial API (`115200 baud`)**: [`js/glove-serial.js`](../js/glove-serial.js) mở cổng COM qua `navigator.serial.requestPort()`, đọc luồng ký tự qua `TextDecoderStream`, tách từng dòng JSON có dạng `{"f": [f0, f1, f2, f3, f4], "imu": [ax, ay, az, gx, gy, gz]}`.
- **DSP tách biệt DOM (`GloveProcessor` trong [`js/glove-processor.js`](../js/glove-processor.js))**: Thiết kế thuần JavaScript nhận xung nhịp thời gian (`nowMs`) để kiểm thử xác định trong Node.js.
- **Chế độ giả lập tích hợp (`Glove Mock` & 5 Sliders)**: Tích hợp ngay trong `GloveController` (`startMock()` xoay vòng 5 tư thế mỗi ~1.1–1.5s, `applyManualCurls()` nhận 5 thanh trượt ngón tay, `triggerImuSwipe()` thử vuốt IMU) phục vụ thuyết trình khi không cắm găng tay vật lý.

### 4.2 Cơ chế xử lý tín hiệu

```mermaid
flowchart LR
    SER["ESP32 USB (115200 baud) JSON f[5], imu[6]"] --> CAL["Hiệu chuẩn [lo..hi] (5s, >=15 mẫu, span >=250)"]
    CAL --> NORM["Chuẩn hóa [0..1] -> Lọc EMA (alpha = 0.4)"]
    NORM --> HYS["Trễ Hysteresis (bendHi = 0.60, bendLo = 0.45)"]
    HYS --> PAT["classifyGlovePattern (5 tư thế ngón tay)"]
    PAT --> DEB["Debounce >= 3 frame ổn định + Cooldown (250-500ms)"]
    SER --> IMU["IMU 2 trục (ngưỡng >= 180, cooldown 700ms)"]
    DEB --> EVT["Event -> LabController -> SceneHost"]
    IMU --> EVT
```

1. **Hiệu chuẩn tự động 5 giây (`startCalibration`)**: Thu thập các gói ADC thô (mặc định `lo = 800, hi = 3000`); nếu sau 5s có đủ `>= 15` mẫu và biên độ co duỗi từng ngón `>= 250`, cập nhật dải đo cá nhân hóa theo bàn tay từng người dùng.
2. **Làm mượt EMA & Chống rung nhấp nháy**: Giá trị chuẩn hóa `[0..1]` đi qua lọc trung bình trượt hàm mũ (`alpha = 0.4`), rồi mới đưa vào bộ trễ 2 ngưỡng: chỉ tính ngón đã gập (`bent = true`) khi vượt `0.60` (`bendHi`) và chỉ duỗi lại (`bent = false`) khi hạ dưới `0.45` (`bendLo`).
3. **Phân loại tư thế & Miễn cooldown cho lệnh an toàn**:
   - `OPEN_PALM` (`!ix && !md && !rg && !pk`) -> `ACTIVATE`
   - `FIST` (`ix && md && rg && pk`) -> `CANCEL`
   - `PINCH` (`th && ix && !md && !rg && !pk`) -> `GRAB` (sau đó phát `MOVE` với `moveIntervalMs = 50 ms`, `moveDeadzone = 0.004`, và phát `RELEASE` khi nhả)
   - `POINTING` (`!ix && md && rg && pk`) -> `SELECT`
   - `TWO_FINGERS` (`!ix && !md && rg && pk`) -> `SWITCH_MODE`
   - Tư thế ứng viên phải giữ liên tục **`3` khung (`stableFrames`)**. Các hành động khẩn cấp (`RELEASE`, `CANCEL`, `RESET`) **được miễn cooldown** để luôn phản hồi tức thì.
4. **Vuốt IMU 2 trục**: Phát hiện gia tốc góc vượt ngưỡng `imuThreshold = 180` tạo các lệnh điều hướng `MOVE_LEFT`, `MOVE_RIGHT`, `MOVE_UP`, `MOVE_DOWN` với thời gian nghỉ chống lặp `imuCooldownMs = 700 ms`.

### 4.3 Ví dụ minh họa

- Người dùng đeo găng tay kết nối USB, nhấn hiệu chuẩn 5 giây rồi thực hiện động tác **chụm ngón cái & ngón trỏ**.
- ESP32 gửi các dòng JSON như `{"f":[2650,2700,900,920,880],"imu":[0,0,1,0,0,0]}`.
- Sau khi chuẩn hóa theo `[800..3000]` thành `[0.84, 0.86, 0.04, 0.05, 0.04]` và qua lọc EMA, 2 ngón đầu vượt `0.60` (`th=true, ix=true`) còn 3 ngón sau dưới `0.45`.
- Khi giữ ổn định đúng 3 khung liên tiếp (`~120 ms`), `GloveProcessor` phát sự kiện `{ source: "glove", action: "GRAB", gesture: "PINCH" }` đưa vào `LabController`.

---

## 5. Động cơ đồ họa 3D song song (Unity WebGL & Three.js Fallback)

`kineverse-web` hỗ trợ song song hai bộ render 3D thông qua giao diện chung **`SceneHost`** để vừa chạy được bản dựng chuyên nghiệp từ Unity, vừa có phương án dự phòng nhẹ tức thì bằng Three.js.

### 5.1 Công nghệ sử dụng

- **Unity WebGL (`js/unity-bridge.js`, `js/unity-scene-host.js`, [`ADR-0002`](adr/0002-unity-webgl-fixed-contract.md))**:
  - Đọc `./unity-build/manifest.json` để nạp bản build Unity đã nén Brotli (`.data.br`, `.wasm.br`, `.framework.js.br` được `vercel.json` gắn header `Content-Encoding: br` & `application/wasm`).
  - Giao tiếp JS → C# qua `instance.SendMessage("KineverseBridge", ...)` với 3 hàm cố định (`OnWebControlMode`, `OnWebPointer`, `OnWebCommand`) và chiều ngược C# → JS qua `window.KineverseWebHost` (`onUnityReady`, `onUnityState`).
  - **Tổng hợp input cho Unity build cố định**: Vì không phải lúc nào cũng rebuild lại code C# trong Unity, [`js/unity-canvas-input.js`](../js/unity-canvas-input.js) tổng hợp sự kiện `PointerEvent` / `MouseEvent` / `KeyboardEvent` trực tiếp lên `#unity-canvas` (nhấn `Q/E` xoay ±15°, `S + +/-` thu phóng ±5%, giữ chuột phải xoay...) để lệnh giọng nói điều khiển được Unity hoàn chỉnh. Riêng khay **Parts Tray** của Unity được điều khiển bằng cử chỉ tay thông qua [`js/synthetic-mouse.js`](../js/synthetic-mouse.js) (tính toán vùng hit-box theo `CanvasScaler 1920x1080`).
- **Three.js Fallback (`js/scene-dragon.js`, `js/three-scene-host.js`)**:
  - Sử dụng **Three.js r170** nạp qua `<script type="importmap">` từ CDN cùng `OrbitControls`.
  - Hỗ trợ **Progressive Loading 3 tầng**: Tầng 1 (0 ms) dựng phòng Lab, bàn thí nghiệm và khung bóng mờ (Ghost) đích lắp; Tầng 2 nạp cụm Cầu (`pillars`, `deck_1`, `deck_2`); Tầng 3 nạp cụm Rồng (`dragon_body`, `dragon_head`, `dragon_tail`).
  - Khi kéo gần vị trí đích, chi tiết có **Magnetic Snap** hút khớp vị trí chính xác và nội suy mượt bằng `smoothDamp1D`. Cho phép đổi 3 môi trường (`lab`, `river`, `studio`) và theme sáng/tối đồng bộ.
- **Chuyển đổi động cơ nóng (`js/scene-switcher.js`) & Danh mục chuẩn (`js/parts-catalog.js`)**:
  - `SceneHostSwitcher` bọc `SceneHost` hiện hoạt; khi người dùng chuyển giữa `"unity"` và `"three"`, nó tạm dừng host cũ (`setPaused(true)`), hủy thao tác dở dang (`cancelTransientInput()`), đồng bộ nguồn điều khiển & theme cho host mới mà **không cần tải lại trang**.
  - Cả Voice NLU, Parts Tray, Three.js và API đều dùng chung bảng hằng `PARTS` 8 chi tiết chuẩn hóa trong [`js/parts-catalog.js`](../js/parts-catalog.js).

### 5.2 Sơ đồ điều phối 2 động cơ 3D

```mermaid
flowchart LR
    CMD["Lệnh thống nhất (Chuột / Tay / Găng / Voice)"] --> SW["SceneHostSwitcher (js/scene-switcher.js)"]
    SW -->|"engine = unity"| UHOST["UnitySceneHost"]
    SW -->|"engine = three"| THOST["ThreeSceneHost"]

    UHOST -->|"Cử chỉ tay / Con trỏ"| UB["UnityHostBridge (SendMessage KineverseBridge)"]
    UHOST -->|"Lệnh Voice / Khay Parts"| UC["unity-canvas-input.js & synthetic-mouse.js"]
    UB --> UCAV["#unity-canvas (WebGL Brotli)"]
    UC --> UCAV

    THOST -->|"setControlSource / handleAiCommand / performVoiceAction"| SD["DragonScene3D (Three.js r170 + OrbitControls)"]
```

### 5.3 Ví dụ minh họa: Một lệnh `"đặt đầu rồng"` trên 2 động cơ

1. Voice NLU trả về `{ type: "place", part: 5 }` (tương ứng `"Đầu Rồng"`).
2. `SceneHostSwitcher.performVoiceAction(...)` chuyển xuống host đang bật:
   - **Nếu đang ở `ThreeSceneHost`**: tra từ điển `partByIndex(5)` lấy `threePieceId = "dragon_head"`, gọi trực tiếp `scene.placePartById("dragon_head")` để đưa Đầu Rồng vào vùng thao tác.
   - **Nếu đang ở `UnitySceneHost`**: tính tọa độ ô thứ `5` trong khay Parts (`1920x1080`, `match 0.5`), dùng `synthetic-mouse.js` / `unity-canvas-input.js` tổng hợp chuỗi nhấn giữ mở khay + kéo-thả chi tiết thứ 5 vào giữa `#unity-canvas` (`x = 0.5, y = 0.5`), rồi cập nhật trạng thái `placed.set(5, ...)` cho HUD.

---

## 6. Trọng tài đa phương thức, Vercel API & Hạ tầng UI/Kiểm thử

### 6.1 Trọng tài đa phương thức (`LabController` — [`js/lab-controller.js`](../js/lab-controller.js))

`LabController` là module điều phối thuần (không chạm DOM) đảm bảo 4 kênh nhập không giẫm chân nhau:

- **Quản lý nguồn chủ đạo**: Chỉ 1 nguồn (`mouse`, `camera`, hoặc `glove`) được phép đẩy lệnh tại một thời điểm (chuyển nhanh bằng phím `1 / 2 / 3`).
- **Ưu tiên Giọng nói (`voiceBusy`)**: Khi `VoiceSession` đang thực thi một chuỗi lệnh đa mệnh đề (`onBusyChange(true)`), `LabController` đặt `voiceBusy = true` và tạm chặn chuyển tiếp toàn bộ sự kiện `MOVE/GRAB` từ camera hay găng tay để không làm hỏng phép xoay/thu phóng chính xác của giọng nói.
- **Bảo vệ khi tay lơ lửng trên UI Parts (`dwellOverParts`)**: Nếu con trỏ tay đang nằm ở vùng khay chi tiết (`Parts UI`), `handleCameraResult` tự động chặn các lệnh tạo/chọn mới trong cảnh 3D nhưng **vẫn cho phép `RELEASE` và `CANCEL` đi qua** để không bao giờ bị "kẹt vật đang kéo".
- **Thu thập Telemetry NCKH**: Lưu cửa sổ trượt 60 mẫu thời gian tính toán của lõi Rust WASM (`elapsedUs`), nguồn điều khiển đang dùng, engine đồ họa và số bước hoàn thành lắp ghép để xuất file JSON (`buildTelemetryPayload`) hoặc gửi về `/api/experiment`.

### 6.2 Ba Vercel Serverless API (`api/`)

| Endpoint | Phương thức | Công nghệ & Vai trò | File nguồn |
| :--- | :--- | :--- | :--- |
| `/api/models` | `GET` | Trả về JSON danh sách mô hình (hiện là Cầu Rồng 6 bước lắp ghép) và cấu hình Progressive Loading, cache CDN 60s (`s-maxage=60`). | [`api/models.js`](../api/models.js) |
| `/api/experiment` | `GET`, `POST` | Nhận log thực nghiệm JSON từ nút **Xuất Log / Gửi báo cáo**, chuẩn hóa và trả về tóm tắt cấu hình thử nghiệm (`summary`). | [`api/experiment.js`](../api/experiment.js) |
| `/api/tts` | `GET`, `POST` | Tổng hợp giọng đọc Neural tiếng Việt (`vi-VN-HoaiMyNeural`, `vi-VN-NamMinhNeural`) và tiếng Anh (`en-US-JennyNeural`, `en-US-GuyNeural`) qua `edge-tts-universal`, tự động fallback sang Google Translate TTS (`tl=vi` / `tl=en`) khi Edge TTS lỗi. | [`api/tts.js`](../api/tts.js) |

### 6.3 Hạ tầng Giao diện, Tiện ích & Kiểm thử tự động

- **Màn hình Boot Blueprint (`js/boot-screen.js`)**: `BootProgressModel` theo dõi tiến trình tuần tự `0% -> 100%` qua từng pha nạp WASM, tải dữ liệu Unity (`0..90%`), biên dịch shader (`90..98%`) và sẵn sàng (`100%`), kèm carousel mẹo điều khiển theo từng chế độ.
- **Khung điều khiển linh hoạt (`js/controls-panel.js`) & Giao diện Sáng/Tối (`js/theme.js`)**: Hỗ trợ ghim cố định cột bên (`isDocked`) hoặc mở dạng popup nổi, chuyển đổi theme `light` / `dark` lưu bền vững trong `localStorage` (`spacemotion.controlsPinned`, `spacemotion.theme`).
- **Toàn màn hình & Picture-in-Picture (`js/fullscreen.js`)**: Giữ tỉ lệ khung 16:10 khi phóng toàn màn hình Unity kèm cửa sổ PiP xem trước webcam ở góc màn hình.
- **Bộ kiểm thử tự động Zero-Dependency (`tests/*.test.js`)**: Sử dụng trực tiếp `node:test` và `node:assert/strict` (không cài thêm framework ngoài), kiểm chứng toàn bộ lõi logic tách DOM:
  - [`gesture-core.test.js`](../tests/gesture-core.test.js): `OneEuro3D`, tách XY/Z, độ rung tay đứng yên (`RMS < 0.001`), Grace Period `FIST->PINCH` 340 ms, khóa trục 2 tay và fallback khi WASM thiếu hàm.
  - [`motion-smoother.test.js`](../tests/motion-smoother.test.js): `smoothDamp1D`, nội suy 60 FPS `SpringCursor2D`, làm mượt 21 khớp `LandmarkSkeletonSmoother`.
  - [`camera-mapping.test.js`](../tests/camera-mapping.test.js): chuẩn hóa biên Active Zone 4 mép và lưu nhạy `sensitivity`.
  - [`voice-session.test.js`](../tests/voice-session.test.js) & [`parts-catalog-and-nlu.test.js`](../tests/parts-catalog-and-nlu.test.js): NLU song ngữ, đại từ, fuzzy/ngữ âm, N-best, Always Listen Gate, holdoff & `isTextEcho`, early-commit & failover sang Whisper.
  - [`whisper-stt.test.js`](../tests/whisper-stt.test.js): lọc thông thấp FIR Kaiser 49-tap (>40 dB suy giảm tại 12 kHz), `VoiceActivitySegmenter` (`dynamicSilence`), và `isLikelyHallucination`.
  - [`tts.test.js`](../tests/tts.test.js), [`voice-hud-and-earcon.test.js`](../tests/voice-hud-and-earcon.test.js), [`glove-processor.test.js`](../tests/glove-processor.test.js), [`lab-controller.test.js`](../tests/lab-controller.test.js), [`scene-switcher.test.js`](../tests/scene-switcher.test.js), [`boot-screen.test.js`](../tests/boot-screen.test.js), [`controls-panel.test.js`](../tests/controls-panel.test.js), [`theme.test.js`](../tests/theme.test.js).
