"""Serve this Unity WebGL build with the HTTP headers its Brotli files need."""
from __future__ import annotations

import argparse
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit


class UnityBuildHandler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".wasm": "application/wasm",
        ".js": "application/javascript",
        ".data": "application/octet-stream",
    }

    def guess_type(self, path: str) -> str:
        if path.lower().endswith(".br"):
            original_ext = Path(path[:-3]).suffix.lower()
            return self.extensions_map.get(original_ext, "application/octet-stream")
        return super().guess_type(path)

    def end_headers(self) -> None:
        if urlsplit(self.path).path.lower().endswith(".br"):
            self.send_header("Content-Encoding", "br")
        super().end_headers()


def main() -> None:
    parser = argparse.ArgumentParser(description="Serve Unity WebGL locally with Brotli headers")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8000)
    args = parser.parse_args()

    root = Path(__file__).resolve().parent
    handler = lambda *a, **kw: UnityBuildHandler(*a, directory=str(root), **kw)
    server = ThreadingHTTPServer((args.host, args.port), handler)
    print(f"Serving Unity WebGL at http://localhost:{args.port}/index.html")
    server.serve_forever()


if __name__ == "__main__":
    main()
