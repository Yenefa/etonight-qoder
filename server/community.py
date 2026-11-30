"""Local-first community backend: email OTP, submissions, photos, points and an
admin review queue. It uses its own SQLite database so the two-person room
invariants in core.py stay untouched. Production email/Storage adapters are
deliberately pluggable and documented in docs/数据与接口.md."""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import math
import re
import secrets
import sqlite3
import time
import unicodedata
from contextlib import contextmanager
from datetime import datetime, timedelta
from pathlib import Path
from urllib.parse import quote

try:
    from .core import Problem
except ImportError:  # pragma: no cover - script mode
    from core import Problem

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
NAME_RE = re.compile(r"[\s\W_]+", re.UNICODE)
PHOTO_TYPES = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
}
MAX_PHOTO_BYTES = 1_500_000
POINTS_PER_STORE = 50
COMMUNITY_TYPES = {
    "merchant_offer": "限时优惠",
    "merchant_new": "新品上架",
    "merchant_story": "店铺日常",
    "user_review": "同学晒图",
    "user_ask": "求推荐",
    "user_suggestion": "给商家提建议",
}
MERCHANT_TYPES = {"merchant_offer", "merchant_new", "merchant_story"}
USER_TYPES = {"user_review", "user_ask", "user_suggestion"}
REPORT_PRIORITIES = {
    "food_safety": "P0",
    "privacy": "P1",
    "fraud": "P1",
    "harassment": "P1",
    "fake_offer": "P2",
    "spam": "P2",
    "copyright": "P2",
    "other": "P3",
}
REPORT_REASONS = {
    "food_safety": "食品安全",
    "privacy": "隐私泄露",
    "fraud": "欺诈/假优惠",
    "harassment": "人身攻击",
    "fake_offer": "虚假优惠",
    "spam": "广告/站外导流",
    "copyright": "盗图/侵权",
    "other": "其他",
}
SENSITIVE_TERMS = (
    "微信", "加我", "二维码", "代购", "博彩", "贷款", "返现", "有偿删帖",
    "包治", "根治", "最便宜", "第一名",
)


def _hash(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def _token() -> str:
    return secrets.token_urlsafe(32)


def _now() -> float:
    return time.time()


def _today() -> str:
    return datetime.now().strftime("%Y-%m-%d")


def normalize_name(value: str) -> str:
    text = unicodedata.normalize("NFKC", str(value or "")).lower()
    return NAME_RE.sub("", text)


def default_nickname(email: str) -> str:
    local = str(email or "").split("@", 1)[0].strip()
    local = re.sub(r"[^0-9A-Za-z\u4e00-\u9fff_-]+", "", local)
    return (local[:18] or "同学")


def haversine_meters(lat1, lng1, lat2, lng2):
    radius = 6_371_000
    dlat = math.radians(lat2 - lat1)
    dlng = math.radians(lng2 - lng1)
    a = (
        math.sin(dlat / 2) ** 2
        + math.cos(math.radians(lat1))
        * math.cos(math.radians(lat2))
        * math.sin(dlng / 2) ** 2
    )
    return 2 * radius * math.asin(math.sqrt(a))


class CommunityService:
    def __init__(
        self,
        database: str | Path,
        *,
        catalog=None,
        campuses=None,
        campaigns_seed=None,
        uploads_dir: str | Path | None = None,
        admin_passcode: str | None = None,
        dev_otp: bool = True,
    ):
        self.database = str(database)
        self.catalog = list(catalog or [])
        self.campuses = {item.get("id"): item for item in (campuses or []) if item.get("id")}
        self.uploads_dir = Path(uploads_dir or Path(database).with_name("uploads"))
        self.uploads_dir.mkdir(parents=True, exist_ok=True)
        self.dev_otp = dev_otp
        self.generated_admin_passcode = None
        self.admin_passcode = admin_passcode
        if not self.admin_passcode:
            self.admin_passcode = secrets.token_urlsafe(9)
            self.generated_admin_passcode = self.admin_passcode
        Path(self.database).parent.mkdir(parents=True, exist_ok=True)
        with self.connection() as db:
            db.executescript(
                """
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS users (
                    id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, nickname TEXT,
                    muted_until REAL NOT NULL DEFAULT 0,
                    banned INTEGER NOT NULL DEFAULT 0,
                    created_at REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS otp_codes (
                    email TEXT PRIMARY KEY, code_hash TEXT NOT NULL, expires REAL NOT NULL,
                    attempts INTEGER NOT NULL DEFAULT 0, last_sent REAL NOT NULL,
                    sent_day TEXT NOT NULL, sent_count INTEGER NOT NULL DEFAULT 0
                );
                CREATE TABLE IF NOT EXISTS user_sessions (
                    token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS admin_sessions (
                    token_hash TEXT PRIMARY KEY, expires REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS submissions (
                    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, campus_id TEXT NOT NULL,
                    name TEXT NOT NULL, kind TEXT NOT NULL, category TEXT NOT NULL,
                    region TEXT NOT NULL, address TEXT, lat REAL, lng REAL,
                    coord_system TEXT, location_note TEXT, hours_note TEXT,
                    price INTEGER NOT NULL DEFAULT 0, description TEXT,
                    status TEXT NOT NULL DEFAULT 'pending',
                    duplicate_of TEXT, duplicate_reason TEXT,
                    review_note TEXT, reviewed_at REAL,
                    created_at REAL NOT NULL, updated_at REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS photos (
                    id TEXT PRIMARY KEY, submission_id TEXT, user_id TEXT NOT NULL,
                    path TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
                    sha256 TEXT NOT NULL, created_at REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS ledger (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id TEXT NOT NULL, delta INTEGER NOT NULL, reason TEXT NOT NULL,
                    ref TEXT NOT NULL, created_at REAL NOT NULL,
                    UNIQUE(user_id, reason, ref)
                );
                CREATE TABLE IF NOT EXISTS campaigns (
                    id TEXT PRIMARY KEY, title TEXT NOT NULL, subtitle TEXT,
                    image TEXT, cta_label TEXT NOT NULL, link_type TEXT NOT NULL,
                    link_url TEXT NOT NULL, campus_id TEXT,
                    starts_at TEXT NOT NULL, ends_at TEXT NOT NULL,
                    priority INTEGER NOT NULL, enabled INTEGER NOT NULL,
                    created_at REAL NOT NULL, updated_at REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS community_vendors (
                    id TEXT PRIMARY KEY, submission_id TEXT NOT NULL UNIQUE,
                    campus_id TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, category TEXT NOT NULL,
                    region TEXT NOT NULL, price INTEGER NOT NULL,
                    description TEXT, image TEXT, address TEXT, lat REAL, lng REAL,
                    coord_system TEXT, location_note TEXT, hours_note TEXT,
                    active INTEGER NOT NULL DEFAULT 1, created_at REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS audit_log (
                    id INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT NOT NULL,
                    action TEXT NOT NULL, target TEXT, detail TEXT, created_at REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS community_posts (
                    id TEXT PRIMARY KEY, author_user_id TEXT NOT NULL,
                    merchant_id TEXT, campus_id TEXT NOT NULL, vendor_id TEXT,
                    type TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'pending',
                    review_status TEXT NOT NULL DEFAULT 'pending',
                    risk_level TEXT NOT NULL DEFAULT 'none',
                    risk_flags TEXT NOT NULL DEFAULT '[]',
                    review_note TEXT,
                    suggestion_status TEXT,
                    merchant_reply TEXT, merchant_reply_at REAL,
                    hidden_by_report INTEGER NOT NULL DEFAULT 0,
                    want_count INTEGER NOT NULL DEFAULT 0,
                    helpful_count INTEGER NOT NULL DEFAULT 0,
                    comment_count INTEGER NOT NULL DEFAULT 0,
                    report_count INTEGER NOT NULL DEFAULT 0,
                    created_at REAL NOT NULL, updated_at REAL NOT NULL,
                    published_at REAL, expires_at REAL
                );
                CREATE TABLE IF NOT EXISTS post_offers (
                    post_id TEXT PRIMARY KEY,
                    deal_title TEXT NOT NULL,
                    price INTEGER NOT NULL,
                    original_price INTEGER,
                    valid_from REAL NOT NULL,
                    valid_until REAL NOT NULL,
                    quota_per_day INTEGER,
                    usage TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS post_media (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    post_id TEXT NOT NULL, url TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0,
                    photo_id TEXT
                );
                CREATE TABLE IF NOT EXISTS comments (
                    id TEXT PRIMARY KEY, post_id TEXT NOT NULL,
                    author_user_id TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'comment',
                    body TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'published',
                    suggestion_status TEXT,
                    merchant_reply TEXT, merchant_reply_at REAL,
                    hidden_by_report INTEGER NOT NULL DEFAULT 0,
                    helpful_count INTEGER NOT NULL DEFAULT 0,
                    report_count INTEGER NOT NULL DEFAULT 0,
                    created_at REAL NOT NULL, updated_at REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS comment_media (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    comment_id TEXT NOT NULL, url TEXT NOT NULL,
                    sort INTEGER NOT NULL DEFAULT 0, photo_id TEXT
                );
                CREATE TABLE IF NOT EXISTS reactions (
                    user_id TEXT NOT NULL, target_type TEXT NOT NULL,
                    target_id TEXT NOT NULL, kind TEXT NOT NULL, created_at REAL NOT NULL,
                    PRIMARY KEY (user_id, target_type, target_id, kind)
                );
                CREATE TABLE IF NOT EXISTS merchant_accounts (
                    id TEXT PRIMARY KEY, vendor_id TEXT NOT NULL UNIQUE,
                    campus_id TEXT NOT NULL, name TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'pending',
                    owner_user_id TEXT NOT NULL,
                    created_at REAL NOT NULL, verified_at REAL
                );
                CREATE TABLE IF NOT EXISTS reports (
                    id TEXT PRIMARY KEY, reporter_user_id TEXT NOT NULL,
                    target_type TEXT NOT NULL, target_id TEXT NOT NULL,
                    reason TEXT NOT NULL, detail TEXT,
                    priority TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open',
                    resolution_note TEXT, created_at REAL NOT NULL, resolved_at REAL
                );
                CREATE TABLE IF NOT EXISTS moderation_actions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    target_type TEXT NOT NULL, target_id TEXT NOT NULL,
                    action TEXT NOT NULL, reason_code TEXT NOT NULL,
                    note TEXT, actor TEXT NOT NULL,
                    appealable INTEGER NOT NULL DEFAULT 1,
                    created_at REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS appeals (
                    id TEXT PRIMARY KEY, action_id INTEGER NOT NULL,
                    user_id TEXT NOT NULL, reason TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'open',
                    outcome_note TEXT, created_at REAL NOT NULL, resolved_at REAL,
                    UNIQUE(action_id, user_id)
                );
                CREATE TABLE IF NOT EXISTS community_follows (
                    user_id TEXT NOT NULL, target_type TEXT NOT NULL,
                    target_id TEXT NOT NULL, created_at REAL NOT NULL,
                    PRIMARY KEY (user_id, target_type, target_id)
                );
                CREATE TABLE IF NOT EXISTS user_penalties (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    user_id TEXT NOT NULL, action TEXT NOT NULL,
                    until REAL NOT NULL DEFAULT 0, reason TEXT,
                    actor TEXT NOT NULL, created_at REAL NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_community_posts_feed
                    ON community_posts(campus_id, status, published_at);
                CREATE INDEX IF NOT EXISTS idx_community_comments_post
                    ON comments(post_id, created_at);
                CREATE INDEX IF NOT EXISTS idx_comment_media_comment
                    ON comment_media(comment_id, sort);
                """
            )
            user_columns = {row[1] for row in db.execute("PRAGMA table_info(users)")}
            if "nickname" not in user_columns:
                db.execute("ALTER TABLE users ADD COLUMN nickname TEXT")
            if "muted_until" not in user_columns:
                db.execute("ALTER TABLE users ADD COLUMN muted_until REAL NOT NULL DEFAULT 0")
            if "banned" not in user_columns:
                db.execute("ALTER TABLE users ADD COLUMN banned INTEGER NOT NULL DEFAULT 0")
            columns = {row[1] for row in db.execute("PRAGMA table_info(community_vendors)")}
            if "campus_id" not in columns:
                db.execute("ALTER TABLE community_vendors ADD COLUMN campus_id TEXT NOT NULL DEFAULT ''")
            count = db.execute("SELECT COUNT(*) FROM campaigns").fetchone()[0]
            if count == 0:
                for item in campaigns_seed or []:
                    self._save_campaign_row(db, item, commit=False)
        self.seed_demo_posts()

    @contextmanager
    def connection(self):
        db = sqlite3.connect(self.database, timeout=15, isolation_level=None)
        db.row_factory = sqlite3.Row
        try:
            yield db
        finally:
            db.close()

    @contextmanager
    def transaction(self):
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            try:
                yield db
                db.execute("COMMIT")
            except BaseException:
                db.execute("ROLLBACK")
                raise

    # ---------- auth ----------
    def _email(self, value):
        email = str(value or "").strip().lower()
        if not EMAIL_RE.fullmatch(email) or len(email) > 120:
            raise Problem("请输入有效的邮箱地址")
        return email

    def request_code(self, email_value):
        email = self._email(email_value)
        now = _now()
        with self.transaction() as db:
            row = db.execute("SELECT * FROM otp_codes WHERE email=?", (email,)).fetchone()
            if row and now - row["last_sent"] < 60:
                raise Problem("验证码发得太快了，请 60 秒后再试", 429, "OTP_RATE_LIMIT")
            day, count = _today(), 1
            if row and row["sent_day"] == day:
                if row["sent_count"] >= 5:
                    raise Problem("今天这个邮箱的验证码次数已用完", 429, "OTP_DAILY_LIMIT")
                count = row["sent_count"] + 1
            code = f"{secrets.randbelow(1_000_000):06d}"
            db.execute(
                "INSERT INTO otp_codes(email,code_hash,expires,attempts,last_sent,sent_day,sent_count) "
                "VALUES(?,?,?,0,?,?,?) ON CONFLICT(email) DO UPDATE SET "
                "code_hash=excluded.code_hash,expires=excluded.expires,attempts=0,"
                "last_sent=excluded.last_sent,sent_day=excluded.sent_day,sent_count=excluded.sent_count",
                (email, _hash(f"{email}:{code}"), now + 300, now, day, count),
            )
        result = {"email": email, "expiresIn": 300}
        if self.dev_otp:
            result["devCode"] = code
            print(f"[DEV OTP] {email}: {code}", flush=True)
        return result

    def verify_code(self, email_value, code_value):
        email = self._email(email_value)
        code = str(code_value or "").strip()
        if not re.fullmatch(r"\d{6}", code):
            raise Problem("请输入 6 位验证码")
        now = _now()
        with self.transaction() as db:
            row = db.execute("SELECT * FROM otp_codes WHERE email=?", (email,)).fetchone()
            if not row or row["expires"] < now:
                raise Problem("验证码已过期，请重新获取", 400, "OTP_EXPIRED")
            if row["attempts"] >= 5:
                raise Problem("验证码尝试次数过多，请重新获取", 429, "OTP_LOCKED")
            if not hmac.compare_digest(row["code_hash"], _hash(f"{email}:{code}")):
                db.execute("UPDATE otp_codes SET attempts=attempts+1 WHERE email=?", (email,))
                raise Problem("验证码不正确", 400, "OTP_INVALID")
            db.execute("DELETE FROM otp_codes WHERE email=?", (email,))
            user = db.execute("SELECT * FROM users WHERE email=?", (email,)).fetchone()
            if not user:
                user_id = f"u_{secrets.token_hex(8)}"
                db.execute(
                    "INSERT INTO users(id,email,nickname,created_at) VALUES(?,?,?,?)",
                    (user_id, email, default_nickname(email), now),
                )
                user = db.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
            elif not user["nickname"]:
                db.execute("UPDATE users SET nickname=? WHERE id=?", (default_nickname(email), user["id"]))
                user = db.execute("SELECT * FROM users WHERE id=?", (user["id"],)).fetchone()
            token = _token()
            db.execute(
                "INSERT INTO user_sessions(token_hash,user_id,expires) VALUES(?,?,?)",
                (_hash(token), user["id"], now + 30 * 86400),
            )
        return {
            "token": token,
            "user": {
                "id": user["id"], "email": user["email"],
                "nickname": user["nickname"] or default_nickname(email),
                "mutedUntil": user["muted_until"] or 0,
                "banned": bool(user["banned"]),
            },
            "points": self.points(user["id"]),
        }

    def user_from_token(self, token):
        token = str(token or "")
        if not token:
            raise Problem("请先登录", 401, "AUTH_REQUIRED")
        with self.connection() as db:
            row = db.execute(
                "SELECT u.* FROM user_sessions s JOIN users u ON u.id=s.user_id "
                "WHERE s.token_hash=? AND s.expires>?",
                (_hash(token), _now()),
            ).fetchone()
        if not row:
            raise Problem("登录已过期，请重新登录", 401, "AUTH_REQUIRED")
        return {
            "id": row["id"],
            "email": row["email"],
            "nickname": row["nickname"] or default_nickname(row["email"]),
            "mutedUntil": row["muted_until"] or 0,
            "banned": bool(row["banned"]),
        }

    def logout_user(self, token):
        with self.connection() as db:
            db.execute("DELETE FROM user_sessions WHERE token_hash=?", (_hash(str(token or "")),))

    def points(self, user_id):
        with self.connection() as db:
            row = db.execute("SELECT COALESCE(SUM(delta),0) AS total FROM ledger WHERE user_id=?", (user_id,)).fetchone()
        return int(row["total"])

    # ---------- admin ----------
    def login_admin(self, passcode):
        if not hmac.compare_digest(str(passcode or ""), self.admin_passcode):
            raise Problem("口令不正确", 403, "ADMIN_DENIED")
        token = _token()
        with self.connection() as db:
            db.execute("INSERT INTO admin_sessions(token_hash,expires) VALUES(?,?)", (_hash(token), _now() + 86400))
        return token

    def admin_from_token(self, token):
        token = str(token or "")
        if not token:
            raise Problem("请先登录后台", 401, "ADMIN_REQUIRED")
        with self.connection() as db:
            row = db.execute("SELECT * FROM admin_sessions WHERE token_hash=? AND expires>?", (_hash(token), _now())).fetchone()
        if not row:
            raise Problem("后台登录已过期", 401, "ADMIN_REQUIRED")
        return True

    def logout_admin(self, token):
        with self.connection() as db:
            db.execute("DELETE FROM admin_sessions WHERE token_hash=?", (_hash(str(token or "")),))

    def audit(self, actor, action, target=None, detail=None, db=None):
        sql = "INSERT INTO audit_log(actor,action,target,detail,created_at) VALUES(?,?,?,?,?)"
        values = (actor, action, target, detail, _now())
        if db is not None:
            db.execute(sql, values)
            return
        with self.connection() as conn:
            conn.execute(sql, values)

    # ---------- photos / submissions ----------
    def upload_photo(self, user, name, mime, data):
        mime = str(mime or "").lower()
        if mime not in PHOTO_TYPES:
            raise Problem("只支持 JPG / PNG / WebP 图片")
        try:
            raw = base64.b64decode(str(data or ""), validate=True)
        except (ValueError, TypeError):
            raise Problem("图片数据不正确")
        if not raw or len(raw) > MAX_PHOTO_BYTES:
            raise Problem("图片需小于 1.5MB")
        signatures = {
            "image/jpeg": raw.startswith(b"\xff\xd8\xff"),
            "image/png": raw.startswith(b"\x89PNG\r\n\x1a\n"),
            "image/webp": raw.startswith(b"RIFF") and raw[8:12] == b"WEBP",
        }
        if not signatures.get(mime, False):
            raise Problem("图片内容与类型不匹配")
        digest = hashlib.sha256(raw).hexdigest()
        photo_id = f"p_{secrets.token_hex(8)}"
        filename = f"{photo_id}{PHOTO_TYPES[mime]}"
        (self.uploads_dir / filename).write_bytes(raw)
        with self.connection() as db:
            db.execute(
                "INSERT INTO photos(id,submission_id,user_id,path,mime,size,sha256,created_at) "
                "VALUES(?,?,?,?,?,?,?,?)",
                (photo_id, None, user["id"], f"/uploads/{filename}", mime, len(raw), digest, _now()),
            )
        return {"id": photo_id, "url": f"/uploads/{filename}", "size": len(raw), "mime": mime}

    def _campus(self, campus_id):
        campus = self.campuses.get(campus_id)
        if not campus:
            raise Problem("请选择有效的学校")
        return campus

    def create_submission(self, user, payload):
        campus = self._campus(payload.get("campusId"))
        name = str(payload.get("name") or "").strip()
        if not 2 <= len(name) <= 40:
            raise Problem("店名需在 2–40 个字之间")
        kind = str(payload.get("kind") or "shop")
        if kind not in ("shop", "stall", "canteen"):
            raise Problem("商家类型无效")
        category = str(payload.get("category") or "").strip()
        region = str(payload.get("region") or "").strip()
        if category not in {item["name"] for item in campus.get("categories", [])}:
            raise Problem("请选择有效的分类")
        if region not in set(campus.get("regions", [])):
            raise Problem("请选择有效的区域")
        lat, lng = payload.get("lat"), payload.get("lng")
        if not isinstance(lat, (int, float)) or not isinstance(lng, (int, float)):
            raise Problem("请获取定位后再提交")
        if not (-90 <= lat <= 90 and -180 <= lng <= 180):
            raise Problem("定位坐标不正确")
        price = payload.get("price", 0)
        if not isinstance(price, int) or not 0 <= price <= 100:
            raise Problem("人均价格需在 0–100 元之间")
        photo_ids = payload.get("photoIds") or []
        if not isinstance(photo_ids, list) or not 1 <= len(photo_ids) <= 3:
            raise Problem("请上传 1–3 张照片")
        description = str(payload.get("description") or "").strip()[:200]
        address = str(payload.get("address") or "").strip()[:120] or None
        location_note = str(payload.get("locationNote") or "").strip()[:120] or None
        if kind == "stall" and not location_note:
            raise Problem("摊位请填写位置说明（以现场为准）")
        with self.transaction() as db:
            photos = []
            for photo_id in photo_ids:
                photo = db.execute("SELECT * FROM photos WHERE id=? AND user_id=? AND submission_id IS NULL", (photo_id, user["id"])).fetchone()
                if not photo:
                    raise Problem("照片无效或已被使用")
                photos.append(photo)
            duplicate_of, duplicate_reason, duplicate_kind = self._find_duplicate(
                db, name, lat, lng, campus["id"]
            )
            if duplicate_kind == "name":
                raise Problem("这家店已经在目录里或已有人提交，请等待审核", 409, "DUPLICATE_SUBMISSION")
            submission_id = f"s_{secrets.token_hex(8)}"
            now = _now()
            db.execute(
                "INSERT INTO submissions(id,user_id,campus_id,name,kind,category,region,address,lat,lng,"
                "coord_system,location_note,hours_note,price,description,status,duplicate_of,duplicate_reason,"
                "created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (submission_id, user["id"], campus["id"], name, kind, category, region, address, lat, lng,
                 "WGS84", location_note, str(payload.get("hoursNote") or "")[:120] or None,
                 price, description, "pending", duplicate_of, duplicate_reason, now, now),
            )
            for photo in photos:
                db.execute("UPDATE photos SET submission_id=? WHERE id=?", (submission_id, photo["id"]))
        return self._submission(submission_id)

    def _find_duplicate(self, db, name, lat, lng, campus_id):
        target = normalize_name(name)
        campus = self.campuses.get(campus_id) or {}
        campus_ids = set(campus.get("catalogIds") or [])
        candidates = []
        for item in self.catalog:
            if campus_ids and item["id"] not in campus_ids:
                continue
            candidates.append((item["id"], item["name"], item.get("coordinates")))
        for row in db.execute(
            "SELECT id,name,lat,lng FROM submissions "
            "WHERE status IN ('pending','approved') AND campus_id=?",
            (campus_id,),
        ):
            candidates.append(
                (row["id"], row["name"],
                 {"latitude": row["lat"], "longitude": row["lng"]} if row["lat"] is not None else None)
            )
        near = None
        for item_id, item_name, coords in candidates:
            if normalize_name(item_name) == target:
                return item_id, "同名", "name"
            if near is None and coords and coords.get("latitude") is not None and coords.get("longitude") is not None:
                if haversine_meters(lat, lng, coords["latitude"], coords["longitude"]) <= 500:
                    near = (item_id, "500 米内", "near")
        return near if near else (None, None, None)

    def _photos(self, db, submission_id):
        return [
            {"id": row["id"], "url": row["path"], "mime": row["mime"], "size": row["size"]}
            for row in db.execute("SELECT * FROM photos WHERE submission_id=? ORDER BY created_at", (submission_id,))
        ]

    def _submission(self, submission_id):
        with self.connection() as db:
            row = db.execute("SELECT * FROM submissions WHERE id=?", (submission_id,)).fetchone()
            if not row:
                raise Problem("提交记录不存在", 404, "NOT_FOUND")
            data = dict(row)
            data["photos"] = self._photos(db, submission_id)
            return data

    def my_submissions(self, user):
        with self.connection() as db:
            rows = db.execute("SELECT * FROM submissions WHERE user_id=? ORDER BY created_at DESC", (user["id"],)).fetchall()
            return [{**dict(row), "photos": self._photos(db, row["id"])} for row in rows]

    def admin_submissions(self, status=None):
        with self.connection() as db:
            query = (
                "SELECT s.*, u.email FROM submissions s JOIN users u ON u.id=s.user_id"
                + (" WHERE s.status=?" if status else "")
                + " ORDER BY s.created_at DESC"
            )
            rows = db.execute(query, (status,) if status else ()).fetchall()
            return [{**dict(row), "photos": self._photos(db, row["id"])} for row in rows]

    def _vendor_from_submission(self, submission, photos):
        image = photos[0]["url"] if photos else "/food-fallback.svg"
        now_date = datetime.now().strftime("%Y-%m-%d")
        return {
            "id": f"community-{submission['id']}",
            "campusId": submission["campus_id"],
            "name": submission["name"],
            "kind": submission["kind"],
            "category": submission["category"],
            "region": submission["region"],
            "price": submission["price"],
            "priceMax": None,
            "currency": "CNY",
            "image": image,
            "description": submission["description"] or "同学提交、后台审核通过的店铺。",
            "tags": ["同学共建"],
            "demo": False,
            "locationLabel": submission["address"] or "位置见说明",
            "address": submission["address"],
            "floor": None,
            "window": None,
            "distanceMeters": None,
            "coordinates": {
                "latitude": submission["lat"],
                "longitude": submission["lng"],
                "system": "WGS84",
                "source": "field_gps",
                "accuracyMeters": None,
            },
            "hours": [],
            "hoursNote": submission["hours_note"],
            "locationPrecision": "gate" if submission["kind"] == "stall" else "storefront",
            "locationNote": submission["location_note"],
            "servesRecipeIds": [],
            "verification": {
                "status": "verified",
                "source": f"{now_date} 用户提交，后台审核通过",
                "verifiedAt": now_date,
                "method": "vendor_contact",
            },
            "imageSource": {
                "provider": "同学实拍",
                "url": "",
                "kind": "on-site-photo",
                "note": "提交者确认有权使用",
                "license": "提交者授权，仅限本项目使用",
                "takenAt": now_date,
            },
        }

    def review_submission(self, submission_id, action, note=None):
        now = _now()
        with self.transaction() as db:
            row = db.execute("SELECT * FROM submissions WHERE id=?", (submission_id,)).fetchone()
            if not row:
                raise Problem("提交记录不存在", 404, "NOT_FOUND")
            if action == "approve" and row["status"] == "approved":
                return {"status": "approved", "points": POINTS_PER_STORE}
            if action == "reject" and row["status"] == "rejected":
                return {"status": "rejected", "points": 0}
            if action == "revoke" and row["status"] == "revoked":
                return {"status": "revoked", "points": -POINTS_PER_STORE}
            if action == "approve" and row["status"] == "pending":
                db.execute("UPDATE submissions SET status='approved',review_note=?,reviewed_at=?,updated_at=? WHERE id=?", (note, now, now, submission_id))
                photos = self._photos(db, submission_id)
                vendor = self._vendor_from_submission(dict(row), photos)
                db.execute(
                    "INSERT INTO community_vendors(id,submission_id,campus_id,name,kind,category,region,price,description,image,address,lat,lng,coord_system,location_note,hours_note,active,created_at) "
                    "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?) "
                    "ON CONFLICT(submission_id) DO UPDATE SET active=1",
                    (vendor["id"], submission_id, vendor["campusId"], vendor["name"], vendor["kind"], vendor["category"], vendor["region"], vendor["price"], vendor["description"], vendor["image"], vendor["address"], row["lat"], row["lng"], "WGS84", row["location_note"], row["hours_note"], now),
                )
                db.execute(
                    "INSERT OR IGNORE INTO ledger(user_id,delta,reason,ref,created_at) VALUES(?,?,?,?,?)",
                    (row["user_id"], POINTS_PER_STORE, "submission_approved", submission_id, now),
                )
                self.audit("admin", "approve_submission", submission_id, note, db=db)
                return {"status": "approved", "vendor": vendor, "points": POINTS_PER_STORE}
            if action == "reject" and row["status"] == "pending":
                db.execute("UPDATE submissions SET status='rejected',review_note=?,reviewed_at=?,updated_at=? WHERE id=?", (note, now, now, submission_id))
                self.audit("admin", "reject_submission", submission_id, note, db=db)
                return {"status": "rejected", "points": 0}
            if action == "revoke" and row["status"] == "approved":
                db.execute("UPDATE submissions SET status='revoked',review_note=?,reviewed_at=?,updated_at=? WHERE id=?", (note, now, now, submission_id))
                db.execute("UPDATE community_vendors SET active=0 WHERE submission_id=?", (submission_id,))
                db.execute(
                    "INSERT OR IGNORE INTO ledger(user_id,delta,reason,ref,created_at) VALUES(?,?,?,?,?)",
                    (row["user_id"], -POINTS_PER_STORE, "submission_revoked", submission_id, now),
                )
                self.audit("admin", "revoke_submission", submission_id, note, db=db)
                return {"status": "revoked", "points": -POINTS_PER_STORE}
        raise Problem("当前状态不能执行这个操作", 409, "WRONG_STATUS")

    def merge_submission(self, submission_id, target_id):
        with self.transaction() as db:
            row = db.execute("SELECT * FROM submissions WHERE id=?", (submission_id,)).fetchone()
            if not row or row["status"] not in ("pending", "approved"):
                raise Problem("当前提交不能合并", 409, "WRONG_STATUS")
            target = db.execute("SELECT * FROM submissions WHERE id=?", (target_id,)).fetchone()
            if target:
                if target["status"] in ("rejected", "revoked", "merged"):
                    raise Problem("合并目标状态不能作为主记录", 409, "WRONG_STATUS")
                cursor = target
                for _ in range(20):
                    if not cursor or not cursor["duplicate_of"]:
                        break
                    if cursor["duplicate_of"] == submission_id:
                        raise Problem("合并关系不能成环", 409, "MERGE_CYCLE")
                    cursor = db.execute(
                        "SELECT * FROM submissions WHERE id=?", (cursor["duplicate_of"],)
                    ).fetchone()
            elif not any(item.get("id") == target_id for item in self.catalog):
                raise Problem("合并目标不存在", 404, "NOT_FOUND")
            now = _now()
            removed_vendor_id = None
            if row["status"] == "approved":
                removed_vendor_id = f"community-{submission_id}"
                db.execute("UPDATE community_vendors SET active=0 WHERE submission_id=?", (submission_id,))
                db.execute(
                    "INSERT OR IGNORE INTO ledger(user_id,delta,reason,ref,created_at) VALUES(?,?,?,?,?)",
                    (row["user_id"], -POINTS_PER_STORE, "submission_merged", submission_id, now),
                )
            db.execute("UPDATE submissions SET status='merged',duplicate_of=?,reviewed_at=?,updated_at=? WHERE id=?", (target_id, now, now, submission_id))
            self.audit("admin", "merge_submission", submission_id, target_id, db=db)
        return {
            "status": "merged",
            "target": target_id,
            "removedVendorId": removed_vendor_id,
            "points": -POINTS_PER_STORE if removed_vendor_id else 0,
        }

    def community_vendors(self):
        with self.connection() as db:
            rows = db.execute("SELECT * FROM community_vendors WHERE active=1 ORDER BY created_at").fetchall()
        vendors = []
        for row in rows:
            vendors.append(
                {
                    "id": row["id"],
                    "campusId": row["campus_id"],
                    "name": row["name"],
                    "kind": row["kind"],
                    "category": row["category"],
                    "region": row["region"],
                    "price": row["price"],
                    "priceMax": None,
                    "currency": "CNY",
                    "image": row["image"] or "/food-fallback.svg",
                    "description": row["description"] or "同学提交、后台审核通过的店铺。",
                    "tags": ["同学共建"],
                    "demo": False,
                    "locationLabel": row["address"] or "位置见说明",
                    "address": row["address"],
                    "floor": None,
                    "window": None,
                    "distanceMeters": None,
                    "coordinates": {
                        "latitude": row["lat"],
                        "longitude": row["lng"],
                        "system": "WGS84",
                        "source": "field_gps",
                        "accuracyMeters": None,
                    },
                    "hours": [],
                    "hoursNote": row["hours_note"],
                    "locationPrecision": "gate" if row["kind"] == "stall" else "storefront",
                    "locationNote": row["location_note"],
                    "servesRecipeIds": [],
                    "verification": {
                        "status": "verified",
                        "source": "用户提交，后台审核通过",
                        "verifiedAt": datetime.fromtimestamp(row["created_at"]).strftime("%Y-%m-%d"),
                        "method": "vendor_contact",
                    },
                    "imageSource": {
                        "provider": "同学实拍",
                        "url": "",
                        "kind": "on-site-photo",
                        "note": "提交者确认有权使用",
                        "license": "提交者授权，仅限本项目使用",
                        "takenAt": datetime.fromtimestamp(row["created_at"]).strftime("%Y-%m-%d"),
                    },
                }
            )
        return vendors

    # ---------- campaigns ----------
    def _campaign_row(self, row):
        return {
            "id": row["id"], "title": row["title"], "subtitle": row["subtitle"],
            "image": row["image"], "ctaLabel": row["cta_label"],
            "linkType": row["link_type"], "linkUrl": row["link_url"],
            "campusId": row["campus_id"], "startsAt": row["starts_at"],
            "endsAt": row["ends_at"], "priority": row["priority"],
            "enabled": bool(row["enabled"]),
        }

    def _save_campaign_row(self, db, campaign, commit=True):
        now = _now()
        db.execute(
            "INSERT INTO campaigns(id,title,subtitle,image,cta_label,link_type,link_url,campus_id,starts_at,ends_at,priority,enabled,created_at,updated_at) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET "
            "title=excluded.title,subtitle=excluded.subtitle,image=excluded.image,cta_label=excluded.cta_label,"
            "link_type=excluded.link_type,link_url=excluded.link_url,campus_id=excluded.campus_id,"
            "starts_at=excluded.starts_at,ends_at=excluded.ends_at,priority=excluded.priority,"
            "enabled=excluded.enabled,updated_at=excluded.updated_at",
            (
                campaign.get("id"), campaign.get("title"), campaign.get("subtitle"),
                campaign.get("image"), campaign.get("ctaLabel"), campaign.get("linkType"),
                campaign.get("linkUrl"), campaign.get("campusId"), campaign.get("startsAt"),
                campaign.get("endsAt"), int(campaign.get("priority", 0)),
                1 if campaign.get("enabled") else 0, now, now,
            ),
        )

    def campaigns(self):
        with self.connection() as db:
            return [self._campaign_row(row) for row in db.execute("SELECT * FROM campaigns ORDER BY priority DESC, starts_at").fetchall()]

    def save_campaign(self, payload):
        campaign = dict(payload or {})
        if not str(campaign.get("id") or "").strip():
            campaign["id"] = f"c_{secrets.token_hex(6)}"
        for key in ("title", "ctaLabel", "linkType", "linkUrl", "startsAt", "endsAt"):
            if not str(campaign.get(key) or "").strip():
                raise Problem(f"活动缺少 {key}")
        if campaign["linkType"] not in ("internal", "external"):
            raise Problem("linkType 无效")
        if campaign["linkType"] == "internal" and campaign["linkUrl"] not in (
            "ingredients", "create-room", "join-room", "catalog", "community",
        ):
            raise Problem("内链动作无效")
        if campaign["linkType"] == "external" and not str(campaign["linkUrl"]).startswith(("http://", "https://")):
            raise Problem("外链必须是 http(s)")
        try:
            starts = datetime.fromisoformat(str(campaign["startsAt"]).replace("Z", "+00:00"))
            ends = datetime.fromisoformat(str(campaign["endsAt"]).replace("Z", "+00:00"))
        except ValueError:
            raise Problem("活动时间必须是 ISO 格式")
        if starts >= ends:
            raise Problem("活动开始时间必须早于结束时间")
        if campaign.get("campusId") not in (None, "") and campaign["campusId"] not in self.campuses:
            raise Problem("活动校区不存在")
        priority = campaign.get("priority", 0)
        if not isinstance(priority, int) or not 0 <= priority <= 100:
            raise Problem("活动优先级需在 0–100 之间")
        with self.transaction() as db:
            self._save_campaign_row(db, campaign)
        self.audit("admin", "save_campaign", campaign["id"])
        return campaign

    def delete_campaign(self, campaign_id):
        with self.connection() as db:
            db.execute("DELETE FROM campaigns WHERE id=?", (campaign_id,))
        self.audit("admin", "delete_campaign", campaign_id)
        return True

    def audit_log(self, limit=100):
        with self.connection() as db:
            rows = db.execute("SELECT * FROM audit_log ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
        return [dict(row) for row in rows]

    # ---------- community seed ----------
    def _vendor_by_id(self, vendor_id):
        return next((item for item in self.catalog if item.get("id") == vendor_id), None)

    def _campus_for_vendor(self, vendor_id):
        for campus in self.campuses.values():
            ids = set(campus.get("catalogIds") or [])
            if not ids or vendor_id in ids:
                return campus.get("id")
        return next(iter(self.campuses), "")

    def _pick_vendor(self, *ids):
        for vendor_id in ids:
            vendor = self._vendor_by_id(vendor_id)
            if vendor:
                return vendor
        return self.catalog[0] if self.catalog else None

    def _ensure_seed_user(self, db, email, nickname):
        row = db.execute("SELECT * FROM users WHERE email=?", (email,)).fetchone()
        if row:
            if not row["nickname"]:
                db.execute("UPDATE users SET nickname=? WHERE id=?", (nickname, row["id"]))
            return row["id"]
        user_id = f"u_seed_{hashlib.sha256(email.encode()).hexdigest()[:10]}"
        db.execute(
            "INSERT INTO users(id,email,nickname,created_at) VALUES(?,?,?,?)",
            (user_id, email, nickname, _now()),
        )
        return user_id

    def _ensure_seed_merchant(self, db, vendor, owner_user_id, name):
        merchant_id = f"m_{re.sub(r'[^0-9A-Za-z_-]+', '_', vendor['id'])[:42]}"
        campus_id = self._campus_for_vendor(vendor["id"])
        now = _now()
        db.execute(
            "INSERT INTO merchant_accounts(id,vendor_id,campus_id,name,status,owner_user_id,created_at,verified_at) "
            "VALUES(?,?,?,?,'verified',?,?,?) ON CONFLICT(vendor_id) DO UPDATE SET "
            "name=excluded.name, campus_id=excluded.campus_id, owner_user_id=excluded.owner_user_id, "
            "status='verified', verified_at=excluded.verified_at",
            (merchant_id, vendor["id"], campus_id, name, owner_user_id, now, now),
        )
        return merchant_id

    def _insert_seed_post(self, db, **payload):
        now = payload.get("created_at") or _now()
        post_id = f"p_seed_{secrets.token_hex(6)}"
        db.execute(
            "INSERT INTO community_posts(id,author_user_id,merchant_id,campus_id,vendor_id,type,title,body,"
            "status,review_status,risk_level,risk_flags,review_note,suggestion_status,merchant_reply,merchant_reply_at,"
            "hidden_by_report,want_count,helpful_count,comment_count,report_count,created_at,updated_at,published_at,expires_at) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                post_id, payload["author_user_id"], payload.get("merchant_id"), payload["campus_id"],
                payload.get("vendor_id"), payload["type"], payload["title"], payload["body"],
                payload.get("status", "published"), payload.get("review_status", "approved"),
                payload.get("risk_level", "none"), json.dumps(payload.get("risk_flags", []), ensure_ascii=False),
                payload.get("review_note"), payload.get("suggestion_status"),
                payload.get("merchant_reply"), payload.get("merchant_reply_at"),
                0, payload.get("want_count", 0), payload.get("helpful_count", 0),
                len(payload.get("comments", [])), 0, now, now,
                payload.get("published_at", now if payload.get("status", "published") == "published" else None),
                payload.get("expires_at"),
            ),
        )
        for index, url in enumerate(payload.get("media") or []):
            db.execute(
                "INSERT INTO post_media(post_id,url,sort,photo_id) VALUES(?,?,?,NULL)",
                (post_id, url, index),
            )
        offer = payload.get("offer")
        if offer:
            db.execute(
                "INSERT INTO post_offers(post_id,deal_title,price,original_price,valid_from,valid_until,quota_per_day,usage) "
                "VALUES(?,?,?,?,?,?,?,?)",
                (
                    post_id, offer["dealTitle"], offer["price"], offer.get("originalPrice"),
                    offer["validFrom"], offer["validUntil"], offer.get("quotaPerDay"), offer["usage"],
                ),
            )
        for index, comment in enumerate(payload.get("comments") or []):
            comment_id = f"c_seed_{secrets.token_hex(6)}"
            created = now + index / 1000
            db.execute(
                "INSERT INTO comments(id,post_id,author_user_id,kind,body,status,suggestion_status,merchant_reply,"
                "merchant_reply_at,hidden_by_report,helpful_count,created_at,updated_at) "
                "VALUES(?,?,?,?,?,'published',?,?,?,0,?,?,?)",
                (
                    comment_id, post_id, comment["user_id"], comment.get("kind", "comment"),
                    comment["body"], comment.get("suggestion_status"),
                    comment.get("merchant_reply"), comment.get("merchant_reply_at"),
                    comment.get("helpful_count", 0), created, created,
                ),
            )
        return post_id

    def seed_demo_posts(self):
        if not self.catalog or not self.campuses:
            return
        with self.connection() as db:
            if db.execute("SELECT COUNT(*) FROM community_posts").fetchone()[0]:
                return
            vendor_offer = self._pick_vendor("stall-13", "demo-011")
            vendor_new = self._pick_vendor("stall-03", "demo-016", "demo-022")
            vendor_review = self._pick_vendor("stall-11", "demo-007")
            vendor_suggestion = self._pick_vendor("demo-001", "demo-013")
            if not all((vendor_offer, vendor_new, vendor_review, vendor_suggestion)):
                return
        with self.transaction() as db:
            offer_owner = self._ensure_seed_user(db, "demo-offer@demo.local", vendor_offer["name"][:18])
            new_owner = self._ensure_seed_user(db, "demo-new@demo.local", vendor_new["name"][:18])
            canteen_owner = self._ensure_seed_user(db, "demo-canteen@demo.local", vendor_suggestion["name"][:18])
            jiao = self._ensure_seed_user(db, "seed-jiao@demo.local", "饺饺者")
            ban = self._ensure_seed_user(db, "seed-ban@demo.local", "半份党")
            cheese = self._ensure_seed_user(db, "seed-cheese@demo.local", "芝士就是力量")
            lemon = self._ensure_seed_user(db, "seed-lemon@demo.local", "柠檬不酸")
            offer_merchant = self._ensure_seed_merchant(db, vendor_offer, offer_owner, vendor_offer["name"])
            new_merchant = self._ensure_seed_merchant(db, vendor_new, new_owner, vendor_new["name"])
            canteen_merchant = self._ensure_seed_merchant(db, vendor_suggestion, canteen_owner, vendor_suggestion["name"])
            now = _now()
            offer_price = int(vendor_offer.get("price") or 10)
            offer_until = now + 4 * 3600
            offer_id = self._insert_seed_post(
                db,
                author_user_id=offer_owner,
                merchant_id=offer_merchant,
                campus_id=self._campus_for_vendor(vendor_offer["id"]),
                vendor_id=vendor_offer["id"],
                type="merchant_offer",
                title="今晚 20:00 后，第二份半价",
                body="现点现炸，料给得很足。每天限量，卖完收摊，建议两个人一起趁热吃。",
                media=[vendor_offer.get("image") or "/food-fallback.svg"],
                created_at=now - 1200,
                published_at=now - 1100,
                expires_at=offer_until,
                want_count=86,
                helpful_count=0,
                offer={
                    "dealTitle": "第二份半价",
                    "price": offer_price,
                    "originalPrice": offer_price + 5,
                    "validFrom": now,
                    "validUntil": offer_until,
                    "quotaPerDay": 30,
                    "usage": "到店出示本帖；每天限 30 份；不与其他优惠同享。",
                },
                comments=[
                    {
                        "user_id": cheese,
                        "body": "刚吃完，真的会拉丝。建议让老板多炸 30 秒，外壳更脆，芝士也不会流得到处都是。",
                        "helpful_count": 18,
                        "merchant_reply": "收到，今晚就试。",
                        "merchant_reply_at": now - 600,
                    },
                    {
                        "user_id": lemon,
                        "body": "建议出一个小份，一个人吃两份有点撑。",
                        "helpful_count": 9,
                    },
                ],
            )
            self._insert_seed_post(
                db,
                author_user_id=new_owner,
                merchant_id=new_merchant,
                campus_id=self._campus_for_vendor(vendor_new["id"]),
                vendor_id=vendor_new["id"],
                type="merchant_new",
                title=f"{vendor_new['name']} 今日新品",
                body="今天新做的一批，数量不多，卖完收摊。先到先尝。",
                media=[vendor_new.get("image") or "/food-fallback.svg"],
                created_at=now - 3600,
                published_at=now - 3500,
                want_count=24,
                helpful_count=6,
            )
            review_media = [vendor_review.get("image") or "/food-fallback.svg"]
            if (Path(__file__).resolve().parent.parent / "public/images/dumplings.jpg").exists():
                review_media.append("/images/dumplings.jpg")
            self._insert_seed_post(
                db,
                author_user_id=jiao,
                merchant_id=None,
                campus_id=self._campus_for_vendor(vendor_review["id"]),
                vendor_id=vendor_review["id"],
                type="user_review",
                title="皮薄馅足，趁热吃更好",
                body="真的能吃出整只虾。建议趁热吃，凉了皮会硬；虾仁和韭菜都值得点。",
                media=review_media,
                created_at=now - 7200,
                published_at=now - 7100,
                helpful_count=42,
                want_count=0,
            )
            self._insert_seed_post(
                db,
                author_user_id=ban,
                merchant_id=None,
                campus_id=self._campus_for_vendor(vendor_suggestion["id"]),
                vendor_id=vendor_suggestion["id"],
                type="user_suggestion",
                title="能不能出半份？",
                body="面量对女生有点大，能不能出半份？一个人吃不完又不想浪费。",
                media=[],
                created_at=now - 86400,
                published_at=now - 86300,
                helpful_count=63,
                suggestion_status="adopted",
                merchant_reply="可以，半份按 70% 价格，本周三开始。",
                merchant_reply_at=now - 82000,
                comments=[
                    {
                        "user_id": lemon,
                        "kind": "comment",
                        "body": "支持，半份刚好。",
                        "helpful_count": 9,
                    }
                ],
            )
            self._insert_seed_post(
                db,
                author_user_id=new_owner,
                merchant_id=new_merchant,
                campus_id=self._campus_for_vendor(vendor_new["id"]),
                vendor_id=vendor_new["id"],
                type="merchant_offer",
                title="今晚 21:00 后，第二杯半价",
                body="热饮版新品，今晚试卖。数量不多，先到先得。",
                media=[vendor_new.get("image") or "/food-fallback.svg"],
                status="pending",
                review_status="pending",
                risk_level="medium",
                risk_flags=["new_merchant"],
                created_at=now - 180,
                published_at=None,
                expires_at=now + 5 * 3600,
                offer={
                    "dealTitle": "第二杯半价",
                    "price": int(vendor_new.get("price") or 10),
                    "originalPrice": int(vendor_new.get("price") or 10) + 5,
                    "validFrom": now,
                    "validUntil": now + 5 * 3600,
                    "quotaPerDay": 20,
                    "usage": "到店出示本帖；每天限 20 份。",
                },
            )
            self.audit("system", "seed_community", offer_id, "本地演示内容", db=db)

    # ---------- community helpers ----------
    def _user_row(self, db, user_id):
        return db.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()

    def _user_public(self, row, include_email=False):
        if not row:
            return {"id": "", "nickname": "同学"}
        data = {"id": row["id"], "nickname": row["nickname"] or default_nickname(row["email"])}
        if include_email:
            data["email"] = row["email"]
        return data

    def _assert_can_write(self, db, user):
        row = db.execute("SELECT muted_until,banned FROM users WHERE id=?", (user["id"],)).fetchone()
        if row and row["banned"]:
            raise Problem("账号已被限制发帖/评论，可联系管理员申诉", 403, "USER_BANNED")
        if row and row["muted_until"] and row["muted_until"] > _now():
            raise Problem("账号处于禁言期，暂时不能发帖/评论", 429, "USER_MUTED")

    def _merchant_by_id(self, db, merchant_id):
        if not merchant_id:
            return None
        return db.execute("SELECT * FROM merchant_accounts WHERE id=?", (merchant_id,)).fetchone()

    def _merchant_for_user(self, user_id):
        with self.connection() as db:
            row = db.execute(
                "SELECT * FROM merchant_accounts WHERE owner_user_id=? AND status='verified' "
                "ORDER BY created_at LIMIT 1",
                (user_id,),
            ).fetchone()
        return dict(row) if row else None

    def _merchant_for_vendor(self, db, vendor_id):
        if not vendor_id:
            return None
        return db.execute(
            "SELECT * FROM merchant_accounts WHERE vendor_id=? AND status='verified'",
            (vendor_id,),
        ).fetchone()

    def _vendor_lookup(self):
        vendors = {item["id"]: item for item in self.catalog if item.get("id")}
        try:
            for item in self.community_vendors():
                vendors.setdefault(item["id"], item)
        except Exception:
            pass
        return vendors

    def _vendor_public(self, vendor):
        if not vendor:
            return None
        return {
            "id": vendor.get("id"),
            "name": vendor.get("name"),
            "image": vendor.get("image") or "/food-fallback.svg",
            "kind": vendor.get("kind"),
            "category": vendor.get("category"),
            "region": vendor.get("region"),
            "price": vendor.get("price"),
            "locationLabel": vendor.get("locationLabel"),
            "locationNote": vendor.get("locationNote"),
            "locationPrecision": vendor.get("locationPrecision"),
            "hoursNote": vendor.get("hoursNote"),
            "coordinates": vendor.get("coordinates"),
        }

    def _can_manage_post(self, db, post, viewer):
        if not viewer:
            return False
        if post["merchant_id"]:
            merchant = self._merchant_by_id(db, post["merchant_id"])
        else:
            merchant = self._merchant_for_vendor(db, post["vendor_id"])
        return bool(
            merchant
            and merchant["status"] == "verified"
            and merchant["owner_user_id"] == viewer["id"]
        )

    def _can_view_post(self, post, viewer, can_manage=False):
        if post["status"] == "published" and not post["hidden_by_report"]:
            return True
        if not viewer:
            return False
        return viewer["id"] == post["author_user_id"] or can_manage

    def _parse_time(self, value, field="时间"):
        if value is None or str(value).strip() == "":
            raise Problem(f"请填写{field}")
        raw = str(value).strip().replace("Z", "+00:00")
        try:
            return datetime.fromisoformat(raw).timestamp()
        except ValueError:
            raise Problem(f"{field}格式不正确")

    def _sensitive(self, text):
        lowered = str(text or "")
        return next((term for term in SENSITIVE_TERMS if term in lowered), None)

    def _expire_posts(self):
        now = _now()
        with self.connection() as db:
            db.execute(
                "UPDATE community_posts SET status='expired', updated_at=? "
                "WHERE type='merchant_offer' AND status='published' AND expires_at IS NOT NULL AND expires_at < ?",
                (now, now),
            )

    def _media(self, db, post_id):
        return [
            {"url": row["url"]}
            for row in db.execute("SELECT * FROM post_media WHERE post_id=? ORDER BY sort, id", (post_id,))
        ]

    def _comment_media(self, db, comment_id):
        return [
            {"url": row["url"]}
            for row in db.execute(
                "SELECT * FROM comment_media WHERE comment_id=? ORDER BY sort, id",
                (comment_id,),
            )
        ]

    def _offer(self, db, post_id):
        row = db.execute("SELECT * FROM post_offers WHERE post_id=?", (post_id,)).fetchone()
        if not row:
            return None
        return {
            "dealTitle": row["deal_title"],
            "price": row["price"],
            "originalPrice": row["original_price"],
            "validFrom": row["valid_from"],
            "validUntil": row["valid_until"],
            "quotaPerDay": row["quota_per_day"],
            "usage": row["usage"],
        }

    def _comment_view(self, db, row, viewer, can_manage):
        author = self._user_row(db, row["author_user_id"])
        helpful = False
        if viewer:
            helpful = bool(db.execute(
                "SELECT 1 FROM reactions WHERE user_id=? AND target_type='comment' AND target_id=? AND kind='helpful'",
                (viewer["id"], row["id"]),
            ).fetchone())
        return {
            "id": row["id"],
            "kind": row["kind"],
            "body": row["body"],
            "status": row["status"],
            "suggestionStatus": row["suggestion_status"],
            "merchantReply": row["merchant_reply"],
            "merchantReplyAt": row["merchant_reply_at"],
            "helpfulCount": row["helpful_count"],
            "viewerHelpful": helpful,
            "media": self._comment_media(db, row["id"]),
            "createdAt": row["created_at"],
            "author": self._user_public(author),
            "isAuthor": bool(viewer and viewer["id"] == row["author_user_id"]),
            "canReply": bool(can_manage),
            "canSetSuggestion": bool(can_manage and row["kind"] == "suggestion"),
        }

    def _post_view(self, db, row, viewer, vendors, include_comments=False, include_email=False, comment_sort="latest"):
        author = self._user_row(db, row["author_user_id"])
        merchant = self._merchant_by_id(db, row["merchant_id"])
        vendor = vendors.get(row["vendor_id"])
        can_manage = self._can_manage_post(db, row, viewer)
        viewer_wanted = False
        viewer_helpful = False
        following = False
        if viewer:
            viewer_wanted = bool(db.execute(
                "SELECT 1 FROM reactions WHERE user_id=? AND target_type='post' AND target_id=? AND kind='want'",
                (viewer["id"], row["id"]),
            ).fetchone())
            viewer_helpful = bool(db.execute(
                "SELECT 1 FROM reactions WHERE user_id=? AND target_type='post' AND target_id=? AND kind='helpful'",
                (viewer["id"], row["id"]),
            ).fetchone())
            follow_type = "merchant" if row["merchant_id"] else "user"
            follow_id = row["merchant_id"] or row["author_user_id"]
            following = bool(db.execute(
                "SELECT 1 FROM community_follows WHERE user_id=? AND target_type=? AND target_id=?",
                (viewer["id"], follow_type, follow_id),
            ).fetchone())
        latest_comment = db.execute(
            "SELECT * FROM comments WHERE post_id=? AND status='published' AND hidden_by_report=0 "
            "ORDER BY created_at DESC LIMIT 1",
            (row["id"],),
        ).fetchone()
        comments = []
        if include_comments:
            comment_sort = comment_sort if comment_sort in ("latest", "helpful", "images") else "latest"
            comment_sql = "SELECT * FROM comments WHERE post_id=?"
            comment_params = [row["id"]]
            if comment_sort == "images":
                comment_sql += " AND EXISTS (SELECT 1 FROM comment_media cm WHERE cm.comment_id=comments.id)"
            if comment_sort == "helpful":
                comment_sql += " ORDER BY helpful_count DESC, created_at DESC"
            else:
                comment_sql += " ORDER BY created_at DESC"
            for comment in db.execute(comment_sql, tuple(comment_params)).fetchall():
                comment_author = self._user_row(db, comment["author_user_id"])
                if comment_author and comment_author["banned"] and not can_manage and not (viewer and viewer["id"] == comment["author_user_id"]):
                    continue
                if comment["hidden_by_report"] and not can_manage and not (viewer and viewer["id"] == comment["author_user_id"]):
                    continue
                if comment["status"] != "published" and not can_manage and not (viewer and viewer["id"] == comment["author_user_id"]):
                    continue
                comments.append(self._comment_view(db, comment, viewer, can_manage))
        data = {
            "id": row["id"],
            "type": row["type"],
            "typeLabel": COMMUNITY_TYPES.get(row["type"], row["type"]),
            "title": row["title"],
            "body": row["body"],
            "status": row["status"],
            "reviewStatus": row["review_status"],
            "riskLevel": row["risk_level"],
            "riskFlags": json.loads(row["risk_flags"] or "[]"),
            "reviewNote": row["review_note"],
            "suggestionStatus": row["suggestion_status"],
            "merchantReply": row["merchant_reply"],
            "merchantReplyAt": row["merchant_reply_at"],
            "wantCount": row["want_count"],
            "helpfulCount": row["helpful_count"],
            "commentCount": row["comment_count"],
            "reportCount": row["report_count"],
            "createdAt": row["created_at"],
            "publishedAt": row["published_at"],
            "expiresAt": row["expires_at"],
            "campusId": row["campus_id"],
            "campusName": (self.campuses.get(row["campus_id"]) or {}).get("name", row["campus_id"]),
            "author": self._user_public(author, include_email=include_email),
            "merchant": (
                {
                    "id": merchant["id"],
                    "name": merchant["name"],
                    "vendorId": merchant["vendor_id"],
                    "status": merchant["status"],
                    "ownerUserId": merchant["owner_user_id"],
                }
                if merchant else None
            ),
            "vendor": self._vendor_public(vendor),
            "media": self._media(db, row["id"]),
            "offer": self._offer(db, row["id"]),
            "latestComment": (
                {
                    "body": latest_comment["body"],
                    "author": self._user_public(self._user_row(db, latest_comment["author_user_id"])),
                }
                if latest_comment else None
            ),
            "comments": comments,
            "viewer": {
                "wanted": viewer_wanted,
                "helpful": viewer_helpful,
                "following": following,
                "isAuthor": bool(viewer and viewer["id"] == row["author_user_id"]),
                "canReply": can_manage,
                "canSetSuggestion": bool(can_manage and row["type"] == "user_suggestion"),
            },
        }
        return data

    # ---------- community feed / posts ----------
    def feed(self, viewer=None, campus_id=None, tab="recommend", post_type=None, q=None):
        self._expire_posts()
        campus_id = str(campus_id or next(iter(self.campuses), ""))
        if self.campuses and campus_id not in self.campuses:
            campus_id = next(iter(self.campuses))
        tab = tab if tab in ("recommend", "merchant", "user", "following") else "recommend"
        if post_type and post_type not in COMMUNITY_TYPES:
            raise Problem("内容类型无效")
        if tab == "following" and not viewer:
            return {"posts": [], "nextCursor": None, "serverTime": _now(), "campusId": campus_id, "tab": tab}
        now = _now()
        sql = (
            "SELECT * FROM community_posts WHERE campus_id=? AND status='published' "
            "AND hidden_by_report=0 AND (expires_at IS NULL OR expires_at > ?) "
            "AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id=community_posts.author_user_id AND u.banned=1)"
        )
        params = [campus_id, now]
        if tab == "merchant":
            sql += " AND type IN ('merchant_offer','merchant_new','merchant_story')"
        elif tab == "user":
            sql += " AND type IN ('user_review','user_ask','user_suggestion')"
        elif tab == "following":
            sql += (
                " AND (author_user_id IN (SELECT target_id FROM community_follows "
                "WHERE user_id=? AND target_type='user') OR merchant_id IN "
                "(SELECT target_id FROM community_follows WHERE user_id=? AND target_type='merchant'))"
            )
            params.extend([viewer["id"], viewer["id"]])
        if post_type:
            sql += " AND type=?"
            params.append(post_type)
        q = str(q or "").strip()
        if q:
            sql += " AND (title LIKE ? OR body LIKE ?)"
            params.extend([f"%{q}%", f"%{q}%"])
        sql += " ORDER BY COALESCE(published_at, created_at) DESC LIMIT 80"
        with self.connection() as db:
            rows = db.execute(sql, tuple(params)).fetchall()
            vendors = self._vendor_lookup()
            if tab == "recommend":
                selected = []
                merchant_count = 0
                merchant_cap = 9
                for row in rows:
                    if row["type"] in MERCHANT_TYPES:
                        if merchant_count >= merchant_cap:
                            continue
                        merchant_count += 1
                    selected.append(row)
                    if len(selected) >= 30:
                        break
                rows = selected
            else:
                rows = rows[:50]
            posts = [self._post_view(db, row, viewer, vendors) for row in rows]
            week_ago = now - 7 * 86400
            stats = {
                "suggestionsAdopted": db.execute(
                    "SELECT COUNT(*) FROM community_posts WHERE type='user_suggestion' "
                    "AND suggestion_status='adopted' AND updated_at>=?",
                    (week_ago,),
                ).fetchone()[0],
                "newVendors": db.execute(
                    "SELECT COUNT(*) FROM community_vendors WHERE active=1 AND created_at>=?",
                    (week_ago,),
                ).fetchone()[0],
            }
        return {
            "posts": posts,
            "nextCursor": None,
            "serverTime": now,
            "campusId": campus_id,
            "tab": tab,
            "stats": stats,
        }

    def post_detail(self, post_id, viewer=None, comment_sort="latest"):
        self._expire_posts()
        with self.connection() as db:
            post = db.execute("SELECT * FROM community_posts WHERE id=?", (post_id,)).fetchone()
            if not post:
                raise Problem("帖子不存在", 404, "NOT_FOUND")
            can_manage = self._can_manage_post(db, post, viewer)
            author = self._user_row(db, post["author_user_id"])
            if author and author["banned"] and not can_manage and not (viewer and viewer["id"] == author["id"]):
                raise Problem("帖子不可见", 404, "NOT_FOUND")
            if not self._can_view_post(post, viewer, can_manage):
                raise Problem("帖子不可见", 404, "NOT_FOUND")
            vendors = self._vendor_lookup()
            return {
                "post": self._post_view(
                    db, post, viewer, vendors, include_comments=True, comment_sort=comment_sort
                )
            }

    def create_post(self, user, payload):
        if not isinstance(payload, dict):
            raise Problem("请求内容不正确")
        post_type = str(payload.get("type") or "").strip()
        if post_type not in COMMUNITY_TYPES:
            raise Problem("内容类型无效")
        vendors = self._vendor_lookup()
        is_merchant_type = post_type in MERCHANT_TYPES
        merchant = None
        vendor = None
        if is_merchant_type:
            merchant = self._merchant_for_user(user["id"])
            if not merchant:
                raise Problem("需要认证商家才能发布这类内容", 403, "MERCHANT_REQUIRED")
            vendor_id = str(payload.get("vendorId") or merchant["vendor_id"]).strip()
            if vendor_id != merchant["vendor_id"]:
                raise Problem("只能关联自己的店铺", 403, "VENDOR_DENIED")
            vendor = vendors.get(vendor_id)
            if not vendor:
                raise Problem("关联店铺不存在")
            campus_id = self._campus_for_vendor(vendor_id) or merchant["campus_id"]
        else:
            campus_id = str(payload.get("campusId") or next(iter(self.campuses), ""))
            if self.campuses and campus_id not in self.campuses:
                raise Problem("请选择有效的学校")
            vendor_id = str(payload.get("vendorId") or "").strip() or None
            if vendor_id:
                vendor = vendors.get(vendor_id)
                if not vendor:
                    raise Problem("关联店铺不存在")
                vendor_campus = self._campus_for_vendor(vendor_id)
                if vendor_campus and vendor_campus != campus_id:
                    raise Problem("店铺不属于当前学校")
        body = str(payload.get("body") or "").strip()
        if not 1 <= len(body) <= 500:
            raise Problem("正文需在 1–500 字之间")
        title = str(payload.get("title") or "").strip()
        if not title:
            title = body[:24]
        if len(title) > 60:
            raise Problem("标题不能超过 60 个字")
        photo_ids = payload.get("photoIds") or []
        if not isinstance(photo_ids, list) or len(photo_ids) > 9:
            raise Problem("图片最多 9 张")
        use_vendor_image = bool(payload.get("useVendorImage")) and is_merchant_type and bool(vendor)
        offer = None
        expires_at = None
        if post_type == "merchant_offer":
            deal_title = str(payload.get("dealTitle") or "").strip()
            if not 1 <= len(deal_title) <= 20:
                raise Problem("优惠内容需在 1–20 字之间")
            price = payload.get("price")
            if not isinstance(price, int) or not 0 <= price <= 999:
                raise Problem("现价需为 0–999 的整数")
            original = payload.get("originalPrice")
            if original in (None, ""):
                original = None
            elif not isinstance(original, int) or not 0 <= original <= 999:
                raise Problem("原价需为 0–999 的整数")
            if original is not None and original <= price:
                raise Problem("原价需高于现价")
            valid_from = self._parse_time(payload.get("validFrom") or _now(), "开始时间")
            valid_until = self._parse_time(payload.get("validUntil"), "结束时间")
            if valid_until <= valid_from:
                raise Problem("结束时间必须晚于开始时间")
            if valid_until <= _now():
                raise Problem("优惠结束时间需晚于现在")
            quota = payload.get("quotaPerDay")
            if quota in (None, ""):
                quota = None
            elif not isinstance(quota, int) or not 1 <= quota <= 500:
                raise Problem("每日限量需为 1–500 的整数")
            usage = str(payload.get("usage") or "").strip()
            if not 1 <= len(usage) <= 200:
                raise Problem("使用说明需在 1–200 字之间")
            offer = {
                "dealTitle": deal_title, "price": price, "originalPrice": original,
                "validFrom": valid_from, "validUntil": valid_until,
                "quotaPerDay": quota, "usage": usage,
            }
            expires_at = valid_until
        now = _now()
        with self.transaction() as db:
            self._assert_can_write(db, user)
            urls = []
            for photo_id in photo_ids:
                photo = db.execute(
                    "SELECT * FROM photos WHERE id=? AND user_id=?",
                    (str(photo_id), user["id"]),
                ).fetchone()
                if not photo:
                    raise Problem("图片无效或不属于当前账号")
                if db.execute("SELECT 1 FROM post_media WHERE photo_id=?", (photo_id,)).fetchone():
                    raise Problem("图片已被其他帖子使用")
                urls.append(photo["path"])
            if not urls and use_vendor_image:
                urls.append(vendor.get("image") or "/food-fallback.svg")
            if post_type == "user_review" and not urls:
                raise Problem("晒图请至少上传 1 张照片")
            if post_type in ("merchant_offer", "merchant_new") and not urls:
                raise Problem("请上传 1 张封面图，或使用店铺封面")
            flags = []
            approved_count = 0
            if is_merchant_type:
                approved_count = db.execute(
                    "SELECT COUNT(*) FROM community_posts WHERE merchant_id=? AND status='published'",
                    (merchant["id"],),
                ).fetchone()[0]
                if approved_count < 3:
                    flags.append("new_merchant")
            sensitive = self._sensitive(f"{title}\n{body}")
            if sensitive:
                flags.append(f"sensitive:{sensitive}")
            if offer and vendor and vendor.get("price") and offer["price"] < vendor["price"] * 0.5:
                flags.append("price_low")
            risk_level = "high" if any(flag.startswith("sensitive") for flag in flags) else ("medium" if flags else "none")
            if post_type in USER_TYPES:
                published = not sensitive
            else:
                published = not flags
            status = "published" if published else "pending"
            post_id = f"p_{secrets.token_hex(8)}"
            db.execute(
                "INSERT INTO community_posts(id,author_user_id,merchant_id,campus_id,vendor_id,type,title,body,"
                "status,review_status,risk_level,risk_flags,review_note,suggestion_status,merchant_reply,merchant_reply_at,"
                "hidden_by_report,want_count,helpful_count,comment_count,report_count,created_at,updated_at,published_at,expires_at) "
                "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,0,0,0,?,?,?,?)",
                (
                    post_id, user["id"], merchant["id"] if merchant else None, campus_id,
                    vendor_id, post_type, title, body, status,
                    "approved" if published else "pending", risk_level,
                    json.dumps(flags, ensure_ascii=False), None, None, None, None, 0,
                    now, now, now if published else None, expires_at,
                ),
            )
            for index, url in enumerate(urls):
                db.execute(
                    "INSERT INTO post_media(post_id,url,sort,photo_id) VALUES(?,?,?,?)",
                    (post_id, url, index, photo_ids[index] if index < len(photo_ids) else None),
                )
            if offer:
                db.execute(
                    "INSERT INTO post_offers(post_id,deal_title,price,original_price,valid_from,valid_until,quota_per_day,usage) "
                    "VALUES(?,?,?,?,?,?,?,?)",
                    (post_id, offer["dealTitle"], offer["price"], offer["originalPrice"],
                     offer["validFrom"], offer["validUntil"], offer["quotaPerDay"], offer["usage"]),
                )
            self.audit(user["nickname"], "create_post", post_id, f"{post_type}:{status}", db=db)
            row = db.execute("SELECT * FROM community_posts WHERE id=?", (post_id,)).fetchone()
            return {"post": self._post_view(db, row, user, vendors)}

    def add_comment(self, user, post_id, payload):
        body = str(payload.get("body") or "").strip()
        if not 1 <= len(body) <= 300:
            raise Problem("评论需在 1–300 字之间")
        kind = str(payload.get("kind") or "comment")
        if kind not in ("comment", "suggestion"):
            raise Problem("评论类型无效")
        photo_ids = payload.get("photoIds") or []
        if not isinstance(photo_ids, list) or len(photo_ids) > 3:
            raise Problem("评论图片最多 3 张")
        now = _now()
        with self.transaction() as db:
            self._assert_can_write(db, user)
            post = db.execute("SELECT * FROM community_posts WHERE id=?", (post_id,)).fetchone()
            if not post or post["status"] != "published":
                raise Problem("帖子不可评论", 404, "NOT_FOUND")
            urls = []
            for photo_id in photo_ids:
                photo = db.execute(
                    "SELECT * FROM photos WHERE id=? AND user_id=?",
                    (str(photo_id), user["id"]),
                ).fetchone()
                if not photo:
                    raise Problem("评论图片无效或不属于当前账号")
                if db.execute("SELECT 1 FROM post_media WHERE photo_id=?", (photo_id,)).fetchone():
                    raise Problem("图片已被其他帖子使用")
                if db.execute("SELECT 1 FROM comment_media WHERE photo_id=?", (photo_id,)).fetchone():
                    raise Problem("图片已被其他评论使用")
                urls.append(photo["path"])
            comment_id = f"c_{secrets.token_hex(8)}"
            db.execute(
                "INSERT INTO comments(id,post_id,author_user_id,kind,body,status,suggestion_status,"
                "merchant_reply,merchant_reply_at,hidden_by_report,helpful_count,report_count,created_at,updated_at) "
                "VALUES(?,?,?,?,?,'published',?,NULL,NULL,0,0,0,?,?)",
                (comment_id, post_id, user["id"], kind, body, "open" if kind == "suggestion" else None, now, now),
            )
            for index, url in enumerate(urls):
                db.execute(
                    "INSERT INTO comment_media(comment_id,url,sort,photo_id) VALUES(?,?,?,?)",
                    (comment_id, url, index, photo_ids[index] if index < len(photo_ids) else None),
                )
            db.execute("UPDATE community_posts SET comment_count=comment_count+1, updated_at=? WHERE id=?", (now, post_id))
            self.audit(user["nickname"], "create_comment", comment_id, f"{post_id}:{kind}", db=db)
            row = db.execute("SELECT * FROM comments WHERE id=?", (comment_id,)).fetchone()
            return {"comment": self._comment_view(db, row, user, self._can_manage_post(db, post, user))}

    def reply_comment(self, user, comment_id, body):
        body = str(body or "").strip()
        if not 1 <= len(body) <= 300:
            raise Problem("回复需在 1–300 字之间")
        now = _now()
        with self.transaction() as db:
            self._assert_can_write(db, user)
            comment = db.execute("SELECT * FROM comments WHERE id=?", (comment_id,)).fetchone()
            if not comment:
                raise Problem("评论不存在", 404, "NOT_FOUND")
            post = db.execute("SELECT * FROM community_posts WHERE id=?", (comment["post_id"],)).fetchone()
            if not post or not self._can_manage_post(db, post, user):
                raise Problem("只有关联商家可以回复", 403, "MERCHANT_REQUIRED")
            suggestion_status = comment["suggestion_status"]
            if comment["kind"] == "suggestion" and suggestion_status == "open":
                suggestion_status = "responded"
            db.execute(
                "UPDATE comments SET merchant_reply=?, merchant_reply_at=?, suggestion_status=?, updated_at=? WHERE id=?",
                (body, now, suggestion_status, now, comment_id),
            )
            self.audit(user["nickname"], "reply_comment", comment_id, None, db=db)
            row = db.execute("SELECT * FROM comments WHERE id=?", (comment_id,)).fetchone()
            return {"comment": self._comment_view(db, row, user, True)}

    def set_comment_suggestion(self, user, comment_id, status):
        if status not in ("responded", "adopted", "declined"):
            raise Problem("建议状态无效")
        with self.transaction() as db:
            self._assert_can_write(db, user)
            comment = db.execute("SELECT * FROM comments WHERE id=?", (comment_id,)).fetchone()
            if not comment or comment["kind"] != "suggestion":
                raise Problem("建议不存在", 404, "NOT_FOUND")
            post = db.execute("SELECT * FROM community_posts WHERE id=?", (comment["post_id"],)).fetchone()
            if not post or not self._can_manage_post(db, post, user):
                raise Problem("只有关联商家可以更新建议状态", 403, "MERCHANT_REQUIRED")
            db.execute("UPDATE comments SET suggestion_status=?, updated_at=? WHERE id=?", (status, _now(), comment_id))
            self.audit(user["nickname"], "suggestion_status", comment_id, status, db=db)
            row = db.execute("SELECT * FROM comments WHERE id=?", (comment_id,)).fetchone()
            return {"comment": self._comment_view(db, row, user, True)}

    def reply_post_suggestion(self, user, post_id, body):
        body = str(body or "").strip()
        if not 1 <= len(body) <= 300:
            raise Problem("回复需在 1–300 字之间")
        now = _now()
        with self.transaction() as db:
            self._assert_can_write(db, user)
            post = db.execute("SELECT * FROM community_posts WHERE id=?", (post_id,)).fetchone()
            if not post or post["type"] != "user_suggestion":
                raise Problem("建议不存在", 404, "NOT_FOUND")
            if not self._can_manage_post(db, post, user):
                raise Problem("只有关联商家可以回复", 403, "MERCHANT_REQUIRED")
            status = post["suggestion_status"]
            if status in (None, "", "open"):
                status = "responded"
            db.execute(
                "UPDATE community_posts SET merchant_reply=?, merchant_reply_at=?, suggestion_status=?, updated_at=? WHERE id=?",
                (body, now, status, now, post_id),
            )
            self.audit(user["nickname"], "reply_suggestion_post", post_id, None, db=db)
            row = db.execute("SELECT * FROM community_posts WHERE id=?", (post_id,)).fetchone()
            return {"post": self._post_view(db, row, user, self._vendor_lookup())}

    def set_post_suggestion(self, user, post_id, status):
        if status not in ("responded", "adopted", "declined"):
            raise Problem("建议状态无效")
        with self.transaction() as db:
            self._assert_can_write(db, user)
            post = db.execute("SELECT * FROM community_posts WHERE id=?", (post_id,)).fetchone()
            if not post or post["type"] != "user_suggestion":
                raise Problem("建议不存在", 404, "NOT_FOUND")
            if not self._can_manage_post(db, post, user):
                raise Problem("只有关联商家可以更新建议状态", 403, "MERCHANT_REQUIRED")
            db.execute("UPDATE community_posts SET suggestion_status=?, updated_at=? WHERE id=?", (status, _now(), post_id))
            self.audit(user["nickname"], "suggestion_post_status", post_id, status, db=db)
            row = db.execute("SELECT * FROM community_posts WHERE id=?", (post_id,)).fetchone()
            return {"post": self._post_view(db, row, user, self._vendor_lookup())}

    def react(self, user, target_type, target_id, kind):
        if target_type not in ("post", "comment"):
            raise Problem("互动对象无效")
        if kind not in ("want", "helpful"):
            raise Problem("互动类型无效")
        if target_type == "comment" and kind != "helpful":
            raise Problem("评论只支持有用")
        with self.transaction() as db:
            self._assert_can_write(db, user)
            if target_type == "post":
                target = db.execute("SELECT * FROM community_posts WHERE id=?", (target_id,)).fetchone()
                if not target or target["status"] != "published":
                    raise Problem("内容不存在", 404, "NOT_FOUND")
                if self._can_manage_post(db, target, user):
                    raise Problem("不能给自己的商家内容投票", 403, "SELF_REACTION")
                count_column = "want_count" if kind == "want" else "helpful_count"
            else:
                target = db.execute("SELECT * FROM comments WHERE id=?", (target_id,)).fetchone()
                if not target or target["status"] != "published":
                    raise Problem("评论不存在", 404, "NOT_FOUND")
                post = db.execute("SELECT * FROM community_posts WHERE id=?", (target["post_id"],)).fetchone()
                if post and post["author_user_id"] == user["id"] and kind == "helpful":
                    raise Problem("不能给自己的评论点有用", 403, "SELF_REACTION")
                count_column = "helpful_count"
            existing = db.execute(
                "SELECT 1 FROM reactions WHERE user_id=? AND target_type=? AND target_id=? AND kind=?",
                (user["id"], target_type, target_id, kind),
            ).fetchone()
            if existing:
                db.execute(
                    "DELETE FROM reactions WHERE user_id=? AND target_type=? AND target_id=? AND kind=?",
                    (user["id"], target_type, target_id, kind),
                )
                active = False
            else:
                db.execute(
                    "INSERT INTO reactions(user_id,target_type,target_id,kind,created_at) VALUES(?,?,?,?,?)",
                    (user["id"], target_type, target_id, kind, _now()),
                )
                active = True
            table = "community_posts" if target_type == "post" else "comments"
            current = int(target[count_column] or 0)
            count = max(0, current + (1 if active else -1))
            db.execute(f"UPDATE {table} SET {count_column}=? WHERE id=?", (count, target_id))
            return {"active": active, "count": count}

    def report_content(self, user, payload):
        target_type = str(payload.get("targetType") or "")
        target_id = str(payload.get("targetId") or "")
        reason = str(payload.get("reason") or "")
        if target_type not in ("post", "comment"):
            raise Problem("举报对象无效")
        if reason not in REPORT_REASONS:
            raise Problem("举报原因无效")
        priority = REPORT_PRIORITIES[reason]
        detail = str(payload.get("detail") or "").strip()[:300] or None
        now = _now()
        with self.transaction() as db:
            if target_type == "post":
                target = db.execute("SELECT * FROM community_posts WHERE id=?", (target_id,)).fetchone()
            else:
                target = db.execute("SELECT * FROM comments WHERE id=?", (target_id,)).fetchone()
            if not target or target["status"] != "published":
                raise Problem("举报对象不存在", 404, "NOT_FOUND")
            if target["author_user_id"] == user["id"]:
                raise Problem("不能举报自己的内容", 400, "SELF_REPORT")
            report_id = f"r_{secrets.token_hex(8)}"
            db.execute(
                "INSERT INTO reports(id,reporter_user_id,target_type,target_id,reason,detail,priority,status,created_at) "
                "VALUES(?,?,?,?,?,?,?,'open',?)",
                (report_id, user["id"], target_type, target_id, reason, detail, priority, now),
            )
            if target_type == "post":
                db.execute(
                    "UPDATE community_posts SET report_count=report_count+1, hidden_by_report=? WHERE id=?",
                    (1 if priority in ("P0", "P1") else target["hidden_by_report"], target_id),
                )
            else:
                db.execute(
                    "UPDATE comments SET report_count=report_count+1, hidden_by_report=? WHERE id=?",
                    (1 if priority in ("P0", "P1") else target["hidden_by_report"], target_id),
                )
                db.execute(
                    "UPDATE community_posts SET report_count=report_count+1 WHERE id=?",
                    (target["post_id"],),
                )
            self.audit(user["nickname"], "report", report_id, f"{target_type}:{reason}:{priority}", db=db)
            return {"report": {"id": report_id, "priority": priority, "reason": reason}, "hidden": priority in ("P0", "P1")}

    def toggle_follow(self, user, target_type, target_id):
        if target_type not in ("merchant", "user"):
            raise Problem("关注对象无效")
        with self.transaction() as db:
            self._assert_can_write(db, user)
            if target_type == "merchant":
                target = db.execute("SELECT * FROM merchant_accounts WHERE id=?", (target_id,)).fetchone()
            else:
                target = self._user_row(db, target_id)
            if not target:
                raise Problem("关注对象不存在", 404, "NOT_FOUND")
            if target_type == "user" and target_id == user["id"]:
                raise Problem("不能关注自己", 400, "SELF_FOLLOW")
            existing = db.execute(
                "SELECT 1 FROM community_follows WHERE user_id=? AND target_type=? AND target_id=?",
                (user["id"], target_type, target_id),
            ).fetchone()
            if existing:
                db.execute(
                    "DELETE FROM community_follows WHERE user_id=? AND target_type=? AND target_id=?",
                    (user["id"], target_type, target_id),
                )
                return {"following": False}
            db.execute(
                "INSERT INTO community_follows(user_id,target_type,target_id,created_at) VALUES(?,?,?,?)",
                (user["id"], target_type, target_id, _now()),
            )
            return {"following": True}

    def my_community(self, user):
        with self.connection() as db:
            vendors = self._vendor_lookup()
            posts = []
            for row in db.execute(
                "SELECT * FROM community_posts WHERE author_user_id=? ORDER BY created_at DESC",
                (user["id"],),
            ).fetchall():
                view = self._post_view(db, row, user, vendors)
                action = db.execute(
                    "SELECT * FROM moderation_actions WHERE target_type='post' AND target_id=? AND appealable=1 "
                    "ORDER BY id DESC LIMIT 1",
                    (row["id"],),
                ).fetchone()
                appeal = None
                if action:
                    appeal = db.execute(
                        "SELECT * FROM appeals WHERE action_id=? AND user_id=?",
                        (action["id"], user["id"]),
                    ).fetchone()
                view["appealableActionId"] = action["id"] if action and not appeal else None
                view["appealStatus"] = appeal["status"] if appeal else None
                posts.append(view)
            favorites = []
            for row in db.execute(
                "SELECT p.* FROM reactions r JOIN community_posts p ON p.id=r.target_id "
                "WHERE r.user_id=? AND r.target_type='post' AND r.kind='want' "
                "AND p.status='published' AND p.hidden_by_report=0 ORDER BY r.created_at DESC",
                (user["id"],),
            ).fetchall():
                favorites.append(self._post_view(db, row, user, vendors))
            appeals = []
            for row in db.execute(
                "SELECT a.*, m.target_type, m.target_id, m.action, m.note FROM appeals a "
                "JOIN moderation_actions m ON m.id=a.action_id WHERE a.user_id=? ORDER BY a.created_at DESC",
                (user["id"],),
            ).fetchall():
                appeals.append(dict(row))
            merchant = self._merchant_for_user(user["id"])
        return {"posts": posts, "favorites": favorites, "appeals": appeals, "merchant": merchant}

    def create_appeal(self, user, action_id, reason):
        reason = str(reason or "").strip()
        if not 1 <= len(reason) <= 300:
            raise Problem("申诉说明需在 1–300 字之间")
        try:
            action_id = int(action_id)
        except (TypeError, ValueError):
            raise Problem("申诉对象无效")
        with self.transaction() as db:
            action = db.execute("SELECT * FROM moderation_actions WHERE id=?", (action_id,)).fetchone()
            if not action or not action["appealable"]:
                raise Problem("这条处理不可申诉", 404, "NOT_FOUND")
            if _now() - action["created_at"] > 48 * 3600:
                raise Problem("申诉时间已过（48 小时内可申诉）", 409, "APPEAL_WINDOW_CLOSED")
            if action["target_type"] == "post":
                target = db.execute("SELECT * FROM community_posts WHERE id=?", (action["target_id"],)).fetchone()
            else:
                target = db.execute("SELECT * FROM comments WHERE id=?", (action["target_id"],)).fetchone()
            if not target or target["author_user_id"] != user["id"]:
                raise Problem("只能申诉自己的内容", 403, "FORBIDDEN")
            existing = db.execute(
                "SELECT 1 FROM appeals WHERE action_id=? AND user_id=?",
                (action_id, user["id"]),
            ).fetchone()
            if existing:
                raise Problem("已经提交过申诉", 409, "APPEAL_EXISTS")
            appeal_id = f"a_{secrets.token_hex(8)}"
            db.execute(
                "INSERT INTO appeals(id,action_id,user_id,reason,status,created_at) VALUES(?,?,?,?,'open',?)",
                (appeal_id, action_id, user["id"], reason, _now()),
            )
            self.audit(user["nickname"], "appeal", appeal_id, str(action_id), db=db)
            return {"appeal": {"id": appeal_id, "actionId": action_id, "status": "open"}}

    # ---------- community admin ----------
    def admin_overview(self):
        with self.connection() as db:
            now = _now()
            day_start = datetime.now().replace(hour=0, minute=0, second=0, microsecond=0).timestamp()
            weekly = []
            for offset in range(6, -1, -1):
                start = day_start - offset * 86400
                end = start + 86400
                weekly.append({
                    "label": datetime.fromtimestamp(start).strftime("%m-%d"),
                    "posts": db.execute(
                        "SELECT COUNT(*) FROM community_posts WHERE status='published' "
                        "AND published_at>=? AND published_at<?",
                        (start, end),
                    ).fetchone()[0],
                    "actions": db.execute(
                        "SELECT COUNT(*) FROM moderation_actions WHERE created_at>=? AND created_at<?",
                        (start, end),
                    ).fetchone()[0],
                })
            return {
                "pending": db.execute("SELECT COUNT(*) FROM community_posts WHERE status='pending'").fetchone()[0],
                "openReports": db.execute("SELECT COUNT(*) FROM reports WHERE status='open'").fetchone()[0],
                "merchants": db.execute("SELECT COUNT(*) FROM merchant_accounts WHERE status='verified'").fetchone()[0],
                "todayActions": db.execute("SELECT COUNT(*) FROM moderation_actions WHERE created_at>=?", (day_start,)).fetchone()[0],
                "posts": db.execute("SELECT COUNT(*) FROM community_posts WHERE status='published'").fetchone()[0],
                "suggestionsAdopted": db.execute(
                    "SELECT COUNT(*) FROM community_posts WHERE type='user_suggestion' AND suggestion_status='adopted'"
                ).fetchone()[0],
                "weekly": weekly,
                "serverTime": now,
            }

    def _admin_post_context(self, db, row, vendors):
        author = self._user_row(db, row["author_user_id"])
        penalty = db.execute(
            "SELECT * FROM user_penalties WHERE user_id=? ORDER BY created_at DESC LIMIT 1",
            (row["author_user_id"],),
        ).fetchone()
        merchant = self._merchant_by_id(db, row["merchant_id"]) if row["merchant_id"] else None
        merchant_posts = []
        if merchant:
            merchant_posts = [
                dict(item) for item in db.execute(
                    "SELECT id,title,type,status,created_at FROM community_posts "
                    "WHERE merchant_id=? ORDER BY created_at DESC LIMIT 4",
                    (merchant["id"],),
                ).fetchall()
            ]
            recent_actions = [
                dict(item) for item in db.execute(
                    "SELECT * FROM moderation_actions WHERE target_type='post' AND target_id IN "
                    "(SELECT id FROM community_posts WHERE merchant_id=?) "
                    "ORDER BY created_at DESC LIMIT 5",
                    (merchant["id"],),
                ).fetchall()
            ]
        else:
            recent_actions = [
                dict(item) for item in db.execute(
                    "SELECT * FROM moderation_actions WHERE target_type='post' AND target_id=? "
                    "ORDER BY created_at DESC LIMIT 5",
                    (row["id"],),
                ).fetchall()
            ]
        price_benchmark = []
        if row["type"] == "merchant_offer" and row["vendor_id"]:
            vendor = vendors.get(row["vendor_id"]) or {}
            for item in self.catalog:
                if item.get("id") == row["vendor_id"]:
                    continue
                if item.get("category") != vendor.get("category"):
                    continue
                if not item.get("price"):
                    continue
                price_benchmark.append({
                    "name": item.get("name"),
                    "price": item.get("price"),
                    "priceMax": item.get("priceMax"),
                    "region": item.get("region"),
                })
                if len(price_benchmark) >= 4:
                    break
        return {
            "authorHistory": {
                "nickname": author["nickname"] if author else "",
                "email": author["email"] if author else "",
                "createdAt": author["created_at"] if author else None,
                "postCount": db.execute(
                    "SELECT COUNT(*) FROM community_posts WHERE author_user_id=?",
                    (row["author_user_id"],),
                ).fetchone()[0],
                "commentCount": db.execute(
                    "SELECT COUNT(*) FROM comments WHERE author_user_id=?",
                    (row["author_user_id"],),
                ).fetchone()[0],
                "lastPenalty": dict(penalty) if penalty else None,
            },
            "merchantHistory": (
                {
                    "name": merchant["name"],
                    "status": merchant["status"],
                    "verifiedAt": merchant["verified_at"],
                    "recentPosts": merchant_posts,
                }
                if merchant else None
            ),
            "recentActions": recent_actions,
            "priceBenchmark": price_benchmark,
        }

    def admin_queue(self, status="pending", post_type=None, risk=None, q=None):
        status = status if status in ("pending", "needs_changes", "author_only", "published", "removed") else "pending"
        post_type = str(post_type or "").strip() or None
        if post_type and post_type not in COMMUNITY_TYPES:
            raise Problem("内容类型无效")
        risk = str(risk or "").strip().lower() or None
        if risk and risk not in ("high", "medium", "none", "risky"):
            raise Problem("风险筛选无效")
        with self.connection() as db:
            vendors = self._vendor_lookup()
            sql = "SELECT * FROM community_posts WHERE status=?"
            params = [status]
            if post_type:
                sql += " AND type=?"
                params.append(post_type)
            if risk == "risky":
                sql += " AND risk_level != 'none'"
            elif risk:
                sql += " AND risk_level=?"
                params.append(risk)
            q = str(q or "").strip()
            if q:
                sql += (" AND (title LIKE ? OR body LIKE ? OR author_user_id IN "
                        "(SELECT id FROM users WHERE email LIKE ? OR nickname LIKE ?))")
                like = f"%{q}%"
                params.extend([like, like, like, like])
            sql += " ORDER BY created_at ASC"
            rows = db.execute(sql, tuple(params)).fetchall()
            posts = []
            for row in rows:
                view = self._post_view(db, row, None, vendors, include_email=True)
                view["adminContext"] = self._admin_post_context(db, row, vendors)
                posts.append(view)
            return {"posts": posts}

    def admin_review_post(self, post_id, action, reason, note=None):
        if action not in ("approve", "changes", "author_only", "remove"):
            raise Problem("审核动作无效")
        now = _now()
        with self.transaction() as db:
            post = db.execute("SELECT * FROM community_posts WHERE id=?", (post_id,)).fetchone()
            if not post:
                raise Problem("帖子不存在", 404, "NOT_FOUND")
            if action == "approve":
                db.execute(
                    "UPDATE community_posts SET status='published', review_status='approved', review_note=?, "
                    "published_at=COALESCE(published_at,?), updated_at=?, hidden_by_report=0 WHERE id=?",
                    (note, now, now, post_id),
                )
                status = "published"
            elif action == "changes":
                db.execute(
                    "UPDATE community_posts SET status='needs_changes', review_status='rejected', review_note=?, updated_at=? WHERE id=?",
                    (note, now, post_id),
                )
                status = "needs_changes"
            elif action == "author_only":
                db.execute(
                    "UPDATE community_posts SET status='author_only', review_status='rejected', review_note=?, updated_at=? WHERE id=?",
                    (note, now, post_id),
                )
                status = "author_only"
            else:
                db.execute(
                    "UPDATE community_posts SET status='removed', review_status='rejected', review_note=?, updated_at=? WHERE id=?",
                    (note, now, post_id),
                )
                status = "removed"
            db.execute(
                "INSERT INTO moderation_actions(target_type,target_id,action,reason_code,note,actor,appealable,created_at) "
                "VALUES('post',?,?,?,?,'admin',?,?)",
                (post_id, action, reason or action, note, 1 if action in ("changes", "author_only", "remove") else 0, now),
            )
            self.audit("admin", f"community_{action}", post_id, note, db=db)
            row = db.execute("SELECT * FROM community_posts WHERE id=?", (post_id,)).fetchone()
            return {"post": self._post_view(db, row, None, self._vendor_lookup(), include_email=True), "status": status}

    def admin_reports(self, status="open"):
        status = status if status in ("open", "resolved", "dismissed") else "open"
        with self.connection() as db:
            rows = db.execute(
                "SELECT r.*, u.email AS reporter_email, u.nickname AS reporter_nickname "
                "FROM reports r JOIN users u ON u.id=r.reporter_user_id "
                "WHERE r.status=? ORDER BY CASE r.priority WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 "
                "WHEN 'P2' THEN 2 ELSE 3 END, r.created_at",
                (status,),
            ).fetchall()
            reports = []
            for row in rows:
                target = None
                if row["target_type"] == "post":
                    post = db.execute("SELECT * FROM community_posts WHERE id=?", (row["target_id"],)).fetchone()
                    if post:
                        target = {"type": "post", "id": post["id"], "title": post["title"], "status": post["status"]}
                else:
                    comment = db.execute("SELECT * FROM comments WHERE id=?", (row["target_id"],)).fetchone()
                    if comment:
                        post = db.execute("SELECT * FROM community_posts WHERE id=?", (comment["post_id"],)).fetchone()
                        target = {
                            "type": "comment", "id": comment["id"], "title": comment["body"][:80],
                            "status": comment["status"], "postId": comment["post_id"],
                            "postTitle": post["title"] if post else "",
                        }
                reports.append({
                    "id": row["id"], "targetType": row["target_type"], "targetId": row["target_id"],
                    "reason": row["reason"], "reasonLabel": REPORT_REASONS.get(row["reason"], row["reason"]),
                    "detail": row["detail"], "priority": row["priority"], "status": row["status"],
                    "createdAt": row["created_at"], "target": target,
                    "reporter": {"nickname": row["reporter_nickname"], "email": row["reporter_email"]},
                })
            return {"reports": reports}

    def admin_resolve_report(self, report_id, action, note=None):
        if action not in ("dismiss", "remove"):
            raise Problem("举报处置动作无效")
        now = _now()
        with self.transaction() as db:
            report = db.execute("SELECT * FROM reports WHERE id=?", (report_id,)).fetchone()
            if not report or report["status"] != "open":
                raise Problem("举报不存在或已处理", 404, "NOT_FOUND")
            if action == "remove":
                if report["target_type"] == "post":
                    db.execute("UPDATE community_posts SET status='removed', hidden_by_report=0, updated_at=? WHERE id=?", (now, report["target_id"]))
                else:
                    db.execute("UPDATE comments SET status='removed', hidden_by_report=0, updated_at=? WHERE id=?", (now, report["target_id"]))
                db.execute(
                    "INSERT INTO moderation_actions(target_type,target_id,action,reason_code,note,actor,appealable,created_at) "
                    "VALUES(?,?, 'report_remove', ?, ?, 'admin', 1, ?)",
                    (report["target_type"], report["target_id"], report["reason"], note, now),
                )
                status = "resolved"
            else:
                if report["target_type"] == "post":
                    other = db.execute(
                        "SELECT COUNT(*) FROM reports WHERE target_type='post' AND target_id=? AND status='open' "
                        "AND priority IN ('P0','P1') AND id<>?",
                        (report["target_id"], report_id),
                    ).fetchone()[0]
                    if not other:
                        db.execute("UPDATE community_posts SET hidden_by_report=0, updated_at=? WHERE id=?", (now, report["target_id"]))
                else:
                    other = db.execute(
                        "SELECT COUNT(*) FROM reports WHERE target_type='comment' AND target_id=? AND status='open' "
                        "AND priority IN ('P0','P1') AND id<>?",
                        (report["target_id"], report_id),
                    ).fetchone()[0]
                    if not other:
                        db.execute("UPDATE comments SET hidden_by_report=0, updated_at=? WHERE id=?", (now, report["target_id"]))
                status = "dismissed"
            db.execute(
                "UPDATE reports SET status=?, resolution_note=?, resolved_at=? WHERE id=?",
                (status, note, now, report_id),
            )
            self.audit("admin", f"report_{action}", report_id, note, db=db)
            return {"status": status}

    def admin_merchants(self):
        with self.connection() as db:
            rows = db.execute(
                "SELECT m.*, u.email AS owner_email, u.nickname AS owner_nickname "
                "FROM merchant_accounts m JOIN users u ON u.id=m.owner_user_id "
                "ORDER BY m.created_at DESC"
            ).fetchall()
            return {"merchants": [dict(row) for row in rows]}

    def admin_save_merchant(self, email_value, vendor_id, name=None):
        email = self._email(email_value)
        vendor = self._vendor_by_id(str(vendor_id or ""))
        if not vendor:
            raise Problem("店铺不存在")
        now = _now()
        with self.transaction() as db:
            user = db.execute("SELECT * FROM users WHERE email=?", (email,)).fetchone()
            if not user:
                user_id = f"u_{secrets.token_hex(8)}"
                db.execute(
                    "INSERT INTO users(id,email,nickname,created_at) VALUES(?,?,?,?)",
                    (user_id, email, default_nickname(email), now),
                )
                user = db.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
            merchant_id = f"m_{re.sub(r'[^0-9A-Za-z_-]+', '_', vendor['id'])[:42]}"
            db.execute(
                "INSERT INTO merchant_accounts(id,vendor_id,campus_id,name,status,owner_user_id,created_at,verified_at) "
                "VALUES(?,?,?,?,'verified',?,?,?) ON CONFLICT(vendor_id) DO UPDATE SET "
                "name=excluded.name, owner_user_id=excluded.owner_user_id, status='verified', verified_at=excluded.verified_at",
                (
                    merchant_id, vendor["id"], self._campus_for_vendor(vendor["id"]),
                    str(name or vendor.get("name") or "商家")[:40], user["id"], now, now,
                ),
            )
            self.audit("admin", "verify_merchant", merchant_id, email, db=db)
            row = db.execute("SELECT * FROM merchant_accounts WHERE id=?", (merchant_id,)).fetchone()
            return {"merchant": dict(row)}

    def admin_set_merchant_status(self, merchant_id, status):
        if status not in ("verified", "suspended", "revoked"):
            raise Problem("商家状态无效")
        with self.transaction() as db:
            row = db.execute("SELECT * FROM merchant_accounts WHERE id=?", (merchant_id,)).fetchone()
            if not row:
                raise Problem("商家不存在", 404, "NOT_FOUND")
            db.execute("UPDATE merchant_accounts SET status=?, verified_at=? WHERE id=?", (status, _now() if status == "verified" else row["verified_at"], merchant_id))
            self.audit("admin", f"merchant_{status}", merchant_id, None, db=db)
            return {"merchant": dict(db.execute("SELECT * FROM merchant_accounts WHERE id=?", (merchant_id,)).fetchone())}

    def admin_appeals(self, status="open"):
        status = status if status in ("open", "upheld", "overturned") else "open"
        with self.connection() as db:
            rows = db.execute(
                "SELECT a.*, u.email AS user_email, u.nickname AS user_nickname, "
                "m.target_type, m.target_id, m.action, m.note AS action_note, m.reason_code "
                "FROM appeals a JOIN users u ON u.id=a.user_id "
                "JOIN moderation_actions m ON m.id=a.action_id WHERE a.status=? ORDER BY a.created_at",
                (status,),
            ).fetchall()
            return {"appeals": [dict(row) for row in rows]}

    def admin_resolve_appeal(self, appeal_id, outcome, note=None):
        if outcome not in ("uphold", "overturn"):
            raise Problem("申诉结果无效")
        now = _now()
        with self.transaction() as db:
            appeal = db.execute("SELECT * FROM appeals WHERE id=?", (appeal_id,)).fetchone()
            if not appeal or appeal["status"] != "open":
                raise Problem("申诉不存在或已处理", 404, "NOT_FOUND")
            action = db.execute("SELECT * FROM moderation_actions WHERE id=?", (appeal["action_id"],)).fetchone()
            if not action:
                raise Problem("处理记录不存在", 404, "NOT_FOUND")
            if outcome == "overturn":
                if action["target_type"] == "post":
                    post = db.execute("SELECT * FROM community_posts WHERE id=?", (action["target_id"],)).fetchone()
                    restore = "published"
                    if post and post["expires_at"] and post["expires_at"] < now:
                        restore = "expired"
                    if post:
                        db.execute(
                            "UPDATE community_posts SET status=?, review_status='approved', hidden_by_report=0, updated_at=? WHERE id=?",
                            (restore, now, post["id"]),
                        )
                else:
                    db.execute(
                        "UPDATE comments SET status='published', hidden_by_report=0, updated_at=? WHERE id=?",
                        (now, action["target_id"]),
                    )
            db.execute(
                "UPDATE appeals SET status=?, outcome_note=?, resolved_at=? WHERE id=?",
                ("overturned" if outcome == "overturn" else "upheld", note, now, appeal_id),
            )
            self.audit("admin", f"appeal_{outcome}", appeal_id, note, db=db)
            return {"status": "overturned" if outcome == "overturn" else "upheld"}

    def admin_users(self, q=None):
        q = str(q or "").strip()
        with self.connection() as db:
            sql = (
                "SELECT u.*, "
                "(SELECT COUNT(*) FROM community_posts p WHERE p.author_user_id=u.id) AS post_count, "
                "(SELECT COUNT(*) FROM comments c WHERE c.author_user_id=u.id) AS comment_count, "
                "(SELECT MAX(created_at) FROM user_penalties x WHERE x.user_id=u.id) AS last_penalty "
                "FROM users u"
            )
            params = ()
            if q:
                sql += " WHERE u.email LIKE ? OR u.nickname LIKE ?"
                params = (f"%{q}%", f"%{q}%")
            sql += " ORDER BY post_count DESC, u.created_at DESC LIMIT 100"
            rows = db.execute(sql, params).fetchall()
            return {
                "users": [
                    {
                        "id": row["id"], "email": row["email"],
                        "nickname": row["nickname"] or default_nickname(row["email"]),
                        "banned": bool(row["banned"]), "mutedUntil": row["muted_until"] or 0,
                        "postCount": row["post_count"], "commentCount": row["comment_count"],
                        "lastPenalty": row["last_penalty"],
                    }
                    for row in rows
                ]
            }

    def admin_user_penalty(self, user_id, action, days=None, reason=None):
        if action not in ("warn", "mute", "ban", "unban"):
            raise Problem("处罚动作无效")
        try:
            days = int(days) if days not in (None, "") else 7
        except (TypeError, ValueError):
            raise Problem("禁言天数无效")
        days = min(30, max(1, days))
        now = _now()
        with self.transaction() as db:
            user = db.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
            if not user:
                raise Problem("用户不存在", 404, "NOT_FOUND")
            until = 0
            if action == "mute":
                until = now + days * 86400
                db.execute("UPDATE users SET muted_until=? WHERE id=?", (until, user_id))
            elif action == "ban":
                db.execute("UPDATE users SET banned=1, muted_until=0 WHERE id=?", (user_id,))
            elif action == "unban":
                db.execute("UPDATE users SET banned=0, muted_until=0 WHERE id=?", (user_id,))
            db.execute(
                "INSERT INTO user_penalties(user_id,action,until,reason,actor,created_at) VALUES(?,?,?,?, 'admin',?)",
                (user_id, action, until, reason, now),
            )
            self.audit("admin", f"user_{action}", user_id, reason, db=db)
            row = db.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
            return {
                "user": {
                    "id": row["id"], "email": row["email"],
                    "nickname": row["nickname"] or default_nickname(row["email"]),
                    "banned": bool(row["banned"]), "mutedUntil": row["muted_until"] or 0,
                }
            }

    def admin_audit(self, limit=120):
        return self.audit_log(limit)
