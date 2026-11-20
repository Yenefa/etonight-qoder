"""Local merchant workbench for the admin page.

All writes go through scripts/workbench.mjs so the same CSV schema, import
validation and catalog sync that gate publishing also gate manual edits.
"""
from __future__ import annotations

import json
import re
import subprocess
import tempfile
import time
from pathlib import Path

try:
    from .core import Problem
except ImportError:
    from core import Problem


class Workbench:
    def __init__(self, root: Path, catalog_path: Path, reload=None):
        self.root = Path(root)
        self.catalog_path = Path(catalog_path)
        self.reload = reload

    def _run(self, *args: str) -> dict:
        try:
            process = subprocess.run(
                ["node", "scripts/workbench.mjs", *args],
                cwd=str(self.root),
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=120,
            )
        except FileNotFoundError as error:
            raise Problem("未找到 Node.js，无法写入商家数据", 503, "WORKBENCH_UNAVAILABLE") from error
        except subprocess.TimeoutExpired as error:
            raise Problem("数据脚本超时，请重试", 504, "WORKBENCH_TIMEOUT") from error
        payload = None
        for line in reversed((process.stdout or "").strip().splitlines()):
            try:
                payload = json.loads(line)
                break
            except ValueError:
                continue
        if not isinstance(payload, dict):
            detail = (process.stderr or process.stdout or "").strip().splitlines()
            raise Problem(detail[-1] if detail else "数据脚本执行失败", 500, "WORKBENCH_FAILED")
        if payload.get("ok"):
            return payload
        errors = [
            str(item).removeprefix("错误: ").strip()
            for item in payload.get("errors") or []
            if str(item).strip()
        ]
        raise Problem("；".join(errors[:4]) or "保存失败", 400, "WORKBENCH_REJECTED")

    def list_vendors(self) -> dict:
        return self._run("list")

    def save(self, record: dict) -> dict:
        if not isinstance(record, dict):
            raise Problem("商家数据格式不正确", 400, "INVALID_REQUEST")
        handle, path = tempfile.mkstemp(prefix=".wb-record-", suffix=".json", dir=str(self.root / "data"))
        try:
            with open(handle, "w", encoding="utf-8") as stream:
                json.dump(record, stream, ensure_ascii=False)
            result = self._run("save", f"--record={path}")
        finally:
            Path(path).unlink(missing_ok=True)
        if self.reload:
            self.reload()
        return result

    def delete(self, vendor_id) -> dict:
        vendor_id = str(vendor_id or "").strip()
        if not vendor_id:
            raise Problem("缺少商家 id", 400, "INVALID_REQUEST")
        result = self._run("delete", f"--id={vendor_id}")
        if self.reload:
            self.reload()
        return result

    def save_photo(self, vendor_id, filename, content: bytes) -> dict:
        if not content:
            raise Problem("照片内容为空", 400, "INVALID_REQUEST")
        if len(content) > 6_000_000:
            raise Problem("照片不能超过 6MB", 413, "PAYLOAD_TOO_LARGE")
        extension = _image_extension(content)
        if extension is None:
            raise Problem("只支持 JPEG / PNG / WebP 照片", 400, "UNSUPPORTED_IMAGE")
        base = re.sub(r"[^a-z0-9-]+", "-", str(vendor_id or "").lower()).strip("-")[:40]
        if not base:
            base = f"upload-{int(time.time())}"
        relative = f"/images/vendors/{base}{extension}"
        targets = [self.root / "public" / "images" / "vendors"]
        if (self.root / "dist").exists():
            targets.append(self.root / "dist" / "images" / "vendors")
        for folder in targets:
            folder.mkdir(parents=True, exist_ok=True)
            (folder / f"{base}{extension}").write_bytes(content)
        return {
            "path": relative,
            "bytes": len(content),
            "large": len(content) > 500 * 1024,
        }


def _image_extension(content: bytes) -> str | None:
    if content.startswith(b"\xff\xd8\xff"):
        return ".jpg"
    if content.startswith(b"\x89PNG\r\n\x1a\n"):
        return ".png"
    if content[:4] == b"RIFF" and content[8:12] == b"WEBP":
        return ".webp"
    return None
