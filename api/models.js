/**
 * Vercel Serverless Function: GET /api/models
 * Cung cấp danh sách mô hình kỹ thuật 3D và thứ tự Progressive Loading (load địa hình trước, mảnh lắp sau).
 */
export default function handler(req, res) {
  res.setHeader("Cache-Control", "s-maxage=60, stale-while-revalidate=300");
  res.status(200).json({
    project: "SpaceMotion 3D Virtual Lab (NCKH UTT)",
    activeModelId: "dragon-bridge",
    models: [
      {
        id: "dragon-bridge",
        name: "Lắp ghép Cầu Rồng (Dragon Bridge)",
        description: "Mô hình kỹ thuật 8 chi tiết lắp ghép theo trục và lực hút nam châm.",
        stages: [
          {
            id: "environment",
            order: 1,
            name: "Phòng Lab & Bàn thí nghiệm",
            priority: "immediate",
            approxSizeMb: 0.4,
          },
          {
            id: "bridge",
            order: 2,
            name: "Cụm Trụ cầu & Mặt cầu (4 nhịp)",
            priority: "background-first",
            bundleUrl: "/unity-build/StreamingAssets/Bundles/bridge_base.bundle",
            approxSizeMb: 1.2,
          },
          {
            id: "dragon",
            order: 3,
            name: "Cụm Đầu, Thân & Đuôi Rồng",
            priority: "lazy",
            bundleUrl: "/unity-build/StreamingAssets/Bundles/dragon_parts.bundle",
            approxSizeMb: 22.6,
          },
        ],
      },
    ],
  });
}
