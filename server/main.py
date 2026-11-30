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
    from .ai import AiService
    from .community import CommunityService
    from .core import Problem, RoomService
    from .workbench import Workbench
except ImportError:
    from ai import AiService
    from community import CommunityService
    from core import Problem, RoomService
    from workbench import Workbench

ROOT = Path(__file__).resolve().parent.parent


def make_server(service: RoomService, host="127.0.0.1", port=8787,
                static=ROOT / "dist", campus=None, campuses=None, campaigns=None,
                community: CommunityService | None = None,
                workbench: Workbench | None = None,
                ai: AiService | None = None):
    limits = defaultdict(deque)
    limit_lock = threading.Lock()
    service.campus_doc = campus
    service.campuses_doc = campuses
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
        source = community.campaigns() if community else (campaigns or [])
        active = [item for item in source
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

        def reply(self, payload, status=200, extra_headers=None):
            body = json.dumps(payload, ensure_ascii=False, allow_nan=False).encode()
            self.send_response(status)
            self.cors()
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            for name, value in (extra_headers or {}).items():
                self.send_header(name, value)
            self.end_headers()
            self.wfile.write(body)

        def token(self):
            direct = self.headers.get("x-community-token", "")
            if direct:
                return direct
            auth = self.headers.get("Authorization", "")
            return auth.removeprefix("Bearer ") if auth.startswith("Bearer ") else ""

        def device_token(self):
            direct = self.headers.get("x-device-token", "")
            if direct:
                return direct
            auth = self.headers.get("Authorization", "")
            return auth.removeprefix("Bearer ") if auth.startswith("Bearer ") else ""

        def cookie(self, name):
            for part in self.headers.get("Cookie", "").split(";"):
                key, _, value = part.strip().partition("=")
                if key == name:
                    return value
            return ""

        def admin_token(self):
            if community is None:
                raise Problem("社区服务未启用", 503, "COMMUNITY_DISABLED")
            token_value = self.headers.get("x-admin-token", "") or self.cookie("te_admin")
            community.admin_from_token(token_value)
            return token_value

        def optional_user(self):
            if community is None or not self.token():
                return None
            try:
                return community.user_from_token(self.token())
            except Problem:
                return None

        def body(self, max_bytes=8192):
            length = self.headers.get("Content-Length", "0")
            try:
                length = int(length)
            except ValueError:
                raise Problem("请求长度不正确")
            if length < 0 or length > max_bytes:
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
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Device-Token")
            self.send_header("Access-Control-Max-Age", "600")
            self.send_header("Content-Length", "0")
            self.end_headers()

        def route(self):
            path = urlsplit(self.path).path
            if community is not None and path == "/api/auth/me":
                user = community.user_from_token(self.token())
                self.reply({"user": user, "points": community.points(user["id"])})
            elif community is not None and path == "/api/my/submissions":
                user = community.user_from_token(self.token())
                self.reply({"submissions": community.my_submissions(user)})
            elif community is not None and path == "/api/admin/me":
                self.admin_token()
                self.reply({"ok": True})
            elif workbench is not None and path == "/api/admin/vendors":
                self.admin_token()
                self.reply(workbench.list_vendors())
            elif community is not None and path == "/api/admin/submissions":
                self.admin_token()
                query = parse_qs(urlsplit(self.path).query)
                self.reply({"submissions": community.admin_submissions((query.get("status") or [None])[0])})
            elif community is not None and path == "/api/admin/campaigns":
                self.admin_token()
                self.reply({"campaigns": community.campaigns()})
            elif community is not None and path == "/api/admin/audit":
                self.admin_token()
                self.reply({"entries": community.audit_log()})
            elif community is not None and path == "/api/community/feed":
                query = parse_qs(urlsplit(self.path).query)
                self.reply(community.feed(
                    viewer=self.optional_user(),
                    campus_id=(query.get("campus") or [None])[0],
                    tab=(query.get("tab") or ["recommend"])[0],
                    post_type=(query.get("type") or [None])[0],
                    q=(query.get("q") or [None])[0],
                ))
            elif community is not None and path == "/api/community/rules":
                self.reply({
                    "version": "1.0",
                    "updatedAt": "2026-11-25",
                    "rules": [
                        "真店真人：商家认证后才能发优惠；同学分享真实体验，不冒充、不刷评。",
                        "说清优惠：写清价格、原价、时间、限量、使用条件；不玩“最终解释权”。",
                        "真实体验：晒图注明“个人体验”；不盗图、不编造、不组织刷好评。",
                        "友善表达：可以吐槽菜品，不攻击个人；不泄露隐私、不网暴。",
                        "不刷屏：不发无关广告、二维码、站外联系方式；重复内容会折叠。",
                        "食品安全走私密通道：有证据的投诉优先处理，不在评论区公开审判。",
                        "处理可申诉：被处理会收到理由；48 小时内可申诉，由另一名管理员复核。",
                    ],
                })
            elif community is not None and path == "/api/community/me":
                user = community.user_from_token(self.token())
                self.reply(community.my_community(user))
            elif community is not None and path == "/api/community/merchant":
                user = community.user_from_token(self.token())
                self.reply({"merchant": community._merchant_for_user(user["id"])})
            elif community is not None and re.fullmatch(r"/api/community/posts/[^/]+", path):
                post_id = path.rsplit("/", 1)[-1]
                query = parse_qs(urlsplit(self.path).query)
                self.reply(community.post_detail(
                    post_id,
                    viewer=self.optional_user(),
                    comment_sort=(query.get("commentSort") or ["latest"])[0],
                ))
            elif community is not None and path == "/api/admin/community/overview":
                self.admin_token()
                self.reply(community.admin_overview())
            elif community is not None and path == "/api/admin/community/queue":
                self.admin_token()
                query = parse_qs(urlsplit(self.path).query)
                self.reply(community.admin_queue(
                    (query.get("status") or ["pending"])[0],
                    post_type=(query.get("type") or [None])[0],
                    risk=(query.get("risk") or [None])[0],
                    q=(query.get("q") or [None])[0],
                ))
            elif community is not None and path == "/api/admin/community/posts":
                self.admin_token()
                query = parse_qs(urlsplit(self.path).query)
                self.reply(community.admin_queue(
                    (query.get("status") or ["pending"])[0],
                    post_type=(query.get("type") or [None])[0],
                    risk=(query.get("risk") or [None])[0],
                    q=(query.get("q") or [None])[0],
                ))
            elif community is not None and path == "/api/admin/community/reports":
                self.admin_token()
                query = parse_qs(urlsplit(self.path).query)
                self.reply(community.admin_reports((query.get("status") or ["open"])[0]))
            elif community is not None and path == "/api/admin/community/merchants":
                self.admin_token()
                self.reply(community.admin_merchants())
            elif community is not None and path == "/api/admin/community/appeals":
                self.admin_token()
                query = parse_qs(urlsplit(self.path).query)
                self.reply(community.admin_appeals((query.get("status") or ["open"])[0]))
            elif community is not None and path == "/api/admin/community/users":
                self.admin_token()
                query = parse_qs(urlsplit(self.path).query)
                self.reply(community.admin_users((query.get("q") or [None])[0]))
            elif community is not None and path == "/api/admin/community/audit":
                self.admin_token()
                query = parse_qs(urlsplit(self.path).query)
                try:
                    limit = min(200, max(1, int((query.get("limit") or ["120"])[0])))
                except ValueError:
                    limit = 120
                self.reply({"entries": community.audit_log(limit)})
            elif community is not None and path.startswith("/uploads/"):
                self.serve_upload(path.rsplit("/", 1)[-1])
            elif path == "/api/health":
                self.reply({"status": "ok", "service": "tonight-eats",
                            "demo": any(r.get("demo") for r in service.catalog),
                            "restaurantCount": len(service.catalog)})
            elif path == "/api/restaurants":
                self.reply({"restaurants": service.catalog})
            elif path == "/api/campuses":
                self.reply({"campuses": service.campuses_doc or []})
            elif path == "/api/campaigns":
                query = parse_qs(urlsplit(self.path).query)
                self.reply({"campaigns": campaigns_view(query.get("campus", [None])[0])})
            elif path == "/campuses.json":
                self.reply(service.campuses_doc or [])
            elif path == "/campaigns.json":
                self.reply(community.campaigns() if community else (campaigns or []))
            elif path == "/community" or path.startswith("/community/") or path == "/community-feed.html":
                self.serve_static("/community-feed.html")
            elif path == "/contribute":
                self.serve_static("/community.html")
            elif path == "/admin":
                self.serve_static("/admin.html")
            elif path == "/admin/community":
                self.serve_static("/admin-community.html")
            elif path == "/catalog.json":
                # Serve the validated catalog instead of the static copy so API
                # and browser data can never drift apart.
                self.reply(service.catalog)
            elif path == "/campus.json":
                if service.campus_doc is None:
                    raise Problem("校区配置不存在", 404, "NOT_FOUND")
                self.reply(service.campus_doc)
            elif re.fullmatch(r"/api/rooms/[A-Z2-9]{6}", path):
                self.reply({"room": service.read(path.rsplit("/", 1)[-1], self.token())})
            elif path.startswith("/api/"):
                raise Problem("接口不存在", 404, "NOT_FOUND")
            else:
                self.serve_static(path)

        def serve_upload(self, name):
            if community is None or not re.fullmatch(r"[A-Za-z0-9_.-]+", name):
                raise Problem("图片不存在", 404, "NOT_FOUND")
            file = (community.uploads_dir / name).resolve()
            if not file.is_file() or not file.is_relative_to(community.uploads_dir.resolve()):
                raise Problem("图片不存在", 404, "NOT_FOUND")
            content = file.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", mimetypes.guess_type(file)[0] or "application/octet-stream")
            self.send_header("Content-Length", str(len(content)))
            self.send_header("Cache-Control", "public, max-age=3600")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.end_headers()
            self.wfile.write(content)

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
            self.request_id = None

            def post():
                path = urlsplit(self.path).path
                if path == "/api/ai/preferences/parse":
                    if ai is None:
                        raise Problem("AI 偏好解析暂未配置", 503, "AI_NOT_CONFIGURED")
                    ai.assert_token(self.device_token())
                    try:
                        body = self.body(4096)
                    except Problem:
                        raise Problem("请求内容或请求标识不正确", 400, "INVALID_REQUEST") from None
                    # Echo only a validated URL-safe identifier from this request.
                    request_id = body.get("requestId")
                    if isinstance(request_id, str) and re.fullmatch(r"[A-Za-z0-9_-]{16,128}", request_id):
                        self.request_id = request_id
                    result = ai.parse(self.device_token(), request_id, body.get("text"), self.client_address[0])
                    self.reply({"ok": True, "requestId": result["requestId"], **result})
                    return
                if path == "/api/admin/vendors/backfill":
                    if workbench is None:
                        raise Problem("商家工作台未启用", 503, "WORKBENCH_DISABLED")
                    self.admin_token()
                    body = self.body(1_000_000)
                    result = workbench.backfill(body)
                    if community is not None and result.get("preview") is not True:
                        try:
                            community.audit("admin", "vendor_backfill", f"{result.get('count', 0)} 家")
                        except Exception:
                            result["auditError"] = "数据已保存，但审计记录写入失败，请尽快补记"
                    self.reply(result)
                    return
                if path == "/api/admin/vendors/photo":
                    if workbench is None:
                        raise Problem("商家工作台未启用", 503, "WORKBENCH_DISABLED")
                    self.admin_token()
                    try:
                        length = int(self.headers.get("Content-Length") or 0)
                    except ValueError:
                        raise Problem("请求长度不正确")
                    if length <= 0 or length > 6_500_000:
                        raise Problem("照片大小需在 6MB 以内", 413, "PAYLOAD_TOO_LARGE")
                    content = self.rfile.read(length)
                    self.reply({"photo": workbench.save_photo(
                        self.headers.get("x-vendor-id", ""),
                        self.headers.get("x-file-name", ""),
                        content)})
                    return
                body = self.body(4_000_000 if path == "/api/uploads" else 8192)
                token = self.token()
                if path == "/api/auth/request-code":
                    if community is None:
                        raise Problem("社区服务未启用", 503, "COMMUNITY_DISABLED")
                    self.reply(community.request_code(body.get("email")))
                    return
                if path == "/api/auth/verify":
                    if community is None:
                        raise Problem("社区服务未启用", 503, "COMMUNITY_DISABLED")
                    self.reply(community.verify_code(body.get("email"), body.get("code")))
                    return
                if path == "/api/auth/logout":
                    if community is None:
                        raise Problem("社区服务未启用", 503, "COMMUNITY_DISABLED")
                    community.logout_user(token)
                    self.reply({"ok": True})
                    return
                if path == "/api/uploads":
                    if community is None:
                        raise Problem("社区服务未启用", 503, "COMMUNITY_DISABLED")
                    user = community.user_from_token(token)
                    photo = community.upload_photo(user, body.get("name"), body.get("type"), body.get("data"))
                    self.reply({"photo": photo})
                    return
                if path == "/api/submissions":
                    if community is None:
                        raise Problem("社区服务未启用", 503, "COMMUNITY_DISABLED")
                    user = community.user_from_token(token)
                    self.reply({"submission": community.create_submission(user, body)})
                    return
                if path == "/api/admin/login":
                    if community is None:
                        raise Problem("社区服务未启用", 503, "COMMUNITY_DISABLED")
                    self.limited()
                    try:
                        admin_token = community.login_admin(body.get("passcode"))
                    except Problem:
                        community.audit("admin", "login_failed", self.client_address[0])
                        raise
                    community.audit("admin", "login", self.client_address[0])
                    secure = "; Secure" if os.environ.get("COOKIE_SECURE") == "1" or self.headers.get("X-Forwarded-Proto") == "https" else ""
                    cookie = f"te_admin={admin_token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=86400{secure}"
                    self.reply({"ok": True, "token": admin_token}, extra_headers={"Set-Cookie": cookie})
                    return
                if path == "/api/admin/logout":
                    if community is not None:
                        community.logout_admin(self.headers.get("x-admin-token", "") or self.cookie("te_admin"))
                        community.audit("admin", "logout", self.client_address[0])
                    self.reply({"ok": True}, extra_headers={"Set-Cookie": "te_admin=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0"})
                    return
                if path == "/api/admin/campaigns":
                    self.admin_token()
                    self.reply({"campaign": community.save_campaign(body)})
                    return
                if path == "/api/admin/vendors/save":
                    if workbench is None:
                        raise Problem("商家工作台未启用", 503, "WORKBENCH_DISABLED")
                    self.admin_token()
                    result = workbench.save(body)
                    if community is not None:
                        community.audit("admin", "vendor_save", result.get("id"))
                    self.reply(result)
                    return
                if path == "/api/admin/vendors/delete":
                    if workbench is None:
                        raise Problem("商家工作台未启用", 503, "WORKBENCH_DISABLED")
                    self.admin_token()
                    result = workbench.delete(body.get("id"))
                    if community is not None:
                        community.audit("admin", "vendor_delete", result.get("id"))
                    self.reply(result)
                    return
                if path == "/api/admin/campaigns/delete":
                    self.admin_token()
                    community.delete_campaign(body.get("id"))
                    self.reply({"ok": True})
                    return
                admin_match = re.fullmatch(r"/api/admin/submissions/([^/]+)/(review|merge)", path)
                if admin_match:
                    self.admin_token()
                    submission_id, action = admin_match.groups()
                    if action == "review":
                        result = community.review_submission(submission_id, body.get("action"), body.get("note"))
                        if result.get("vendor"):
                            service.add_catalog_vendor(result["vendor"])
                        if result.get("status") == "revoked":
                            service.remove_catalog_vendor(f"community-{submission_id}")
                        self.reply(result)
                    else:
                        merged = community.merge_submission(submission_id, body.get("targetId"))
                        if merged.get("removedVendorId"):
                            service.remove_catalog_vendor(merged["removedVendorId"])
                        self.reply(merged)
                    return
                if path == "/api/community/posts":
                    if community is None:
                        raise Problem("社区服务未启用", 503, "COMMUNITY_DISABLED")
                    self.limited()
                    user = community.user_from_token(token)
                    self.reply(community.create_post(user, body))
                    return
                comment_match = re.fullmatch(r"/api/community/posts/([^/]+)/comments", path)
                if comment_match:
                    if community is None:
                        raise Problem("社区服务未启用", 503, "COMMUNITY_DISABLED")
                    self.limited()
                    user = community.user_from_token(token)
                    self.reply(community.add_comment(user, comment_match.group(1), body))
                    return
                reply_match = re.fullmatch(r"/api/community/comments/([^/]+)/reply", path)
                if reply_match:
                    if community is None:
                        raise Problem("社区服务未启用", 503, "COMMUNITY_DISABLED")
                    user = community.user_from_token(token)
                    self.reply(community.reply_comment(user, reply_match.group(1), body.get("body")))
                    return
                status_match = re.fullmatch(r"/api/community/comments/([^/]+)/status", path)
                if status_match:
                    if community is None:
                        raise Problem("社区服务未启用", 503, "COMMUNITY_DISABLED")
                    user = community.user_from_token(token)
                    self.reply(community.set_comment_suggestion(user, status_match.group(1), body.get("status")))
                    return
                post_reply_match = re.fullmatch(r"/api/community/posts/([^/]+)/reply", path)
                if post_reply_match:
                    if community is None:
                        raise Problem("社区服务未启用", 503, "COMMUNITY_DISABLED")
                    user = community.user_from_token(token)
                    self.reply(community.reply_post_suggestion(user, post_reply_match.group(1), body.get("body")))
                    return
                post_suggestion_match = re.fullmatch(r"/api/community/posts/([^/]+)/suggestion-status", path)
                if post_suggestion_match:
                    if community is None:
                        raise Problem("社区服务未启用", 503, "COMMUNITY_DISABLED")
                    user = community.user_from_token(token)
                    self.reply(community.set_post_suggestion(user, post_suggestion_match.group(1), body.get("status")))
                    return
                react_match = re.fullmatch(r"/api/community/(posts|comments)/([^/]+)/react", path)
                if react_match:
                    if community is None:
                        raise Problem("社区服务未启用", 503, "COMMUNITY_DISABLED")
                    user = community.user_from_token(token)
                    self.reply(community.react(user, react_match.group(1)[:-1], react_match.group(2), body.get("kind")))
                    return
                if path == "/api/community/reports":
                    if community is None:
                        raise Problem("社区服务未启用", 503, "COMMUNITY_DISABLED")
                    self.limited()
                    user = community.user_from_token(token)
                    self.reply(community.report_content(user, body))
                    return
                if path == "/api/community/follows":
                    if community is None:
                        raise Problem("社区服务未启用", 503, "COMMUNITY_DISABLED")
                    user = community.user_from_token(token)
                    self.reply(community.toggle_follow(user, body.get("targetType"), body.get("targetId")))
                    return
                if path == "/api/community/appeals":
                    if community is None:
                        raise Problem("社区服务未启用", 503, "COMMUNITY_DISABLED")
                    user = community.user_from_token(token)
                    self.reply(community.create_appeal(user, body.get("actionId"), body.get("reason")))
                    return
                admin_review_match = re.fullmatch(r"/api/admin/community/posts/([^/]+)/review", path)
                if admin_review_match:
                    self.admin_token()
                    self.reply(community.admin_review_post(
                        admin_review_match.group(1), body.get("action"), body.get("reason"), body.get("note")
                    ))
                    return
                admin_report_match = re.fullmatch(r"/api/admin/community/reports/([^/]+)/resolve", path)
                if admin_report_match:
                    self.admin_token()
                    self.reply(community.admin_resolve_report(
                        admin_report_match.group(1), body.get("action"), body.get("note")
                    ))
                    return
                if path == "/api/admin/community/merchants":
                    self.admin_token()
                    self.reply(community.admin_save_merchant(
                        body.get("email"), body.get("vendorId"), body.get("name")
                    ))
                    return
                admin_merchant_match = re.fullmatch(r"/api/admin/community/merchants/([^/]+)/status", path)
                if admin_merchant_match:
                    self.admin_token()
                    self.reply(community.admin_set_merchant_status(
                        admin_merchant_match.group(1), body.get("status")
                    ))
                    return
                admin_appeal_match = re.fullmatch(r"/api/admin/community/appeals/([^/]+)/resolve", path)
                if admin_appeal_match:
                    self.admin_token()
                    self.reply(community.admin_resolve_appeal(
                        admin_appeal_match.group(1), body.get("outcome"), body.get("note")
                    ))
                    return
                admin_user_match = re.fullmatch(r"/api/admin/community/users/([^/]+)/penalty", path)
                if admin_user_match:
                    self.admin_token()
                    self.reply(community.admin_user_penalty(
                        admin_user_match.group(1), body.get("action"), body.get("days"), body.get("reason")
                    ))
                    return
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
                payload = {"error": str(e), "code": e.code}
                request_id = getattr(self, "request_id", None)
                if request_id:
                    payload["requestId"] = request_id
                headers = {}
                retry_after = getattr(e, "retryAfter", None)
                if retry_after is not None:
                    headers["Retry-After"] = str(retry_after)
                self.reply(payload, e.status, headers)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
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
    community_db = Path(os.environ.get("COMMUNITY_DB", ROOT / "data" / "community.sqlite"))
    uploads_dir = Path(os.environ.get("UPLOADS_DIR", ROOT / "data" / "uploads"))
    community = CommunityService(
        community_db,
        catalog=catalog,
        campuses=campuses,
        campaigns_seed=campaigns,
        uploads_dir=uploads_dir,
        admin_passcode=os.environ.get("ADMIN_PASSCODE") or None,
        dev_otp=os.environ.get("DEV_OTP") == "1",
    )
    service = RoomService(args.db, catalog + community.community_vendors(), campuses)
    service.cleanup()
    try:
        ai = AiService(args.db, env=os.environ)
    except Exception:
        ai = None
        print("AI 偏好解析初始化失败，已停用；其他服务继续运行。", flush=True)

    def reload_catalog():
        fresh = json.loads(catalog_path.read_text(encoding="utf-8"))
        service.catalog = fresh + community.community_vendors()
        service.by_id = {item["id"]: item for item in service.catalog}
        if campus_path.exists():
            service.campus_doc = json.loads(campus_path.read_text(encoding="utf-8"))
        if campuses_path.exists():
            service.campuses_doc = json.loads(campuses_path.read_text(encoding="utf-8"))
            service.campuses = {
                item["id"]: item
                for item in service.campuses_doc
                if isinstance(item, dict) and item.get("id")
            }

    workbench_root = Path(os.environ.get("WORKBENCH_ROOT", ROOT))
    workbench = Workbench(workbench_root, workbench_root / "data" / "restaurants.json", reload=reload_catalog)
    server = make_server(service, args.host, args.port, campus=campus,
                         campuses=campuses, campaigns=campaigns, community=community,
                         workbench=workbench, ai=ai)
    print(f"今晚吃啥已启动：http://localhost:{args.port}", flush=True)
    addresses = {info[4][0] for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET)}
    for address in sorted(addresses):
        if not address.startswith("127."):
            print(f"同一 Wi-Fi 手机访问：http://{address}:{args.port}", flush=True)
    print("安卓 App：在右上角连接设置中填写同一服务地址。Ctrl+C 停止。", flush=True)
    print(f"饭搭子社区：http://localhost:{args.port}/community  共建：/contribute  后台（含商家工作台）：/admin  社区管理：/admin/community", flush=True)
    if community.generated_admin_passcode:
        print(f"后台临时口令：{community.generated_admin_passcode}", flush=True)
    if community.dev_otp:
        print("开发模式 OTP 已开启：验证码会显示在页面并打印到控制台。生产请设置 DEV_OTP=0 并接入邮件服务。", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n饭局已保存，下次启动可继续。", flush=True)
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
