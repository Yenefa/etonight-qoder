"""Authoritative two-person matching, using only the Python standard library."""
from __future__ import annotations

import hashlib
import json
import re
import secrets
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path


class Problem(Exception):
    def __init__(self, message: str, status: int = 400, code: str = "INVALID_REQUEST"):
        super().__init__(message)
        self.status, self.code = status, code


class RoomService:
    def __init__(self, database: str | Path, catalog: list[dict],
                 campuses: list[dict] | None = None, ttl: int = 86400):
        self.database = str(database)
        self.catalog = catalog
        self.by_id = {item["id"]: item for item in catalog}
        self.campuses = {c["id"]: c for c in (campuses or [])
                         if isinstance(c, dict) and c.get("id")}
        self.ttl = ttl
        Path(self.database).parent.mkdir(parents=True, exist_ok=True)
        with self.connection() as db:
            db.executescript("""
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS rooms (
                    code TEXT PRIMARY KEY, phase TEXT NOT NULL DEFAULT 'waiting',
                    round INTEGER NOT NULL DEFAULT 1, revision INTEGER NOT NULL DEFAULT 1,
                    created REAL NOT NULL, expires REAL NOT NULL,
                    filters TEXT NOT NULL, deck TEXT NOT NULL DEFAULT '[]', result TEXT,
                    catalog TEXT NOT NULL, creation_key TEXT UNIQUE NOT NULL,
                    theme TEXT
                );
                CREATE TABLE IF NOT EXISTS members (
                    room TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
                    seat INTEGER NOT NULL CHECK(seat IN (0,1)), token_hash TEXT NOT NULL,
                    name TEXT NOT NULL, replay_ready INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY(room,seat), UNIQUE(room,token_hash)
                );
                CREATE TABLE IF NOT EXISTS choices (
                    room TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
                    round INTEGER NOT NULL, seat INTEGER NOT NULL,
                    restaurant TEXT NOT NULL, vote INTEGER NOT NULL CHECK(vote IN (0,1)),
                    PRIMARY KEY(room,round,seat,restaurant)
                );
            """)
            # Rooms created before the theme feature must keep working.
            columns = {row[1] for row in db.execute("PRAGMA table_info(rooms)")}
            if "theme" not in columns:
                db.execute("ALTER TABLE rooms ADD COLUMN theme TEXT")

    def add_catalog_vendor(self, vendor):
        """Add an approved community vendor to the in-memory catalog used by
        new rooms. Existing rooms keep their frozen snapshot."""
        vendor_id = vendor.get("id")
        if not vendor_id or any(item.get("id") == vendor_id for item in self.catalog):
            return
        self.catalog.append(vendor)
        self.by_id[vendor_id] = vendor
        campus = self.campuses.get(vendor.get("campusId"))
        if campus is not None:
            ids = campus.setdefault("catalogIds", [])
            if vendor_id not in ids:
                ids.append(vendor_id)

    def remove_catalog_vendor(self, vendor_id):
        self.catalog = [item for item in self.catalog if item.get("id") != vendor_id]
        self.by_id.pop(vendor_id, None)
        for campus in self.campuses.values():
            if vendor_id in (campus.get("catalogIds") or []):
                campus["catalogIds"].remove(vendor_id)

    @contextmanager
    def connection(self):
        db = sqlite3.connect(self.database, timeout=15, isolation_level=None)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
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

    @staticmethod
    def identity(token: str) -> str:
        if not isinstance(token, str) or not re.fullmatch(r"[A-Za-z0-9_-]{40,128}", token):
            raise Problem("设备凭证无效，请刷新后重试", 401, "INVALID_TOKEN")
        return hashlib.sha256(token.encode()).hexdigest()

    @staticmethod
    def name(value: str) -> str:
        if not isinstance(value, str):
            raise Problem("请输入 1～12 个字的昵称")
        value = "".join(c for c in value.strip() if c.isprintable())
        if not 1 <= len(value) <= 12:
            raise Problem("请输入 1～12 个字的昵称")
        return value

    @staticmethod
    def theme(value: dict | None) -> dict | None:
        if value is None:
            return None
        if not isinstance(value, dict):
            raise Problem("饭局主题格式不正确")
        recipe_id, name = value.get("recipeId"), value.get("name")
        if not isinstance(recipe_id, str) or not re.fullmatch(r"[a-z0-9-]{1,80}", recipe_id):
            raise Problem("饭局主题菜谱无效")
        if not isinstance(name, str):
            raise Problem("饭局主题名称无效")
        name = "".join(c for c in name.strip() if c.isprintable())
        if not 1 <= len(name) <= 24:
            raise Problem("饭局主题名称需在 1～24 个字之间")
        return {"recipeId": recipe_id, "name": name}

    def filters(self, value: dict | None) -> dict:
        if value is None:
            value = {}
        if not isinstance(value, dict):
            raise Problem("筛选条件格式不正确")
        max_price = value.get("maxPrice", 40)
        size = value.get("deckSize", 12)
        region = value.get("region", "all")
        categories = value.get("categories", [])
        campus_id = value.get("campusId")
        regions = {r["region"] for r in self.catalog}
        types = {r["category"] for r in self.catalog}
        if type(max_price) is not int or not 5 <= max_price <= 100:
            raise Problem("人均预算需在 5～100 元之间")
        if type(size) is not int or size not in (6, 12, 24):
            raise Problem("每轮可选 6、12 或 24 张卡片")
        if not isinstance(region, str) or region not in regions | {"all"}:
            raise Problem("请选择有效的校园区域")
        if (not isinstance(categories, list) or len(categories) > len(types)
                or any(not isinstance(c, str) or c not in types for c in categories)):
            raise Problem("请选择有效的餐饮类型")
        if campus_id is not None and (not isinstance(campus_id, str)
                                      or campus_id not in self.campuses):
            raise Problem("请选择有效的学校")
        return {"maxPrice": max_price, "deckSize": size, "region": region,
                "categories": sorted(set(categories)), "campusId": campus_id}

    def _room(self, db, code):
        if not isinstance(code, str) or not re.fullmatch(r"[A-Z2-9]{6}", code):
            raise Problem("请输入 6 位饭局码", 400, "INVALID_CODE")
        row = db.execute("SELECT * FROM rooms WHERE code=?", (code,)).fetchone()
        if not row:
            raise Problem("没找到这个饭局，请检查房间码", 404, "NOT_FOUND")
        if row["expires"] <= time.time():
            raise Problem("饭局已超过 24 小时，请重新发起", 410, "EXPIRED")
        return row

    def _member(self, db, code, token):
        member = db.execute("SELECT * FROM members WHERE room=? AND token_hash=?",
                            (code, self.identity(token))).fetchone()
        if not member:
            raise Problem("你尚未加入这个饭局", 403, "NOT_A_MEMBER")
        return member

    def _snapshot(self, db, code, token):
        room = self._room(db, code)
        member = self._member(db, code, token)
        members = db.execute("SELECT * FROM members WHERE room=? ORDER BY seat", (code,)).fetchall()
        choices = db.execute("SELECT seat,restaurant,vote FROM choices WHERE room=? AND round=?",
                             (code, room["round"])).fetchall()
        my_choices = {c["restaurant"]: bool(c["vote"]) for c in choices if c["seat"] == member["seat"]}
        peer = next((m for m in members if m["seat"] != member["seat"]), None)
        deck = json.loads(room["deck"])
        # Freeze the complete catalog for each room: edits to the source catalog
        # must never change active cards or turn a confirmed vote into another item.
        catalog = {r["id"]: r for r in json.loads(room["catalog"])}
        peer_count = sum(c["seat"] != member["seat"] for c in choices)
        return {
            "code": code, "phase": room["phase"], "round": room["round"],
            "revision": room["revision"], "expiresAt": room["expires"],
            "theme": json.loads(room["theme"]) if room["theme"] else None,
            "filters": json.loads(room["filters"]), "memberCount": len(members),
            "restaurants": [catalog[rid] for rid in deck],
            "me": {"seat": member["seat"], "name": member["name"],
                   "choices": my_choices, "submitted": len(my_choices),
                   "replayReady": bool(member["replay_ready"])},
            "partner": None if not peer else {
                "name": peer["name"], "submitted": peer_count,
                "replayReady": bool(peer["replay_ready"])},
            # The other participant's individual votes are never serialized.
            "result": json.loads(room["result"]) if room["result"] else None,
        }

    def read(self, code, token):
        with self.connection() as db:
            db.execute("BEGIN")
            try:
                return self._snapshot(db, code, token)
            finally:
                db.execute("ROLLBACK")

    def create(self, token, name, filters=None, request_id=None, theme=None):
        identity = self.identity(token)
        name, filters, theme = self.name(name), self.filters(filters), self.theme(theme)
        if not isinstance(request_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{16,128}", request_id):
            raise Problem("创建请求标识无效")
        key = hashlib.sha256((identity + request_id).encode()).hexdigest()
        with self.transaction() as db:
            existing = db.execute("SELECT code FROM rooms WHERE creation_key=?", (key,)).fetchone()
            if existing:
                return self._snapshot(db, existing["code"], token)
            alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
            while True:
                code = "".join(secrets.choice(alphabet) for _ in range(6))
                if not db.execute("SELECT 1 FROM rooms WHERE code=?", (code,)).fetchone():
                    break
            now = time.time()
            db.execute("INSERT INTO rooms(code,created,expires,filters,catalog,creation_key,theme) VALUES(?,?,?,?,?,?,?)",
                       (code, now, now + self.ttl, json.dumps(filters), json.dumps(self.catalog), key,
                        json.dumps(theme) if theme else None))
            db.execute("INSERT INTO members(room,seat,token_hash,name) VALUES(?,0,?,?)", (code, identity, name))
            return self._snapshot(db, code, token)

    def join(self, code, token, name):
        identity, name = self.identity(token), self.name(name)
        with self.transaction() as db:
            room = self._room(db, code)
            if room["phase"] == "closed":
                raise Problem("饭局已经结束，重新发起一个吧", 410, "CLOSED")
            if db.execute("SELECT 1 FROM members WHERE room=? AND token_hash=?", (code, identity)).fetchone():
                return self._snapshot(db, code, token)
            if db.execute("SELECT COUNT(*) FROM members WHERE room=?", (code,)).fetchone()[0] >= 2:
                raise Problem("这个饭局已经坐满两个人啦", 409, "ROOM_FULL")
            if room["phase"] != "waiting":
                raise Problem("饭局已开始，请发起一个新饭局", 409, "ALREADY_STARTED")
            db.execute("INSERT INTO members(room,seat,token_hash,name) VALUES(?,1,?,?)", (code, identity, name))
            db.execute("UPDATE rooms SET revision=revision+1 WHERE code=?", (code,))
            return self._snapshot(db, code, token)

    @staticmethod
    def check_round(room, supplied):
        if type(supplied) is not int or supplied != room["round"]:
            raise Problem("饭局已经进入新一轮，已为你刷新", 409, "STALE_ROUND")

    def start(self, code, token, round, filters=None):
        with self.transaction() as db:
            room, member = self._room(db, code), self._member(db, code, token)
            self.check_round(room, round)
            if member["seat"] != 0:
                raise Problem("请等待发起人开始选餐", 403, "HOST_ONLY")
            if room["phase"] == "choosing":
                return self._snapshot(db, code, token)
            if room["phase"] != "waiting":
                raise Problem("当前饭局不能开始选餐", 409, "WRONG_PHASE")
            if db.execute("SELECT COUNT(*) FROM members WHERE room=?", (code,)).fetchone()[0] != 2:
                raise Problem("等饭搭子加入，就可以开始啦", 409, "NEED_PARTNER")
            filters = self.filters(filters)
            catalog = json.loads(room["catalog"])
            campus_ids = None
            # The room froze its campus at creation; the host cannot widen the deck
            # later by starting with a different campusId.
            room_filters = json.loads(room["filters"] or "{}")
            frozen_campus = room_filters.get("campusId")
            if frozen_campus and filters.get("campusId") != frozen_campus:
                raise Problem("这个饭局创建时已选定学校，不能中途更换", 409, "CAMPUS_LOCKED")
            if filters.get("campusId"):
                campus_ids = set(self.campuses.get(filters["campusId"], {}).get("catalogIds") or [])
            candidates = [r["id"] for r in catalog if r["price"] <= filters["maxPrice"]
                          and (filters["region"] == "all" or r["region"] == filters["region"])
                          and (not filters["categories"] or r["category"] in filters["categories"])
                          and (campus_ids is None or r["id"] in campus_ids)]
            if not candidates:
                raise Problem("暂时没有符合条件的餐饮，试试放宽预算或类型", 409, "NO_CANDIDATES")
            secrets.SystemRandom().shuffle(candidates)
            deck = candidates[:filters["deckSize"]]
            db.execute("UPDATE rooms SET phase='choosing',filters=?,deck=?,revision=revision+1 WHERE code=?",
                       (json.dumps(filters), json.dumps(deck), code))
            return self._snapshot(db, code, token)

    def choose(self, code, token, round, restaurant_id, vote):
        if type(vote) is not bool or not isinstance(restaurant_id, str):
            raise Problem("选餐提交格式不正确")
        with self.transaction() as db:
            room, member = self._room(db, code), self._member(db, code, token)
            self.check_round(room, round)
            previous = db.execute("SELECT vote FROM choices WHERE room=? AND round=? AND seat=? AND restaurant=?",
                                  (code, round, member["seat"], restaurant_id)).fetchone()
            if previous:
                if bool(previous["vote"]) != vote:
                    raise Problem("这张卡片已提交，不能重复更改", 409, "CHOICE_LOCKED")
                return self._snapshot(db, code, token)
            if room["phase"] != "choosing":
                raise Problem("当前不在选餐阶段", 409, "WRONG_PHASE")
            deck = json.loads(room["deck"])
            count = db.execute("SELECT COUNT(*) FROM choices WHERE room=? AND round=? AND seat=?",
                               (code, round, member["seat"])).fetchone()[0]
            if count >= len(deck) or deck[count] != restaurant_id:
                raise Problem("卡片顺序已更新，请重试当前卡片", 409, "OUT_OF_ORDER")
            db.execute("INSERT INTO choices(room,round,seat,restaurant,vote) VALUES(?,?,?,?,?)",
                       (code, round, member["seat"], restaurant_id, int(vote)))
            total = db.execute("SELECT COUNT(*) FROM choices WHERE room=? AND round=?", (code, round)).fetchone()[0]
            if total == len(deck) * 2:
                accepted = db.execute("SELECT restaurant FROM choices WHERE room=? AND round=? AND vote=1 "
                                      "GROUP BY restaurant HAVING COUNT(DISTINCT seat)=2", (code, round)).fetchall()
                matches = [r["restaurant"] for r in accepted]
                result = {"matches": matches, "chosen": secrets.choice(matches) if matches else None}
                db.execute("UPDATE rooms SET phase='complete',result=? WHERE code=?", (json.dumps(result), code))
            db.execute("UPDATE rooms SET revision=revision+1 WHERE code=?", (code,))
            return self._snapshot(db, code, token)

    def replay(self, code, token, round):
        with self.transaction() as db:
            room, member = self._room(db, code), self._member(db, code, token)
            self.check_round(room, round)
            if room["phase"] != "complete":
                raise Problem("这一轮还没有结束", 409, "WRONG_PHASE")
            db.execute("UPDATE members SET replay_ready=1 WHERE room=? AND seat=?", (code, member["seat"]))
            if db.execute("SELECT SUM(replay_ready) FROM members WHERE room=?", (code,)).fetchone()[0] == 2:
                db.execute("UPDATE rooms SET phase='waiting',round=round+1,deck='[]',result=NULL WHERE code=?", (code,))
                db.execute("UPDATE members SET replay_ready=0 WHERE room=?", (code,))
            db.execute("UPDATE rooms SET revision=revision+1 WHERE code=?", (code,))
            return self._snapshot(db, code, token)

    def leave(self, code, token, round):
        with self.transaction() as db:
            room = self._room(db, code)
            self._member(db, code, token)
            self.check_round(room, round)
            db.execute("UPDATE rooms SET phase='closed',revision=revision+1 WHERE code=?", (code,))
            return self._snapshot(db, code, token)

    def cleanup(self):
        with self.transaction() as db:
            db.execute("DELETE FROM rooms WHERE expires<?", (time.time(),))
