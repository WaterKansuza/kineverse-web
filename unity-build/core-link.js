(function () {
  const URL = "ws://127.0.0.1:8766/web";
  let ws, lastMode = null;
  const toUnity = (method, arg) =>
    window.unityInstance && window.unityInstance.SendMessage("KineverseBridge", method, arg);
  const fixPos = (p) => Array.isArray(p) ? { x: p[0] ?? 0.5, y: p[1] ?? 0.5, z: p[2] ?? 0 } : p;
  const ack = (msg, status, err) => {
    if (ws && ws.readyState === 1)
      ws.send(JSON.stringify({ type: "interaction_ack", message_id: msg.message_id,
                               status, error_code: err || "", error: err || "",
                               timestamp: Date.now() / 1000 }));
  };
  function connect() {
    ws = new WebSocket(URL);
    ws.onopen = () => { lastMode = null; console.log("[core-link] connected"); };
    ws.onclose = () => setTimeout(connect, 2000);
    ws.onerror = () => ws.close();
    ws.onmessage = (e) => {
      let msg; try { msg = JSON.parse(e.data); } catch { return; }
      if (msg.type === "interaction") {
        if (!window.unityInstance) return ack(msg, "error", "unity_not_ready");
        if (msg.payload) msg.payload.position = fixPos(msg.payload.position);
        try {
          toUnity("OnWebCommand", JSON.stringify(msg));
          ack(msg, "ok");
        } catch (err) {
          console.error("[core-link]", err);
          ack(msg, "error", "unity_send_failed");
        }
      } else if (msg.type === "device_status" && msg.active_source &&
                 window.unityInstance && msg.active_source !== lastMode) {
        toUnity("OnWebControlMode", msg.active_source);
        lastMode = msg.active_source;
      }
    };
  }
  connect();
})();
