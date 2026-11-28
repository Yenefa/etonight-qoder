import hashlib
import json
import shutil
import subprocess
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection
from pathlib import Path
from unittest.mock import patch

from server.community import CommunityService
from server.core import Problem, RoomService
from server.main import make_server
from server.workbench import Workbench

ROOT = Path(__file__).resolve().parents[2]


def baseline(row):
    values = [row.get("price"), row.get("price_max"), row.get("hours")]
    payload = ["" if value is None else str(value) for value in values]
    return hashlib.sha256(json.dumps(payload, separators=(",", ":")).encode()).hexdigest()


class WorkbenchTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        for folder in ["scripts", "public/images", "sites/functions/app"]:
            shutil.copytree(ROOT / folder, self.root / folder)
        (self.root / "data").mkdir()
        for name in ["vendors.csv", "restaurants.json", "campus.json", "campuses.json", "campaigns.json"]:
            shutil.copy2(ROOT / "data" / name, self.root / "data" / name)
        self.reloads = 0
        self.workbench = Workbench(self.root, self.root / "data/restaurants.json", reload=self.reload)
        self.server = None
        self.thread = None
        self.community = None
        self.admin_token_value = None

    def tearDown(self):
        if self.server is not None:
            self.server.shutdown()
            self.server.server_close()
            self.thread.join(timeout=2)
        self.tmp.cleanup()

    def start_server(self):
        catalog = json.loads((self.root / "data/restaurants.json").read_text(encoding="utf-8"))
        service = RoomService(self.root / "rooms.sqlite", catalog)
        self.community = CommunityService(self.root / "community.sqlite", admin_passcode="test-admin")
        self.admin_token_value = self.community.login_admin("test-admin")
        self.server = make_server(service, port=0, static=self.root / "dist", community=self.community, workbench=self.workbench)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        return f"http://127.0.0.1:{self.server.server_port}"

    def post_backfill(self, origin, payload, token=None):
        headers = {"Content-Type": "application/json"}
        if token is not None:
            headers["x-admin-token"] = token
        request = urllib.request.Request(origin + "/api/admin/vendors/backfill", data=json.dumps(payload).encode(), headers=headers)
        try:
            with urllib.request.urlopen(request, timeout=10) as response:
                return response.status, json.load(response)
        except urllib.error.HTTPError as error:
            return error.code, json.load(error)

    def reload(self):
        self.reloads += 1

    def row(self, vendor_id="west-02"):
        return next(row for row in self.workbench.list_vendors()["vendors"] if row["id"] == vendor_id)

    def test_preview_does_not_write_or_reload_and_apply_reloads_once(self):
        row = self.row()
        payload = {"preview": True, "rows": [{"id": row["id"], "baseline": baseline(row), "patch": {"price": "18"}}]}
        preview = self.workbench.backfill(payload)
        self.assertTrue(preview["preview"])
        self.assertEqual(preview["count"], 1)
        self.assertEqual(self.reloads, 0)
        self.assertEqual(self.row()["price"], row["price"])

        payload["preview"] = False
        applied = self.workbench.backfill(payload)
        self.assertEqual(applied["count"], 1)
        self.assertEqual(self.reloads, 1)
        self.assertEqual(self.row()["price"], "18")

        payload["rows"][0]["patch"] = {"price": "19"}
        with self.assertRaises(Problem) as raised:
            self.workbench.backfill(payload)
        self.assertEqual(raised.exception.code, "WORKBENCH_REJECTED")
        self.assertIn("已变化", str(raised.exception))

    def test_invalid_batch_is_rejected_before_reload(self):
        row = self.row()
        for preview in [None, "true", "false", 0, 1]:
            with self.subTest(preview=preview), self.assertRaises(Problem) as raised:
                self.workbench.backfill({"preview": preview, "rows": [{"id": row["id"], "baseline": baseline(row), "patch": {"price": "18"}}]})
            self.assertEqual(raised.exception.code, "INVALID_REQUEST")
        with self.assertRaises(Problem) as raised:
            self.workbench.backfill({"rows": [{"id": row["id"], "baseline": baseline(row), "patch": {"price": "18"}}]})
        self.assertEqual(raised.exception.code, "INVALID_REQUEST")
        with self.assertRaises(Problem) as raised:
            self.workbench.backfill({"preview": False, "rows": []})
        self.assertEqual(raised.exception.code, "INVALID_REQUEST")
        with self.assertRaises(Problem) as raised:
            self.workbench.backfill({"preview": False, "rows": [{"id": row["id"], "baseline": baseline(row), "patch": {"price": "坏价格"}}]})
        self.assertEqual(raised.exception.code, "WORKBENCH_REJECTED")
        self.assertEqual(self.reloads, 0)

    def test_http_authenticates_before_parsing_backfill_body(self):
        self.start_server()
        connection = HTTPConnection("127.0.0.1", self.server.server_port, timeout=10)
        try:
            connection.request("POST", "/api/admin/vendors/backfill", body=b"not-json", headers={"Content-Type": "application/json"})
            response = connection.getresponse()
            self.assertEqual(response.status, 401)
            self.assertEqual(json.loads(response.read())["code"], "ADMIN_REQUIRED")
        finally:
            connection.close()

    def test_http_enforces_backfill_body_limit_after_authentication(self):
        self.start_server()
        connection = HTTPConnection("127.0.0.1", self.server.server_port, timeout=10)
        try:
            connection.putrequest("POST", "/api/admin/vendors/backfill")
            connection.putheader("Content-Type", "application/json")
            connection.putheader("x-admin-token", self.admin_token_value)
            connection.putheader("Content-Length", "1000001")
            connection.endheaders()
            response = connection.getresponse()
            self.assertEqual(response.status, 413)
            self.assertEqual(json.loads(response.read())["code"], "INVALID_REQUEST")
        finally:
            connection.close()

    def test_http_apply_is_audited_once(self):
        origin = self.start_server()
        row = self.row()
        payload = {"preview": False, "rows": [{"id": row["id"], "baseline": baseline(row), "patch": {"price": "18"}}]}
        with patch.object(self.community, "audit", wraps=self.community.audit) as audit:
            status, result = self.post_backfill(origin, payload, self.admin_token_value)
        self.assertEqual(status, 200, result)
        self.assertTrue(result["ok"])
        audit.assert_called_once_with("admin", "vendor_backfill", "1 家")
        entries = self.community.audit_log()
        self.assertEqual(entries[0]["action"], "vendor_backfill")

    def test_http_audit_failure_reports_committed_data_instead_of_apply_failure(self):
        origin = self.start_server()
        row = self.row()
        payload = {"preview": False, "rows": [{"id": row["id"], "baseline": baseline(row), "patch": {"price": "18"}}]}
        with patch.object(self.community, "audit", side_effect=OSError("audit unavailable")):
            status, result = self.post_backfill(origin, payload, self.admin_token_value)
        self.assertEqual(status, 200, result)
        self.assertTrue(result["ok"])
        self.assertIn("审计", result["auditError"])
        self.assertEqual(self.row()["price"], "18")
        self.assertEqual(self.reloads, 1)

    def test_rollback_failure_is_not_truncated_from_rejected_apply(self):
        payload = {"ok": False, "errors": [f"同步错误 {index}" for index in range(5)] + ["回滚失败：data/vendors.csv: denied"]}
        with patch("server.workbench.subprocess.run", return_value=subprocess.CompletedProcess([], 1, json.dumps(payload), "")):
            with self.assertRaises(Problem) as raised:
                self.workbench._run("backfill")
        self.assertEqual(raised.exception.code, "WORKBENCH_REJECTED")
        self.assertIn("回滚失败：data/vendors.csv: denied", str(raised.exception))
        self.assertNotIn("同步错误 4", str(raised.exception))

    def test_http_reload_failure_reports_committed_data_and_audits_once(self):
        origin = self.start_server()
        row = self.row()
        payload = {"preview": False, "rows": [{"id": row["id"], "baseline": baseline(row), "patch": {"price": "18"}}]}
        with patch.object(self.workbench, "reload", side_effect=OSError("catalog unavailable")), patch.object(self.community, "audit", wraps=self.community.audit) as audit:
            status, result = self.post_backfill(origin, payload, self.admin_token_value)
        self.assertEqual(status, 200, result)
        self.assertTrue(result["ok"])
        self.assertIn("数据已保存", result["reloadError"])
        self.assertEqual(self.row()["price"], "18")
        audit.assert_called_once_with("admin", "vendor_backfill", "1 家")

    def test_concurrent_applies_are_serialized_and_only_one_can_win(self):
        origin = self.start_server()
        row = self.row()
        payloads = [
            {"preview": False, "rows": [{"id": row["id"], "baseline": baseline(row), "patch": {"price": price}}]}
            for price in ["18", "19"]
        ]
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda payload: self.post_backfill(origin, payload, self.admin_token_value), payloads))
        self.assertEqual(sorted(status for status, _ in results), [200, 400])
        self.assertIn(self.row()["price"], ["18", "19"])
        self.assertEqual(self.reloads, 1)
