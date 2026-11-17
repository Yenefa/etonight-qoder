#!/usr/bin/env python3
"""Run: python3 server/main.py --host 0.0.0.0 --port 8787. No pip install needed."""
from __future__ import annotations

import argparse
import json
import mimetypes
import os
import re
import socket
import threading
import time
from collections import defaultdict, deque
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

try:
    from .core import Problem, RoomService
except ImportError:
    from core import Problem, RoomService

ROOT = Path(__file__).resolve().parent.parent


def make_server(service: RoomService, host="127.0.0.1", port=8787,
                static=ROOT / "dist", campus=None, campuses=None, campaigns=None):
    limits = defaultdict(deque)
    limit_lock = threading.Lock()
    allowed_origins = set(os.environ.get("CORS_ORIGINS", "http://localhost,http://localhost:5173,http://127.0.0.1:5173").split(","))

    def campaign_active(item, now, campus_id):
        if not item.get("enabled", True):
            return False
        if item.get("campusId") not in (None, campus_id):
            return False
        try:
            for key, is_end in (("startsAt", False), ("endsAt", True)):
                raw = item.get(key)
                if not raw:
                    continue
                at = datetime.fromisoformat(raw)
                if at.tzinfo is None:
                    at = at.replace(tzinfo=timezone.utc)
                if (is_end and now > at) or (not is_end and now < at):
                    return False
        except ValueError:
            return False
        return True

    def campaigns_view(campus_id):
        now = datetime.now(timezone.utc)
        active = [item for item in (campaigns or [])
                  if campaign_active(item, now, campus_id)]
        active.sort(key=lambda item: item.get("priority", 0), reverse=True)
        return active

    class Handler(BaseHTTPRequestHandler):
        server_version = "TonightEats/0.1"

        def log_message(self, fmt, *args):
            # Never put credentials, bodies, or invite URLs in logs.
            if len(args) > 1 and str(args[1]).startswith(("4", "5")):
                print(f"[{self.client_address[0]}] {args[1]}", flush=True)

        def cors(self):
            origin = self.headers.get("Origin", "")
            own_origins = {f"http://{self.headers.get('Host', '')}", f"https://{self.headers.get('Host', '')}"}
            if origin and origin in allowed_origins | own_origins:
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")

        def reply(self, payload, status=200):
            body = json.dumps(payload, ensure_ascii=False, allow_nan=False).encode()
            self.send_response(status)
            self.cors()
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            self.wfile.write(body)

        def token(self):
            auth = self.headers.get("Authorization", "")
            return auth.removeprefix("Bearer ") if auth.startswith("Bearer ") else ""

        def body(self):
            length = self.headers.get("Content-Length", "0")
            try:
                length = int(length)
            except ValueError:
                raise Problem("请求长度不正确")
            if length < 0 or length > 8192:
                raise Problem("请求内容太大", 413)
            try:
                body = json.loads(self.rfile.read(length) or b"{}")
            except (ValueError, UnicodeError):
                raise Problem("请求内容不是有效 JSON")
            if not isinstance(body, dict):
                raise Problem("请求内容必须为对象")
            return body

        def limited(self):
            now, key = time.monotonic(), self.client_address[0]
            with limit_lock:
                entries = limits[key]
                while entries and now - entries[0] > 600:
                    entries.popleft()
                if len(entries) >= 100:
                    raise Problem("操作有点频繁，稍后再试试", 429, "RATE_LIMITED")
                entries.append(now)
                if len(limits) > 1000:
                    for address in list(limits):
                        if not limits[address] or now - limits[address][-1] > 600:
                            del limits[address]

        def do_OPTIONS(self):
            self.send_response(204)
            self.cors()
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")
            self.send_header("Access-Control-Max-Age", "600")
            self.send_header("Content-Length", "0")
            self.end_headers()

        def route(self):
            path = urlsplit(self.path).path
            if path == "/api/health":
                self.reply({"status": "ok", "service": "tonight-eats",
                            "demo": any(r.get("demo") for r in service.catalog),
                            "restaurantCount": len(service.catalog)})
            elif path == "/api/restaurants":
                self.reply({"restaurants": service.catalog})
            elif path == "/api/campuses":
                self.reply({"campuses": campuses or []})
            elif path == "/api/campaigns":
                query = parse_qs(urlsplit(self.path).query)
                self.reply({"campaigns": campaigns_view(query.get("campus", [None])[0])})
            elif path == "/campuses.json":
                self.reply(campuses or [])
            elif path == "/campaigns.json":
                self.reply(campaigns or [])
            elif path == "/catalog.json":
                # Serve the validated catalog instead of the static copy so API
                # and browser data can never drift apart.
                self.reply(service.catalog)
            elif path == "/campus.json":
                if campus is None:
                    raise Problem("校区配置不存在", 404, "NOT_FOUND")
                self.reply(campus)
            elif re.fullmatch(r"/api/rooms/[A-Z2-9]{6}", path):
                self.reply({"room": service.read(path.rsplit("/", 1)[-1], self.token())})
            elif path.startswith("/api/"):
                raise Problem("接口不存在", 404, "NOT_FOUND")
            else:
                self.serve_static(path)

        def serve_static(self, path):
            root = Path(static).resolve()
            file = (root / unquote(path).lstrip("/")).resolve()
            if not file.is_relative_to(root):
                raise Problem("路径不存在", 404)
            if not file.is_file():
                if Path(path).suffix:
                    raise Problem("文件不存在", 404)
                file = root / "index.html"
            if not file.is_file():
                raise Problem("请先运行 npm run build 生成界面", 503, "BUILD_REQUIRED")
            content = file.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", mimetypes.guess_type(file)[0] or "application/octet-stream")
            self.send_header("Content-Length", str(len(content)))
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Cache-Control", "no-cache" if file.name in ("index.html", "sw.js") else "public, max-age=3600")
            self.send_header("Content-Security-Policy", "default-src 'self'; img-src 'self' data: blob:; connect-src 'self' http: https:; style-src 'self' 'unsafe-inline'; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'")
            self.end_headers()
            self.wfile.write(content)

        def do_GET(self):
            self.guard(self.route)

        def do_POST(self):
            def post():
                path, body, token = urlsplit(self.path).path, self.body(), self.token()
                if path == "/api/rooms":
                    self.limited()
                    room = service.create(token, body.get("name", "饭搭子"), body.get("filters"), body.get("requestId"), body.get("theme"))
                else:
                    match = re.fullmatch(r"/api/rooms/([A-Z2-9]{6})/(join|start|choose|replay|leave)", path)
                    if not match:
                        raise Problem("接口不存在", 404, "NOT_FOUND")
                    code, action = match.groups()
                    if action == "join":
                        self.limited()
                        room = service.join(code, token, body.get("name", "饭搭子"))
                    elif action == "start":
                        room = service.start(code, token, body.get("round"), body.get("filters"))
                    elif action == "choose":
                        room = service.choose(code, token, body.get("round"), body.get("restaurantId"), body.get("vote"))
                    elif action == "replay":
                        room = service.replay(code, token, body.get("round"))
                    else:
                        room = service.leave(code, token, body.get("round"))
                self.reply({"room": room})
            self.guard(post)

        def guard(self, fn):
            try:
                fn()
            except Problem as e:
                self.reply({"error": str(e), "code": e.code}, e.status)
            except (BrokenPipeError, ConnectionResetError):
                pass
            except Exception:
                import traceback
                traceback.print_exc()
                self.reply({"error": "服务暂时忙，请稍后重试", "code": "SERVER_ERROR"}, 500)

    server = ThreadingHTTPServer((host, port), Handler)
    server.daemon_threads = True
    return server


def main():
    parser = argparse.ArgumentParser(description="今晚吃啥 · 双人选餐服务")
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument("--db", default=str(ROOT / "data" / "rooms.sqlite"))
    args = parser.parse_args()
    catalog_path = Path(os.environ.get("CATALOG_PATH", ROOT / "data" / "restaurants.json"))
    campus_path = Path(os.environ.get("CAMPUS_PATH", ROOT / "data" / "campus.json"))
    campuses_path = Path(os.environ.get("CAMPUSES_PATH", ROOT / "data" / "campuses.json"))
    campaigns_path = Path(os.environ.get("CAMPAIGNS_PATH", ROOT / "data" / "campaigns.json"))
    catalog = json.loads(catalog_path.read_text(encoding="utf-8"))
    campus = json.loads(campus_path.read_text(encoding="utf-8")) if campus_path.exists() else None
    campuses = json.loads(campuses_path.read_text(encoding="utf-8")) if campuses_path.exists() else []
    campaigns = json.loads(campaigns_path.read_text(encoding="utf-8")) if campaigns_path.exists() else []
    service = RoomService(args.db, catalog, campuses)
    service.cleanup()
    server = make_server(service, args.host, args.port, campus=campus,
                         campuses=campuses, campaigns=campaigns)
    print(f"今晚吃啥已启动：http://localhost:{args.port}", flush=True)
    addresses = {info[4][0] for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)}
    for address in sorted(addresses):
        if not address.startswith("127."):
            print(f"同一 Wi-Fi 手机访问：http://{address}:{args.port}", flush=True)
    print("安卓 App：在右上角连接设置中填写同一服务地址。Ctrl+C 停止。", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n饭局已保存，下次启动可继续。", flush=True)
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
