import json
import tempfile
import unittest
from pathlib import Path

from server.community import CommunityService, normalize_name
from server.core import Problem

ROOT = Path(__file__).resolve().parents[2]
CATALOG = json.loads((ROOT / "tests/fixtures/catalog.demo.json").read_text(encoding="utf-8"))
CAMPUSES = json.loads((ROOT / "tests/fixtures/campuses.demo.json").read_text(encoding="utf-8"))
CAMPAIGNS = json.loads((ROOT / "tests/fixtures/campaigns.demo.json").read_text(encoding="utf-8"))
PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII="


class CommunityTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.service = CommunityService(
            Path(self.tmp.name) / "community.sqlite",
            catalog=CATALOG,
            campuses=CAMPUSES,
            campaigns_seed=CAMPAIGNS,
            uploads_dir=Path(self.tmp.name) / "uploads",
            admin_passcode="test-admin",
            dev_otp=True,
        )
        code = self.service.request_code("student@example.com")["devCode"]
        auth = self.service.verify_code("student@example.com", code)
        self.user = auth["user"]
        self.token = auth["token"]

    def tearDown(self):
        self.tmp.cleanup()

    def photo(self):
        return self.service.upload_photo(self.user, "a.png", "image/png", PNG)

    def submission(self, name="测试小馆", lat=34.75, lng=113.62, campus=None):
        campus = campus or CAMPUSES[0]
        return self.service.create_submission(
            self.user,
            {
                "campusId": campus["id"],
                "kind": "shop",
                "name": name,
                "category": campus["categories"][0]["name"],
                "region": campus["regions"][0],
                "address": "东门",
                "lat": lat,
                "lng": lng,
                "price": 12,
                "photoIds": [self.photo()["id"]],
            },
        )

    def test_email_otp_login_and_points_are_stable(self):
        self.assertEqual(self.service.points(self.user["id"]), 0)
        self.assertEqual(self.service.user_from_token(self.token)["email"], "student@example.com")
        with self.assertRaises(Problem) as raised:
            self.service.verify_code("student@example.com", "000000")
        self.assertEqual(raised.exception.code, "OTP_EXPIRED")

    def test_admin_passcode_and_sessions(self):
        token = self.service.login_admin("test-admin")
        self.assertTrue(self.service.admin_from_token(token))
        with self.assertRaises(Problem):
            self.service.login_admin("wrong")
        with self.assertRaises(Problem):
            self.service.admin_from_token("bad-token")

    def test_upload_rejects_bad_types_and_oversized_payloads(self):
        with self.assertRaises(Problem):
            self.service.upload_photo(self.user, "a.gif", "image/gif", PNG)
        with self.assertRaises(Problem):
            self.service.upload_photo(self.user, "a.png", "image/jpeg", PNG)
        too_large = "A" * 2_100_000
        with self.assertRaises(Problem):
            self.service.upload_photo(self.user, "a.png", "image/png", too_large)

    def test_same_name_is_rejected_but_near_and_cross_campus_are_handled(self):
        first = self.submission("测试小馆")
        self.assertEqual(first["status"], "pending")
        self.assertIsNone(first["duplicate_of"])
        with self.assertRaises(Problem) as raised:
            self.submission("测试小馆")
        self.assertEqual(raised.exception.code, "DUPLICATE_SUBMISSION")
        near = self.submission("测试小馆二店", lat=34.7501, lng=113.6201)
        self.assertEqual(near["duplicate_of"], first["id"])
        self.assertEqual(near["duplicate_reason"], "500 米内")
        other = self.submission("测试小馆", campus=CAMPUSES[1])
        self.assertIsNone(other["duplicate_of"])

    def test_approval_adds_vendor_and_points_once_then_revoke(self):
        submission = self.submission("审核小馆")
        result = self.service.review_submission(submission["id"], "approve", "ok")
        self.assertEqual(result["status"], "approved")
        self.assertEqual(self.service.points(self.user["id"]), 50)
        self.assertEqual(len(self.service.community_vendors()), 1)
        self.assertEqual(self.service.community_vendors()[0]["campusId"], CAMPUSES[0]["id"])
        again = self.service.review_submission(submission["id"], "approve", "repeat")
        self.assertEqual(again["points"], 50)
        self.assertEqual(self.service.points(self.user["id"]), 50)
        revoked = self.service.review_submission(submission["id"], "revoke", "remove")
        self.assertEqual(revoked["status"], "revoked")
        self.assertEqual(self.service.points(self.user["id"]), 0)
        self.assertEqual(len(self.service.community_vendors()), 0)

    def test_merge_pending_submission_without_points(self):
        first = self.submission("合并小馆")
        second = self.submission("合并小馆二店", lat=34.7501, lng=113.6201)
        merged = self.service.merge_submission(second["id"], first["id"])
        self.assertEqual(merged["status"], "merged")
        self.assertEqual(self.service.points(self.user["id"]), 0)

    def test_merging_approved_duplicate_removes_vendor_and_reverses_points(self):
        first = self.submission("已通过一店")
        second = self.submission("已通过一店分店", lat=34.7501, lng=113.6201)
        self.service.review_submission(first["id"], "approve", "ok")
        self.service.review_submission(second["id"], "approve", "ok")
        self.assertEqual(self.service.points(self.user["id"]), 100)
        self.assertEqual(len(self.service.community_vendors()), 2)
        merged = self.service.merge_submission(second["id"], first["id"])
        self.assertIsNotNone(merged["removedVendorId"])
        self.assertEqual(self.service.points(self.user["id"]), 50)
        self.assertEqual(len(self.service.community_vendors()), 1)

    def test_merge_to_static_catalog_id_is_allowed(self):
        submission = self.submission("合并到目录店")
        target = CATALOG[0]["id"]
        merged = self.service.merge_submission(submission["id"], target)
        self.assertEqual(merged["status"], "merged")
        self.assertEqual(merged["target"], target)

    def test_admin_campaign_crud_and_audit(self):
        token = self.service.login_admin("test-admin")
        self.service.admin_from_token(token)
        campaign = self.service.save_campaign(
            {
                "title": "测试活动",
                "ctaLabel": "去共建",
                "linkType": "internal",
                "linkUrl": "community",
                "startsAt": "2026-01-01T00:00:00+08:00",
                "endsAt": "2027-01-01T00:00:00+08:00",
                "priority": 20,
                "enabled": True,
            }
        )
        self.assertTrue(campaign["id"].startswith("c_"))
        self.assertTrue(any(item["id"] == campaign["id"] for item in self.service.campaigns()))
        self.service.delete_campaign(campaign["id"])
        self.assertFalse(any(item["id"] == campaign["id"] for item in self.service.campaigns()))
        self.assertTrue(self.service.audit_log())
        with self.assertRaises(Problem):
            self.service.save_campaign(
                {
                    "title": "坏时间",
                    "ctaLabel": "看看",
                    "linkType": "internal",
                    "linkUrl": "community",
                    "startsAt": "2027-01-01T00:00:00+08:00",
                    "endsAt": "2026-01-01T00:00:00+08:00",
                    "priority": 1,
                    "enabled": True,
                }
            )

    def test_normalize_name_removes_punctuation_and_spaces(self):
        self.assertEqual(normalize_name(" 张 记·小馆 "), normalize_name("张记小馆"))


if __name__ == "__main__":
    unittest.main()
