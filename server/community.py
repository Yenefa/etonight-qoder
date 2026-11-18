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
                    id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, created_at REAL NOT NULL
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
                """
            )
            columns = {row[1] for row in db.execute("PRAGMA table_info(community_vendors)")}
            if "campus_id" not in columns:
                db.execute("ALTER TABLE community_vendors ADD COLUMN campus_id TEXT NOT NULL DEFAULT ''")
            count = db.execute("SELECT COUNT(*) FROM campaigns").fetchone()[0]
            if count == 0:
                for item in campaigns_seed or []:
                    self._save_campaign_row(db, item, commit=False)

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
                db.execute("INSERT INTO users(id,email,created_at) VALUES(?,?,?)", (user_id, email, now))
                user = db.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
            token = _token()
            db.execute(
                "INSERT INTO user_sessions(token_hash,user_id,expires) VALUES(?,?,?)",
                (_hash(token), user["id"], now + 30 * 86400),
            )
        return {"token": token, "user": {"id": user["id"], "email": user["email"]}, "points": self.points(user["id"])}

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
        return {"id": row["id"], "email": row["email"]}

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
