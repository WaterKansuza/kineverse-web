/**
 * Vercel Serverless Function: POST /api/experiment
 * Nhận log thử nghiệm nhẹ từ trình duyệt (tỉ lệ hoàn thành, độ trễ Rust WASM, nguồn điều khiển).
 */
export default function handler(req, res) {
  if (req.method === "GET") {
    return res.status(200).json({
      ok: true,
      service: "spacemotion-vercel-api",
      note: "POST experiment telemetry JSON here to validate/echo summary.",
    });
  }
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method Not Allowed" });
  }

  const body = typeof req.body === "string" ? safeParse(req.body) : req.body || {};
  return res.status(200).json({
    ok: true,
    receivedAt: new Date().toISOString(),
    summary: {
      source: body.source || "unknown",
      engine: body.engine || "rust-wasm",
      completedSteps: Number(body.completedSteps || 0),
      totalSteps: Number(body.totalSteps || 8),
      meanComputeUs: Number(body.meanComputeUs || 0),
    },
  });
}

function safeParse(str) {
  try {
    return JSON.parse(str);
  } catch {
    return {};
  }
}
