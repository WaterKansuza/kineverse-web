# Tài liệu Bổ sung Thuyết trình Bảo vệ NCKH · SpaceMotion
## Phân hệ Điều khiển Giọng nói Song ngữ & Không độ trễ cảm nhận (Browser-Native Voice Control)

> Tài liệu này được biên soạn theo cấu trúc **3 slide chuyên sâu (~2–3 phút trình bày)** để ghép trực tiếp vào bộ slide tổng thể của dự án **SpaceMotion (`spacemotion-web`)**, kèm **Kịch bản Demo trực tiếp 100% Tiếng Việt (`VI/VI`)** và **10 câu hỏi phản biện hội đồng NCKH**. Toàn bộ thông số kỹ thuật đối chiếu trực tiếp từ mã nguồn thực tế trong `kineverse-web`.

---

## Phần I · Nội dung 3 Slide Bổ sung

### Slide 1 · Kiến trúc Đường ống Giọng nói Lai (Hybrid Voice Pipeline)

#### 1. Nội dung ngắn gọn đưa lên Slide
- **Tiêu đề:** Điều khiển Giọng nói Lai 100% Trình duyệt (`Zero-GPU-Server`)
- **Mục tiêu:** Ra lệnh tự nhiên không cần chạm (kết hợp cùng Chuột, Camera AI & Găng tay ESP32) trên cả **Unity WebGL** và **Three.js**.
- **3 lớp kiến trúc chính:**
  1. **Thu nhận & Nhận dạng lai (`Hybrid STT`):** Ưu tiên **Web Speech API** (tốc độ cao) → tự động chuyển dự phòng sang **Transformers.js v3 (`PhoWhisper-tiny` / `Whisper-tiny.en`)** chạy trong **Web Worker** (tăng tốc **WebGPU**, fallback **ONNX WASM 1 luồng**).
  2. **Hiểu lệnh tại chỗ (`Local NLU · 0 ms`):** Phân tích đa mệnh đề, kế thừa ngữ cảnh đại từ và chuẩn hóa danh mục 8 chi tiết Cầu Rồng trực tiếp trên client.
  3. **Điều phối & Phản hồi tức thì:** Trọng tài **`LabController`** khóa xung đột đa phương thức → thực thi qua **`SceneHostSwitcher`** (Unity WebGL / Three.js) → phản hồi đa kênh (**Voice HUD + Earcon 0 ms + Neural TTS**).

#### 2. Sơ đồ luồng đưa lên Slide (Mermaid)

```mermaid
flowchart LR
    Mic["Micro (Web Audio API)"] --> STT{"Hybrid STT"}
    STT -->|"Tầng 1 (Online)"| WS["Web Speech API (interimResults)"]
    STT -->|"Tầng 2 (Offline / Fallback)"| WH["Web Worker: PhoWhisper-tiny / Whisper-tiny.en (WebGPU / WASM)"]
    WS --> NLU["Local NLU 0 ms (js/voice-nlu.js)"]
    WH --> NLU
    NLU --> ARB["LabController + SceneHostSwitcher"]
    ARB -->|"Động cơ 1"| UNI["Unity WebGL (unity-canvas-input.js)"]
    ARB -->|"Động cơ 2"| THR["Three.js (DragonScene3D)"]
    NLU --> UX["Phản hồi tức thì: Voice HUD + Earcon 0 ms + Edge/Google TTS"]
```

#### 3. Gợi ý bố cục Slide 1
- Đặt sơ đồ khối ngang ở trung tâm chiếm ~60% chiều ngang slide.
- Bên dưới đặt 3 thẻ ngang ngắn gọn: **Hybrid STT (Online + Offline)** · **Local NLU (0 ms)** · **Dual-Engine Output (Unity & Three.js)**.

#### 4. Lời dẫn thuyết trình (~50 giây)
> *"Bên cạnh Chuột, Camera AI và Găng tay ESP32, nhóm em đã tích hợp hoàn chỉnh phân hệ **Điều khiển giọng nói song ngữ** chạy ngay trên trình duyệt mà không cần thuê server GPU.*
>
> *Hệ thống sử dụng kiến trúc **Hybrid STT hai tầng**: mặc định dùng **Web Speech API** cho tốc độ phản hồi nhanh nhất; nhưng nếu mất mạng hoặc trình duyệt chặn dịch vụ đám mây, hệ thống tự động chuyển sang mô hình **PhoWhisper-tiny** cho tiếng Việt và **Whisper-tiny.en** cho tiếng Anh chạy cục bộ bên trong **Web Worker** thông qua **Transformers.js v3** — ưu tiên tăng tốc **WebGPU** và dự phòng **ONNX WASM**.*
>
> *Văn bản sau nhận dạng được đưa thẳng qua bộ hiểu lệnh cục bộ (**Local NLU**) xử lý trong **0 mili-giây** rồi qua lớp trừu tượng **SceneHostSwitcher**, nên một câu lệnh giọng nói điều khiển được đồng nhất trên cả mô hình **Unity WebGL** lẫn **Three.js**."*

---

### Slide 2 · 4 Kỹ thuật Cốt lõi Giảm Độ trễ & Khử Lỗi Nhận dạng

#### 1. Nội dung ngắn gọn đưa lên Slide
- **Tiêu đề:** Tối ưu Độ trễ Thực & Độ tin cậy Giọng nói Tiếng Việt
- **4 trụ cột kỹ thuật:**
  1. **Early-Commit (~350 ms) & Cắt phần đuôi (`js/voice-control.js`):** Bật `interimResults`, chốt chạy sớm khi câu lệnh đơn hoàn chỉnh đứng yên `350 ms` thay vì đợi trình duyệt chốt câu (`1–1.8 s`); hàm `extractRemainingTail` tự tách vế nối tiếp nếu người dùng nói tiếp câu ghép.
  2. **VAD thích ứng nền & Whisper tối ưu (`js/whisper-stt.js`, `js/whisper-worker.js`):** Lấy mẫu lại **16 kHz** (`resampleTo16k`), chuẩn hóa biên độ, **VAD tự nâng ngưỡng theo tiếng ồn nền** (`noiseMultiplier = 2.6`, `silenceEndMs = 550 ms`, `preRollMs = 300 ms`), giới hạn `max_new_tokens: 32` và lọc ảo giác (`cleanWhisperTranscript`).
  3. **Sửa lỗi NLU tiếng Việt (`js/voice-nlu.js`):** Kết hợp chuẩn hóa ngữ âm vùng miền **`viPhoneticKey`** (`tr/ch`, `gi/r/d`, `l/n`, `x/s`) với khoảng cách **`Damerau–Levenshtein`**, kèm bộ khóa bảo vệ chỉ số chi tiết (`1..4`) để không nhận nhầm giữa *Mặt cầu 1* và *Mặt cầu 2*.
  4. **Chế độ "Luôn nghe" chống dội loa & HUD 5 trạng thái (`js/voice-hud.js`, `js/voice-earcon.js`):** Tự động khóa nhận lệnh khi loa TTS đang phát (`isSpeaking` + safety guard), phát âm báo **Web Audio Earcon 0 ms**, và hiển thị trực tiếp **Voice HUD** (sóng âm mic, chữ live, spinner giải mã, chip gợi ý bước tiếp) trước khi tự quay lại trạng thái nghe sau `1800 ms`.

#### 2. Gợi ý bố cục Slide 2
- Chia lưới **2×2 ô** cân đối: Ô 1 (*Early-Commit 350 ms*), Ô 2 (*Adaptive VAD 550 ms*), Ô 3 (*Damerau–Levenshtein + Ngữ âm VI*), Ô 4 (*Always Listen + Echo Guard & Earcon 0 ms*).
- Góc phải mỗi ô để 1 con số nổi bật (`350 ms`, `550 ms`, `0 ms NLU`, `0 ms Earcon`).

#### 3. Lời dẫn thuyết trình (~55 giây)
> *"Khi đưa điều khiển giọng nói vào thực tế phòng lab, nhóm gặp hai bài toán lớn: **độ trễ chờ chốt câu** khiến người dùng tưởng hệ thống bị treo, và **lỗi nhận dạng tiếng Việt** khi nói giọng vùng miền hoặc trong phòng ồn.*
>
> *Để giải quyết, thứ nhất ở tầng Web Speech, tụi em cài đặt cơ chế **Early-Commit 350 mili-giây**: ngay khi chuỗi nhận dạng tạm thời đã khớp một lệnh hoàn chỉnh và không kết thúc bằng từ nối, lệnh được thực thi ngay mà không cần đợi chốt câu; nếu người dùng nói nối thêm vế sau, hệ thống tự cắt phần đã chạy để thực thi phần đuôi. Với Whisper cục bộ, tụi em viết bộ phân đoạn giọng nói **VAD thích ứng theo tiếng ồn nền** cắt im lặng ở mốc **550 ms**.*
>
> *Thứ hai ở tầng NLU, tụi em kết hợp thuật toán **Damerau–Levenshtein** và quy tắc gấp âm tiếng Việt **`viPhoneticKey`** giúp phục hồi các lỗi nghe nhầm như phát âm `r/d`, `l/n`, đồng thời vẫn khóa chặt số thứ tự chi tiết `1` đến `4`.*
>
> *Cuối cùng, chế độ **Luôn nghe** tích hợp bộ lọc chống nghe lại tiếng loa của chính hệ thống và phản hồi **Voice HUD + âm báo Web Audio 0 ms**, giúp người dùng tương tác liên tục nhiều lệnh mà không cần bấm lại micro."*

---

### Slide 3 · Trình diễn Song ngữ, Đồng bộ Đa phương thức & Kiểm chứng

#### 1. Nội dung ngắn gọn đưa lên Slide
- **Tiêu đề:** Trình diễn Tự nhiên, Không xung đột & Kiểm chứng Hệ thống
- **Bảng năng lực câu lệnh Tiếng Việt (8 chi tiết Cầu Rồng · Đa mệnh đề):**

| Nhóm thao tác | Ví dụ câu lệnh tự nhiên | Cơ chế thực thi phía dưới |
|---|---|---|
| **Đặt / Chọn chi tiết** | *"Đặt đầu rồng"*, *"Chọn mặt cầu 2"* | Gọi `PlaceAtCentre` hoặc click phải chọn đúng chi tiết |
| **Biến đổi tỉ lệ / góc** | *"Phóng to đầu rồng 30%"*, *"Xoay 360 độ"* | Giữ phím `S` + `+`/`-` hoặc lặp `Q`/`E` trên Unity / biến đổi trực tiếp Three.js |
| **Di chuyển không gian** | *"Di chuyển thân rồng sang trái"*, *"Cho đuôi rồng chạy qua chạy lại"* | Kéo theo trục `X`/`Y`/`Z` chuẩn hóa theo khung nhìn |
| **Câu ghép & Kế thừa** | *"Phóng to đầu rồng rồi xoay nó 180 độ"* | Tách mệnh đề + tự động truyền đối tượng (`đầu rồng`) sang vế sau |
| **Góc nhìn & Hệ thống** | *"Nhìn từ trên xuống"*, *"Căn khung"*, *"Mở khay"* | Kích hoạt `M`, `F`, `P` và đồng bộ trạng thái HUD |

- **Kiến trúc phản hồi & Trọng tài:**
  - **TTS song ngữ (`/api/tts`):** Microsoft Edge Neural (`vi-VN-HoaiMyNeural` / `en-US-JennyNeural`, timeout `2.5 s`) → dự phòng Google Translate TTS → dự phòng trình duyệt; lưu **LRU Cache 40 câu** dạng Blob URL.
  - **Trọng tài đa phương thức (`js/lab-controller.js`):** Tạm dừng sự kiện Camera AI & Găng tay khi Voice đang thực thi (`voiceBusy = true`).
- **Kết quả kiểm chứng mã nguồn:**
  - **63 / 63** kiểm thử đơn vị tự động (`node --test`) đạt **100% pass**.
  - **69 / 69** định danh giao diện DOM khớp hoàn toàn; **0** phụ thuộc bundler / **0** import Node phía trình duyệt (tuân thủ ADR-0001).
  - Triển khai tĩnh + Serverless trên **Vercel HTTPS** (`numThreads = 1`, không cần cấu hình COOP/COEP).

#### 2. Gợi ý bố cục Slide 3
- Nửa trái: Bảng 5 nhóm câu lệnh Tiếng Việt kèm ảnh chụp màn hình **Voice HUD** đang hiển thị sóng âm + chip gợi ý.
- Nửa phải: 3 thẻ số liệu kiểm chứng nổi bật (**63/63 Tests Pass** · **0 ms Local NLU** · **3 tầng TTS Fallback**) + sơ đồ nhỏ trọng tài `LabController`.

#### 3. Lời dẫn thuyết trình (~45 giây)
> *"Trên slide là các nhóm câu lệnh tự nhiên bằng Tiếng Việt mà hệ thống hỗ trợ — từ lệnh đơn đến **câu ghép đa mệnh đề có đại từ kế thừa** như: 'Phóng to đầu rồng rồi xoay nó 180 độ'. Khi có lệnh giọng nói đang chạy, **`LabController`** đóng vai trò trọng tài tự động tạm khóa tín hiệu từ Camera AI và Găng tay để tránh xung đột thao tác.*
>
> *Khi trả lời lại cho người dùng, Serverless API `/api/tts` ưu tiên giọng **Edge Neural tiếng Việt**, tự động dự phòng sang Google TTS và lưu bộ nhớ đệm **LRU 40 câu** trên trình duyệt để lần lặp lại phát ngay lập tức.*
>
> *Toàn bộ hệ thống tuân thủ kiến trúc **Zero-Build Native ES Modules**, đã vượt qua **63/63 bài kiểm thử tự động** bằng Node test runner và chạy ổn định trên Vercel. Sau đây em xin phép demo trực tiếp bằng Tiếng Việt ngay trên hệ thống ạ."*

---

## Phần II · Kịch bản Demo Trực tiếp 100% Tiếng Việt (`VI/VI`)

> **Lưu ý cấu hình mặc định:** Trong `js/app.js`, lần truy cập đầu tiên (khi `localStorage` chưa lưu) mặc định đặt `Nghe: EN` và `Trả lời: EN`. Vì hội đồng demo **100% Tiếng Việt**, hãy thực hiện **Checklist 30 giây** dưới đây trước khi bấm quay/trình chiếu!

### 1. Checklist chuẩn bị 30 giây trước giờ G
1. Mở trang web trên **Chrome hoặc Edge Desktop** (hỗ trợ đầy đủ Web Speech, WebGPU/WASM, Web Serial).
2. Cấp quyền **Micro** trước (bấm biểu tượng ổ khóa thanh địa chỉ → *Microphone: Allow*).
3. Mở nút **Điều khiển** (góc trên-phải) → kéo xuống mục **Điều khiển giọng nói**:
   - Bấm đổi **`Nghe: EN` → `Nghe: VI`**.
   - Bấm đổi **`Trả lời: EN` → `Trả lời: VI`**.
   - Đảm bảo checkbox **`đọc to`** đang được tích (và kiểm tra loa máy tính/máy chiếu có tiếng nhẹ).
   - Giữ **`STT: Web Speech`** nếu hội trường có Wi-Fi ổn định (tốc độ nhanh nhất).
4. Bấm nút **Ghim** ở đầu bảng Điều khiển nếu muốn hội đồng nhìn thấy đồng thời cả phần **Nghe / Trả lời** trong bảng và **Voice HUD** trên khung 3D; hoặc đóng bảng Điều khiển để trình diễn toàn bộ khung 3D gọn đẹp với Voice HUD ở đáy màn hình.

### 2. Trình tự Demo trực tiếp (~75 giây)

| Bước | Thao tác & Câu nói (nói rõ, ngắt nhẹ giữa các câu) | Kết quả kỳ vọng trên màn hình | Lời bình ngắn với hội đồng |
|---|---|---|---|
| **1** | Bấm nút **`Luôn nghe`** (1 lần duy nhất) | Voice HUD hiện ở đáy màn hình: *"Luôn nghe (VI) — nói lệnh tiếp…"* kèm thanh sóng âm và âm báo *tít* nhẹ. | *"Em bật chế độ Luôn nghe một lần, từ giờ không cần bấm lại nút micro."* |
| **2** | Nói: **"Đặt đầu rồng"** | Chữ live hiện tức thì → HUD báo *Đang thực hiện* → chi tiết Đầu Rồng xuất hiện giữa sân 3D; loa đọc *"Đặt đầu rồng vào giữa sân"* và HUD gợi ý 3 chip tiếp theo (*Phóng to*, *Xoay 360 độ*, *Di chuyển sang trái*). | *"Hệ thống chốt lệnh sớm và đặt chi tiết, đồng thời gợi ý các thao tác tiếp theo."* |
| **3** | Đợi ~1.5s sau khi loa đọc xong (HUD tự quay về *"Luôn nghe"*). Nói câu ghép: **"Phóng to đầu rồng rồi xoay 180 độ"** | Thực hiện tuần tự: phóng to 25% rồi xoay 180° theo chiều kim đồng hồ; loa đọc câu xác nhận ghép. | *"Đây là câu ghép đa mệnh đề — vế sau tự hiểu đối tượng là đầu rồng."* |
| **4** | Nói: **"Di chuyển sang trái"** | Kéo chi tiết đang chọn sang trái mượt mà mà không cần nói lại tên *"đầu rồng"*. | *"NLU tự kế thừa ngữ cảnh chi tiết đang chọn trên sân."* |
| **5** | Nói: **"Nhìn từ trên xuống"** (rồi **"Căn khung"**) | Camera chuyển sang góc nhìn Top View bao quát toàn bộ mô hình Cầu Rồng. | *"Có thể điều khiển cả góc nhìn không gian 3D bằng giọng nói."* |
| **6** | Bấm **`■ Dừng luôn nghe`** | Micro tắt sạch, HUD thu gọn ẩn khỏi khung 3D. | *"Kết thúc phiên luôn nghe chỉ với một lần bấm."* |

### 3. Phương án dự phòng 3 tầng (Xử lý sự cố ngay trên bục)

- **Tình huống 1 — Hội trường quá ồn hoặc Micro bị dội tiếng loa:**
  - *Cách xử lý tại chỗ:* Không cố nói lại nhiều lần; bấm trực tiếp vào **3 chip gợi ý ngay trên Voice HUD** hoặc dải **chip lệnh mẫu Tiếng Việt** trong bảng Điều khiển, hoặc gõ nhanh `"phóng to đầu rồng rồi xoay 360 độ"` vào ô nhập liệu để chứng minh toàn bộ bộ hiểu lệnh NLU, hành động 3D và giọng đọc TTS vẫn hoạt động hoàn hảo.
- **Tình huống 2 — Mất mạng / Wi-Fi yếu khiến Web Speech báo `network`:**
  - *Cách xử lý tại chỗ:* Giữ bình tĩnh và **nói với hội đồng** đây chính là kịch bản kiểm chứng cơ chế dự phòng: hệ thống tự động (hoặc bạn bấm tay nút **`STT: Web Speech` → `STT: Whisper`**) chuyển sang **PhoWhisper-tiny** chạy trực tiếp trên trình duyệt — không phụ thuộc Internet để nhận dạng lệnh.
- **Tình huống 3 — Chạy bản local chưa có header `.br` nên Unity không nạp được (dừng ở 90%):**
  - *Cách xử lý tại chỗ:* Bấm **`Điều khiển` → `Động cơ 3D & Bối cảnh` → `Three.js`**, chọn bối cảnh **`Bờ Sông Hàn`** (hoặc **`Bệ Studio`**) và thực hiện lại y hệt các câu lệnh Tiếng Việt ở Bước 2–5 — chứng minh khả năng tách lớp độc lập giữa NLU và động cơ dựng hình 3D.

---

## Phần III · 10 Câu hỏi Phản biện Hội đồng NCKH & Gợi ý Trả lời

1. **Hội đồng:** *Nếu mất kết nối Internet tại phòng thí nghiệm thực tế thì tính năng điều khiển giọng nói có bị tê liệt hoàn toàn không?*
   - **Trả lời:** Thưa thầy/cô, không bị tê liệt. Mặc dù tầng 1 (Web Speech API) phụ thuộc kết nối trình duyệt, nhóm đã xây dựng tầng dự phòng **Whisper Web Worker** chạy mô hình **`PhoWhisper-tiny`** (cho tiếng Việt) và **`Whisper-tiny.en`** (cho tiếng Anh) ngay trên máy người dùng thông qua **Transformers.js v3 + WebGPU/ONNX WASM**. Bộ hiểu lệnh **NLU** (`voice-nlu.js`) cũng chạy 100% cục bộ bằng thuật toán trên trình duyệt, nên sau khi model được cache trên trình duyệt, việc nhận dạng và thực thi lệnh vẫn chạy bình thường khi ngắt mạng.

2. **Hội đồng:** *Mô hình AI chạy thẳng trên trình duyệt (WASM) thường rất nặng và chậm. Nhóm đã tối ưu thế nào để không bị đơ giao diện 3D và giảm độ trễ?*
   - **Trả lời:** Nhóm áp dụng 4 tối ưu đồng thời: (1) Đưa toàn bộ suy luận Whisper vào **ES Module Web Worker** riêng để **0% nghẽn luồng UI và khung hình 3D**; (2) Tự động phát hiện và ưu tiên chạy bằng **WebGPU** trước khi hạ về WASM; (3) Lượng tử hóa mô hình **`q8`** kích thước gọn nhẹ (`PhoWhisper-tiny`, `whisper-tiny.en`), giới hạn sinh tối đa `32` token và rút ngưỡng cắt im lặng VAD xuống `550 ms`; (4) Với Web Speech, cơ chế **Early-Commit 350 ms** giúp lệnh chạy ngay khi dứt lời mà không phải chờ chốt câu truyền thống.

3. **Hội đồng:** *Tại sao không gửi toàn bộ câu nói lên một LLM như ChatGPT/Gemini để hiểu lệnh cho linh hoạt, mà lại tự viết bộ NLU bằng quy tắc và Damerau–Levenshtein?*
   - **Trả lời:** Có 3 lý do thực tế cho phòng thí nghiệm 3D thời gian thực: (1) **Độ trễ:** gọi LLM qua mạng tốn `800–2500 ms` mỗi câu, trong khi NLU cục bộ xử lý trong **dưới `1 ms`**; (2) **Chi phí & Quyền riêng tư:** không tốn chi phí API token khi triển khai cho hàng trăm sinh viên thực hành và không gửi dữ liệu micro lên server ngoài ở chế độ cục bộ; (3) **Tính tất định & An toàn:** thao tác 3D kỹ thuật chỉ xoay quanh tập hành động xác định trên 8 chi tiết, tránh hiện tượng LLM "bịa" hành động sai lệch. Ngoài ra, kiến trúc `voice-control.js` vẫn thiết kế sẵn cổng `aiEndpoint` mở rộng cho các câu lệnh phức tạp ngoài bộ quy tắc nếu cần về sau.

4. **Hội đồng:** *Tiếng Việt có nhiều giọng vùng miền (nhầm `tr/ch`, `r/d`, `l/n`) và mô hình Whisper nhỏ đôi khi phiên âm sai chính tả. Bộ NLU xử lý vấn đề này ra sao?*
   - **Trả lời:** Trong `js/voice-nlu.js`, chuỗi văn bản được đưa qua 3 bước: tách dấu Unicode NFD, gấp âm theo ngữ âm tiếng Việt (**`viPhoneticKey`** — gom các cặp hay nhầm như `tr→ch`, `r/gi→d`, `x→s`, `l→n`), rồi tính độ tương đồng mờ bằng thuật toán **Damerau–Levenshtein** (bắt được cả lỗi đảo ký tự liền kề). Đồng thời, nhóm gắn **bộ kiểm tra chỉ số chi tiết bắt buộc (`extractDigitTag`)** nên dù khớp mờ vẫn phân biệt tuyệt đối *Mặt cầu 1* với *Mặt cầu 2*, tránh thao tác nhầm chi tiết.

5. **Hội đồng:** *Khi bật chế độ "Luôn nghe" và hệ thống đọc to câu trả lời qua loa, làm sao tránh được hiện tượng micro tự nghe lại giọng của chính mình rồi lặp lệnh vô tận?*
   - **Trả lời:** Nhóm xử lý ở cả hai phía: phần cứng trình duyệt bật cờ `echoCancellation: true` và `noiseSuppression: true` khi gọi `getUserMedia`; phần mềm duy trì trạng thái **`isTtsSpeaking()`** trong `vietnamese-tts.js` (có kèm timer bảo vệ chống kẹt trạng thái phát). Trong suốt lúc loa đang đọc xác nhận, cả `VoiceActivitySegmenter` của Whisper (chế độ `muted`) lẫn hàm `onresult` của Web Speech đều bỏ qua luồng âm thanh đầu vào, và tự động giải phóng ngay khi câu đọc kết thúc.

6. **Hội đồng:** *Nếu người dùng vừa bật Camera AI (hoặc Găng tay ESP32) vừa nói ra lệnh thì hệ thống có bị xung đột điều khiển chi tiết không?*
   - **Trả lời:** Không xung đột nhờ lớp trọng tài **`LabController`** (`js/lab-controller.js`). Khi người dùng chuyển sang điều khiển giọng nói (`voiceBusy = true`), `LabController` tự động chặn chuyển tiếp khung hình cử chỉ từ Camera AI và gói tin từ Găng tay vào cảnh 3D. Ngoài ra trên Unity WebGL, `UnitySceneHost` tạm chuyển quyền về `"mouse"` trong tích tắc thực thi lệnh rồi trả lại đúng nguồn điều khiển trước đó sau khi hoàn tất.

7. **Hội đồng:** *Hệ thống làm thế nào điều khiển được bản dựng Unity WebGL đã đóng gói cố định mà không cần sửa lại code C# bên trong Unity mỗi khi thêm lệnh giọng nói mới?*
   - **Trả lời:** Đây là thiết kế theo hợp đồng bất biến (ADR-0002): nhóm đóng gói lớp chuyển đổi **`UnitySceneHost` + `createUnityCanvasInput`** (`js/unity-canvas-input.js`) để dịch câu lệnh cấp cao (ví dụ *"xoay 360 độ"*, *"phóng to 25%"*, *"nhìn từ trên xuống"*) thành chuỗi sự kiện chuột (`PointerEvent`/`MouseEvent`) và tổ hợp phím (`Q`/`E`, `S + +/-`, `M`, `F`, `P`) chuẩn xác theo tốc độ khung hình thực tế (`frameMs`) gửi thẳng vào `<canvas>` của Unity WebGL, kết hợp lời gọi `SendMessage("Part Tray", "PlaceAtCentre", part)` có sẵn. Nhờ vậy có thể mở rộng câu lệnh NLU ở phía web mà không phải biên dịch lại gói Unity 26 MB.

8. **Hội đồng:** *Tại sao `whisper-worker.js` chỉ cấu hình `numThreads = 1` cho WASM thay vì chạy đa luồng để nhanh hơn nữa?*
   - **Trả lời:** Chạy đa luồng ONNX WASM (`SharedArrayBuffer`) bắt buộc máy chủ web phải bật hai HTTP header bảo mật nghiêm ngặt là `COOP` và `COEP` (`Cross-Origin-Embedder-Policy`). Khi bật hai header này trên Vercel, nhiều tài nguyên chéo nguồn (CDN hoặc tích hợp ngoài) có thể bị trình duyệt chặn. Do đó nhóm giữ `numThreads = 1` làm phương án tương thích tối đa trên Vercel HTTPS, đồng thời bù tốc độ bằng cách ưu tiên **WebGPU** khi GPU trình duyệt hỗ trợ.

9. **Hội đồng:** *Nhóm kiểm chứng độ ổn định của phần giọng nói và giao diện bằng cách nào thay vì chỉ thử tay cảm tính?*
   - **Trả lời:** Nhóm tách toàn bộ lõi logic (NLU, chuyển đổi trạng thái phiên nghe, bộ cắt VAD, tái lấy mẫu 16 kHz, lọc ảo giác, TTS fallback, HUD gợi ý ngữ cảnh, điều phối `LabController`) khỏi DOM để chạy kiểm thử tự động bằng `node --test`. Hiện tại dự án đạt **63/63 test pass**, bao phủ cả các ca biên như rớt mạng giữa chừng, giữ trạng thái vòng lặp nhiều câu trong `Luôn nghe`, chống echo TTS, và sửa lỗi chính tả song ngữ.

10. **Hội đồng:** *Hạn chế hiện tại của phần điều khiển giọng nói là gì và hướng phát triển tiếp theo của nhóm ra sao?*
    - **Trả lời:** Hạn chế hiện tại là: (1) Nếu ở phòng hội trường quá ồn không dùng micro định hướng, mô hình `tiny` cục bộ sẽ giảm độ chính xác với từ kỹ thuật dài; (2) Bộ NLU tại chỗ hiện xử lý tốt các lệnh thao tác trực tiếp trên mô hình, chưa tự trả lời các câu hỏi kiến thức kỹ thuật tự do khi không nối với LLM ngoài. Hướng phát triển sắp tới là bổ sung mô hình khử nhiễu/VAD sâu (như Silero VAD ONNX), tùy chọn kết nối API LLM nhẹ cho chế độ "Trợ lý giải thích kiến thức Cầu Rồng", và mở rộng danh mục chi tiết chuẩn hóa cho nhiều mô hình kỹ thuật khác ngoài Cầu Rồng.
