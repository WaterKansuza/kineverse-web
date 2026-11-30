# Thư mục Unity WebGL Build (`unity-build/`)

Khi chưa đặt bản export Unity WebGL vào thư mục này, `web-main` tự động chạy cảnh 3D Cầu Rồng bằng Three.js (hỗ trợ tải dần theo tầng và đủ 3 nguồn điều khiển).

Khi đã mở `KINEVERSE-PROJECT-` trên máy có **Unity 6000.5.6f1 (WebGL Build Support)**:
1. Chạy menu `Tools > Assembly > Build WebGL Progressive Bundles` (tùy chọn để tách AssetBundles).
2. Chọn `File > Build Profiles > WebGL` -> Build vào thư mục `web-main/unity-build/`.
3. Tạo file `web-main/unity-build/manifest.json` theo mẫu sau (thay `Kineverse` bằng tên file bạn đặt khi Build):

```json
{
  "loaderUrl": "./unity-build/Build/Kineverse.loader.js",
  "config": {
    "dataUrl": "./unity-build/Build/Kineverse.data.br",
    "frameworkUrl": "./unity-build/Build/Kineverse.framework.js.br",
    "codeUrl": "./unity-build/Build/Kineverse.wasm.br",
    "streamingAssetsUrl": "./unity-build/StreamingAssets",
    "companyName": "UTT_NCKH",
    "productName": "Kineverse3D",
    "productVersion": "1.0"
  }
}
```
(Nếu Build không bật Brotli compression, bỏ đuôi `.br` trong 3 dòng `dataUrl`/`frameworkUrl`/`codeUrl`.)
