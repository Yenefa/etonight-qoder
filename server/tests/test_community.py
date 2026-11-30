import json
import tempfile
import unittest
from datetime import datetime, timedelta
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

    # ---------- community feed ----------
    def login(self, email):
        code = self.service.request_code(email)["devCode"]
        return self.service.verify_code(email, code)["user"]

    def seed_offer(self):
        return next(post for post in self.service.feed()["posts"] if post["type"] == "merchant_offer")

    def test_community_seed_has_feed_and_pending_queue(self):
        feed = self.service.feed()
        self.assertGreaterEqual(len(feed["posts"]), 4)
        types = {post["type"] for post in feed["posts"]}
        self.assertIn("merchant_offer", types)
        self.assertIn("merchant_new", types)
        self.assertIn("user_review", types)
        self.assertIn("user_suggestion", types)
        self.assertTrue(any(item["status"] == "pending" for item in self.service.admin_queue()["posts"]))

    def test_merchant_offer_requires_merchant_and_valid_window(self):
        with self.assertRaises(Problem) as raised:
            self.service.create_post(
                self.user,
                {
                    "type": "merchant_offer",
                    "vendorId": CATALOG[0]["id"],
                    "title": "不该成功",
                    "body": "普通用户不能发商家优惠",
                    "useVendorImage": True,
                },
            )
        self.assertEqual(raised.exception.code, "MERCHANT_REQUIRED")

        merchant = self.login("demo-offer@demo.local")
        post = self.seed_offer()
        vendor_id = post["merchant"]["vendorId"]
        with self.assertRaises(Problem) as raised:
            self.service.create_post(
                merchant,
                {
                    "type": "merchant_offer",
                    "vendorId": vendor_id,
                    "title": "坏时间",
                    "body": "结束时间早于开始时间",
                    "useVendorImage": True,
                    "dealTitle": "立减",
                    "price": 8,
                    "originalPrice": 10,
                    "validFrom": "2026-11-25T22:00",
                    "validUntil": "2026-11-25T21:00",
                    "usage": "到店出示本帖。",
                },
            )
        self.assertIn("结束时间", str(raised.exception))

    def test_merchant_offer_goes_through_admin_queue(self):
        merchant = self.login("demo-offer@demo.local")
        seed = self.seed_offer()
        now = datetime.now()
        result = self.service.create_post(
            merchant,
            {
                "type": "merchant_offer",
                "vendorId": seed["merchant"]["vendorId"],
                "title": "测试商家优惠",
                "body": "今晚限量，欢迎来试。",
                "useVendorImage": True,
                "dealTitle": "立减 2 元",
                "price": 8,
                "originalPrice": 10,
                "validFrom": now.isoformat(timespec="minutes"),
                "validUntil": (now + timedelta(hours=2)).isoformat(timespec="minutes"),
                "quotaPerDay": 10,
                "usage": "到店出示本帖；每天限 10 份。",
            },
        )
        self.assertEqual(result["post"]["status"], "pending")
        self.assertIn("new_merchant", result["post"]["riskFlags"])
        queue = self.service.admin_queue()
        self.assertTrue(any(item["id"] == result["post"]["id"] for item in queue["posts"]))
        reviewed = self.service.admin_review_post(result["post"]["id"], "approve", "verified", "通过")
        self.assertEqual(reviewed["status"], "published")
        titles = [item["title"] for item in self.service.feed()["posts"]]
        self.assertIn("测试商家优惠", titles)
        self.assertTrue(any(item["action"] == "community_approve" for item in self.service.audit_log()))

    def test_user_post_comment_merchant_reply_and_suggestion(self):
        photo = self.photo()
        result = self.service.create_post(
            self.user,
            {
                "type": "user_review",
                "campusId": CAMPUSES[0]["id"],
                "title": "测试晒图",
                "body": "皮薄馅足，趁热吃更好。",
                "photoIds": [photo["id"]],
            },
        )
        self.assertEqual(result["post"]["status"], "published")
        self.assertTrue(result["post"]["media"])
        self.assertEqual(len(result["post"]["media"]), 1)

        seed = self.seed_offer()
        comment = self.service.add_comment(
            self.user, seed["id"], {"body": "建议出一个小份，一个人吃不完。", "kind": "suggestion"}
        )["comment"]
        self.assertEqual(comment["suggestionStatus"], "open")

        merchant = self.login("demo-offer@demo.local")
        replied = self.service.reply_comment(merchant, comment["id"], "收到，本周试试。")["comment"]
        self.assertEqual(replied["suggestionStatus"], "responded")
        self.assertIn("本周试试", replied["merchantReply"])
        adopted = self.service.set_comment_suggestion(merchant, comment["id"], "adopted")["comment"]
        self.assertEqual(adopted["suggestionStatus"], "adopted")

        with self.assertRaises(Problem):
            self.service.reply_comment(self.user, comment["id"], "普通用户不能冒充商家")

    def test_report_p0_hides_and_can_be_dismissed_or_removed(self):
        post = self.seed_offer()
        other = self.login("seed-lemon@demo.local")
        result = self.service.report_content(
            other,
            {"targetType": "post", "targetId": post["id"], "reason": "food_safety", "detail": "测试食品安全举报"},
        )
        self.assertEqual(result["report"]["priority"], "P0")
        self.assertTrue(result["hidden"])
        with self.assertRaises(Problem):
            self.service.post_detail(post["id"])
        reports = self.service.admin_reports()["reports"]
        report = next(item for item in reports if item["id"] == result["report"]["id"])
        self.assertEqual(report["priority"], "P0")
        self.service.admin_resolve_report(report["id"], "dismiss", "核实后未发现问题")
        self.assertEqual(self.service.post_detail(post["id"])["post"]["id"], post["id"])

        again = self.service.report_content(
            other,
            {"targetType": "post", "targetId": post["id"], "reason": "food_safety"},
        )
        self.service.admin_resolve_report(again["report"]["id"], "remove", "确认违规")
        with self.assertRaises(Problem):
            self.service.post_detail(post["id"])

    def test_appeal_overturns_a_removal(self):
        result = self.service.create_post(
            self.user,
            {
                "type": "user_ask",
                "campusId": CAMPUSES[0]["id"],
                "title": "测试申诉",
                "body": "两个人三十元以内吃什么？",
            },
        )
        post_id = result["post"]["id"]
        reviewed = self.service.admin_review_post(post_id, "remove", "test", "测试移除")
        self.assertEqual(reviewed["status"], "removed")
        mine = self.service.my_community(self.user)
        mine_post = next(item for item in mine["posts"] if item["id"] == post_id)
        self.assertTrue(mine_post["appealableActionId"])
        appeal = self.service.create_appeal(self.user, mine_post["appealableActionId"], "请复核，内容没有违规。")
        self.service.admin_resolve_appeal(appeal["appeal"]["id"], "overturn", "复核恢复")
        detail = self.service.post_detail(post_id, viewer=self.user)
        self.assertEqual(detail["post"]["status"], "published")

    def test_admin_user_penalty_blocks_writes_until_lifted(self):
        self.service.admin_user_penalty(self.user["id"], "mute", 7, "测试禁言")
        with self.assertRaises(Problem) as raised:
            self.service.create_post(
                self.user,
                {"type": "user_ask", "campusId": CAMPUSES[0]["id"], "title": "禁言中", "body": "不应成功"},
            )
        self.assertEqual(raised.exception.code, "USER_MUTED")
        self.assertTrue(any(item["id"] == self.user["id"] for item in self.service.admin_users()["users"]))
        self.service.admin_user_penalty(self.user["id"], "unban", None, "解除")
        ok = self.service.create_post(
            self.user,
            {"type": "user_ask", "campusId": CAMPUSES[0]["id"], "title": "解除后", "body": "可以发了"},
        )
        self.assertEqual(ok["post"]["status"], "published")
        post_id = ok["post"]["id"]
        self.service.admin_user_penalty(self.user["id"], "ban", None, "测试封禁")
        with self.assertRaises(Problem) as raised:
            self.service.create_post(
                self.user,
                {"type": "user_ask", "campusId": CAMPUSES[0]["id"], "title": "封禁中", "body": "不应成功"},
            )
        self.assertEqual(raised.exception.code, "USER_BANNED")
        self.assertFalse(any(item["id"] == post_id for item in self.service.feed()["posts"]))
        with self.assertRaises(Problem):
            self.service.post_detail(post_id)
        self.service.admin_user_penalty(self.user["id"], "unban", None, "解除")
        self.assertEqual(self.service.post_detail(post_id)["post"]["status"], "published")

    def test_reactions_follows_and_toggle(self):
        post = self.seed_offer()
        first = self.service.react(self.user, "post", post["id"], "want")
        self.assertTrue(first["active"])
        self.assertGreaterEqual(first["count"], 1)
        second = self.service.react(self.user, "post", post["id"], "want")
        self.assertFalse(second["active"])
        follow = self.service.toggle_follow(self.user, "merchant", post["merchant"]["id"])
        self.assertTrue(follow["following"])
        following = self.service.feed(self.user, tab="following")
        self.assertTrue(any(item["id"] == post["id"] for item in following["posts"]))
        unfollow = self.service.toggle_follow(self.user, "merchant", post["merchant"]["id"])
        self.assertFalse(unfollow["following"])

    def test_comment_media_and_comment_sort(self):
        post = self.seed_offer()
        photo = self.photo()
        comment = self.service.add_comment(
            self.user,
            post["id"],
            {"body": "带图评论", "kind": "comment", "photoIds": [photo["id"]]},
        )["comment"]
        self.assertTrue(comment["media"])
        images = self.service.post_detail(post["id"], self.user, comment_sort="images")["post"]
        self.assertTrue(any(item["media"] for item in images["comments"]))
        helpful = self.service.post_detail(post["id"], self.user, comment_sort="helpful")["post"]
        self.assertEqual(helpful["id"], post["id"])

    def test_admin_queue_context_filters_and_weekly_health(self):
        queue = self.service.admin_queue("pending", post_type="merchant_offer")
        self.assertTrue(queue["posts"])
        context = queue["posts"][0]["adminContext"]
        self.assertIn("authorHistory", context)
        self.assertIn("priceBenchmark", context)
        risky = self.service.admin_queue("pending", risk="risky")
        self.assertTrue(risky["posts"])
        by_email = self.service.admin_queue("pending", q="demo-new@demo.local")
        self.assertTrue(by_email["posts"])
        self.assertEqual(len(self.service.admin_overview()["weekly"]), 7)
        self.assertIn("stats", self.service.feed())



if __name__ == "__main__":
    unittest.main()
