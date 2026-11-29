import copy
import hashlib
import http.client
import io
import json
import socket
import sqlite3
import tempfile
import threading
import time
import unittest
from contextlib import closing, redirect_stdout
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

from server.ai import AiProvider, AiService, buildAiSummary, validateAiModelOutput, validateAiParseRequest
from server.core import Problem, RoomService
from server.main import main, make_server

TOKEN = "a" * 64
REQUEST_ID = "01JAZ8M6V8Q2W7E9N4R5T6Y8H0"
OUTPUT = {
    "ingredientIds": ["tomato", "egg"],
    "avoidIngredientIds": ["beef"],
    "staple": "any",
    "flavor": "light",
}
VECTORS = json.loads((Path(__file__).resolve().parents[2] / "tests/fixtures/ai-contract-vectors.json").read_text(encoding="utf-8"))
MINUTE = 60_000
DAY = 86_400_000


def provider_result(model_output=None):
    model_output = copy.deepcopy(model_output or OUTPUT)
    unsupported = model_output.pop("unsupported", [])
    return {"preferences": model_output, "unsupported": unsupported, "usage": {"totalTokens": 1}}


class FakeProvider:
    configured = True
    enabled = True

    def __init__(self):
        self.calls = 0
        self.failure = None
        self.texts = []
        self.sessions = []

    def parse(self, text, session_id=None):
        self.calls += 1
        self.texts.append(text)
        self.sessions.append(session_id)
        if self.failure:
            raise self.failure
        return provider_result()


class AiServiceTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = Path(self.tmp.name) / "ai.sqlite"
        self.provider = FakeProvider()
        self.ms = datetime(2026, 11, 28, 4, tzinfo=timezone.utc)
        self.now = self.ms.timestamp() * 1000
        self.logs = []
        self.service = AiService(self.db, self.provider, {
            "AI_DAILY_LIMIT": "2", "AI_GLOBAL_DAILY_LIMIT": "3", "AI_IP_PER_MINUTE": "5",
        }, now=lambda: self.now, log=lambda *args: self.logs.append(args))

    def tearDown(self):
        self.tmp.cleanup()

    def advance(self, ms):
        self.now += ms

    def parse(self, request_id=REQUEST_ID, text="番茄鸡蛋", token=TOKEN, ip="127.0.0.1"):
        return self.service.parse(token, request_id, text, ip)

    def rows(self, table):
        with closing(sqlite3.connect(self.db)) as db:
            return db.execute(f"SELECT * FROM {table}").fetchall()

    def used(self):
        with closing(sqlite3.connect(self.db)) as db:
            return dict(db.execute("SELECT subject_hash, used FROM ai_usage_daily"))

    def assert_problem(self, code, fn):
        with self.assertRaises(Problem) as raised:
            fn()
        self.assertEqual(raised.exception.code, code)
        self.assertIsInstance(raised.exception.retryAfter if hasattr(raised.exception, "retryAfter") else None, (int, type(None)))
        return raised.exception

    def test_idempotent_retry_calls_provider_once(self):
        first = self.parse()
        second = self.parse(text=" 番茄鸡蛋 ")
        self.assertEqual(self.provider.calls, 1)
        self.assertEqual(self.provider.sessions, [REQUEST_ID])
        self.assertEqual(first, second)
        self.assertEqual(second["usage"], {"remaining": 1, "dailyLimit": 2})
        self.assertEqual(second["summary"], "番茄、鸡蛋；清淡；不吃牛肉")

    def test_nfc_equivalent_text_is_idempotent(self):
        self.parse(text="cafe\u0301")
        self.parse(text=" café ")
        self.assertEqual(self.provider.calls, 1)

    def test_ecmascript_trim_idempotency_hashes_match_javascript(self):
        whitespace = "\t\n\v\f\r \u00a0\u1680" + "".join(chr(code) for code in range(0x2000, 0x200B)) + "\u2028\u2029\u202f\u205f\u3000\ufeff"
        service = AiService(self.db, self.provider, {
            "AI_DAILY_LIMIT": "1000", "AI_GLOBAL_DAILY_LIMIT": "1000", "AI_IP_PER_MINUTE": "100",
        }, now=lambda: self.now)
        cases = [(char, True) for char in whitespace] + [("\u0085", False), ("\u001c", False)]
        for index, (char, trimmed) in enumerate(cases):
            with self.subTest(char=ascii(char)):
                request_id = REQUEST_ID + str(index)
                wrapped = char + "番茄" + char
                before = self.provider.calls
                service.parse(TOKEN, request_id, wrapped, "127.0.0.1")
                plain_id = request_id if trimmed else request_id + "x"
                service.parse(TOKEN, plain_id, "番茄", "127.0.0.1")
                self.assertEqual(self.provider.calls - before, 1 if trimmed else 2)
                with closing(sqlite3.connect(self.db)) as db:
                    request_hash = db.execute("SELECT request_hash FROM ai_parse_requests WHERE request_id=?", (request_id,)).fetchone()[0]
                self.assertEqual(request_hash, hashlib.sha256(("番茄" if trimmed else wrapped).encode()).hexdigest())

    def test_conflicting_retry_is_rejected(self):
        self.parse()
        self.assert_problem("AI_REQUEST_CONFLICT", lambda: self.parse(text="牛肉"))
        self.assertEqual(self.provider.calls, 1)

    def test_daily_limit_is_durable_and_cached(self):
        self.parse()
        self.parse(request_id=REQUEST_ID[:-1] + "1", text="鸡蛋")
        limited_id = REQUEST_ID[:-1] + "2"
        error = self.assert_problem("AI_DAILY_LIMIT", lambda: self.parse(request_id=limited_id))
        self.assertEqual(error.retryAfter, 43200)
        self.assertEqual(getattr(error, "Retry-After"), "43200")
        usage = self.rows("ai_usage_daily")
        failed = next(row for row in self.rows("ai_parse_requests") if row[1] == limited_id)
        self.assertEqual(failed[3], "failed")
        self.assertEqual(json.loads(failed[4]), {"errorCode": "AI_DAILY_LIMIT"})
        with closing(sqlite3.connect(self.db)) as db:
            db.executescript("""
                CREATE TRIGGER reject_usage_insert BEFORE INSERT ON ai_usage_daily
                BEGIN SELECT RAISE(ABORT, 'unexpected quota insert'); END;
                CREATE TRIGGER reject_usage_update BEFORE UPDATE ON ai_usage_daily
                BEGIN SELECT RAISE(ABORT, 'unexpected quota update'); END;
            """)
        restarted = AiService(self.db, self.provider, {"AI_IP_PER_MINUTE": "5"}, now=lambda: self.now)
        retry = self.assert_problem("AI_DAILY_LIMIT", lambda: restarted.parse(TOKEN, limited_id, "番茄鸡蛋", "127.0.0.1"))
        self.assertEqual(retry.retryAfter, 43200)
        self.assertEqual(self.provider.calls, 2)
        self.assertEqual(self.rows("ai_usage_daily"), usage)
        self.assertEqual(next(row for row in self.rows("ai_parse_requests") if row[1] == limited_id), failed)

    def test_provider_failure_refunds_and_new_request_can_succeed(self):
        self.provider.failure = RuntimeError("api-key secret")
        error = self.assert_problem("AI_PROVIDER_ERROR", self.parse)
        self.assertNotIn("secret", str(error))
        self.assertTrue(all(value == 0 for value in self.used().values()))
        self.provider.failure = None
        result = self.parse(request_id=REQUEST_ID[:-1] + "1")
        self.assertEqual(result["usage"]["remaining"], 1)
        self.assertTrue(all(value == 1 for value in self.used().values()))

    def test_timeout_refunds_and_invalid_output_does_not(self):
        self.provider.failure = Problem("secret", 504, "AI_TIMEOUT")
        self.assert_problem("AI_TIMEOUT", self.parse)
        self.assertTrue(all(value == 0 for value in self.used().values()))
        self.provider.failure = None
        self.service = AiService(self.db, type("Bad", (), {
            "configured": True, "enabled": True, "parse": lambda self, text, session_id=None: provider_result({**OUTPUT, "summary": "raw prose"}),
        })(), {"AI_IP_PER_MINUTE": "5"}, now=lambda: self.now)
        self.assert_problem("AI_INVALID_RESPONSE", lambda: self.parse(request_id=REQUEST_ID[:-1] + "1"))
        self.assertTrue(all(value == 1 for value in self.used().values()))
        self.assert_problem("AI_INVALID_RESPONSE", lambda: self.parse(request_id=REQUEST_ID[:-1] + "1"))

    def test_global_limit_compensates_device_claim(self):
        self.service = AiService(self.db, self.provider, {"AI_GLOBAL_DAILY_LIMIT": "1"}, now=lambda: self.now)
        self.parse()
        other = AiService(self.db, self.provider, {"AI_GLOBAL_DAILY_LIMIT": "1"}, now=lambda: self.now)
        error = self.assert_problem("AI_DAILY_LIMIT", lambda: other.parse("b" * 64, REQUEST_ID, "鸡蛋", "127.0.0.2"))
        self.assertEqual(error.retryAfter, 43200)
        self.assertEqual(self.used().get(hashlib.sha256(b"b" * 64).hexdigest(), 0), 0)
        self.assertEqual(self.used()["__global__"], 1)
        other_subject = hashlib.sha256(b"b" * 64).hexdigest()
        failed = next(row for row in self.rows("ai_parse_requests") if row[0] == other_subject)
        self.assertEqual(failed[3], "failed")
        self.assertEqual(json.loads(failed[4]), {"errorCode": "AI_DAILY_LIMIT"})
        usage = self.rows("ai_usage_daily")
        with closing(sqlite3.connect(self.db)) as db:
            db.executescript("""
                CREATE TRIGGER reject_retry_global BEFORE INSERT ON ai_usage_daily
                WHEN NEW.subject_hash='__global__'
                BEGIN SELECT RAISE(ABORT, 'unexpected global quota claim'); END;
            """)
        retry = self.assert_problem("AI_DAILY_LIMIT", lambda: other.parse("b" * 64, REQUEST_ID, "鸡蛋", "127.0.0.2"))
        self.assertEqual(retry.retryAfter, 43200)
        self.assertEqual(self.rows("ai_usage_daily"), usage)
        self.assertEqual(next(row for row in self.rows("ai_parse_requests") if row[0] == other_subject), failed)

    def test_global_claim_error_rolls_back_without_speculative_refund(self):
        with closing(sqlite3.connect(self.db)) as db:
            db.execute("CREATE TRIGGER fail_global BEFORE INSERT ON ai_usage_daily WHEN NEW.subject_hash='__global__' BEGIN SELECT RAISE(ABORT, 'secret'); END")
            db.commit()
        self.assert_problem("AI_PROVIDER_ERROR", self.parse)
        self.assertTrue(all(value == 0 for value in self.used().values()))
        self.assertEqual(self.rows("ai_parse_requests"), [])
        self.assertEqual(self.provider.calls, 0)

    def test_ip_window_and_shanghai_quota_date(self):
        self.service = AiService(self.db, self.provider, {"AI_IP_PER_MINUTE": "1"}, now=lambda: self.now)
        self.parse()
        error = self.assert_problem("AI_RATE_LIMITED", lambda: self.parse(request_id=REQUEST_ID[:-1] + "1"))
        self.assertEqual(error.retryAfter, 60)
        self.assertEqual(getattr(error, "Retry-After"), "60")
        self.advance(MINUTE)
        self.advance(16 * 60 * MINUTE)
        self.parse(request_id=REQUEST_ID[:-1] + "1", text="鸡蛋")
        with closing(sqlite3.connect(self.db)) as db:
            dates = [row[0] for row in db.execute("SELECT usage_date FROM ai_usage_daily WHERE subject_hash != '__global__'")]
        self.assertEqual(sorted(dates), ["2026-11-28", "2026-11-29"])

    def test_invalid_inputs_persist_nothing(self):
        for token in ["a" * 39, "a" * 129, "bad token", None]:
            self.assert_problem("INVALID_TOKEN", lambda: self.parse(token=token))
        for request_id, text in [(REQUEST_ID, " "), ("short", "番茄"), (REQUEST_ID, "a" * 201), (REQUEST_ID + " x", "番茄")]:
            self.assert_problem("INVALID_REQUEST", lambda: self.parse(request_id=request_id, text=text))
        self.provider.enabled = False
        self.assert_problem("AI_DISABLED", self.parse)
        self.provider.enabled = True
        self.provider.configured = False
        self.assert_problem("AI_NOT_CONFIGURED", self.parse)
        self.assertEqual(self.rows("ai_parse_requests"), [])
        self.assertEqual(self.rows("ai_usage_daily"), [])
        self.assertEqual(self.provider.calls, 0)

    def test_invalid_request_boundaries_make_no_provider_call_and_persist_nothing(self):
        invalid = [
            ("blank text", REQUEST_ID, " \t\n "),
            ("201 code points", REQUEST_ID, "🍅" * 201),
            ("unpaired high surrogate", REQUEST_ID, "\ud800"),
            ("unpaired low surrogate", REQUEST_ID, "\udc00"),
            ("15-character requestId", "a" * 15, "番茄"),
            ("129-character requestId", "a" * 129, "番茄"),
            ("requestId ending in newline", REQUEST_ID + "\n", "番茄"),
            *((f"requestId containing {char}", REQUEST_ID[:-1] + char, "番茄") for char in "+/="),
        ]
        for name, request_id, text in invalid:
            with self.subTest(boundary=name):
                self.assert_problem("INVALID_REQUEST", lambda: self.parse(request_id=request_id, text=text))
                self.assertEqual(self.provider.calls, 0)
                self.assertEqual(self.rows("ai_parse_requests"), [])
                self.assertEqual(self.rows("ai_usage_daily"), [])

    def test_valid_codepoint_and_request_id_boundaries_reach_provider(self):
        for name, request_id, text in [
            ("1 code point and 16-character requestId", "a" * 16, "🍅"),
            ("200 code points and 128-character requestId", "a" * 128, "🍅" * 200),
        ]:
            with self.subTest(boundary=name):
                before = self.provider.calls
                result = self.parse(request_id=request_id, text=text)
                self.assertEqual(result["requestId"], request_id)
                self.assertEqual(self.provider.calls, before + 1)
                self.assertEqual(self.provider.texts[-1], text)

    def test_ai_disabled_blocks_new_and_cached_parses_without_provider_calls(self):
        self.parse()
        before = (self.rows("ai_parse_requests"), self.rows("ai_usage_daily"))
        self.provider.enabled = False
        self.assert_problem("AI_DISABLED", self.parse)
        self.assertEqual(self.provider.calls, 1)
        self.assertEqual((self.rows("ai_parse_requests"), self.rows("ai_usage_daily")), before)

    def test_lease_takeover_and_expired_cache(self):
        entered, release = threading.Event(), threading.Event()
        original = self.provider.parse

        def blocked(text, session_id=None):
            entered.set()
            release.wait(5)
            return original(text, session_id)

        self.provider.parse = blocked
        with ThreadPoolExecutor(max_workers=1) as pool:
            first = pool.submit(self.parse)
            self.assertTrue(entered.wait(5))
            self.assert_problem("AI_REQUEST_IN_PROGRESS", self.parse)
            self.advance(2 * MINUTE + 1)
            with ThreadPoolExecutor(max_workers=1) as second:
                takeover = second.submit(self.parse)
                time.sleep(0.05)
                release.set()
                first.result(5)
                takeover.result(5)
        self.assertEqual(self.rows("ai_parse_requests")[0][3], "complete")
        self.assertEqual(self.used()[hashlib.sha256(TOKEN.encode()).hexdigest()], 2)
        self.provider.parse = original
        calls = self.provider.calls
        self.advance(DAY + 1)
        self.parse()
        self.assertEqual(self.provider.calls, calls + 1)

    def test_concurrent_claims_respect_device_and_global_limits(self):
        self.service = AiService(self.db, self.provider, {"AI_DAILY_LIMIT": "2", "AI_GLOBAL_DAILY_LIMIT": "3", "AI_IP_PER_MINUTE": "50"}, now=lambda: self.now)
        with ThreadPoolExecutor(max_workers=8) as pool:
            results = list(pool.map(lambda i: self._parse_result(TOKEN, REQUEST_ID[:-1] + format(i, "X")), range(8)))
        self.assertEqual(sum(result == "ok" for result in results), 2)
        self.assertTrue(all(result in ("ok", "AI_DAILY_LIMIT") for result in results))
        self.assertEqual(self.used()["__global__"], 2)

    def _parse_result(self, token, request_id):
        try:
            self.service.parse(token, request_id, "番茄", "127.0.0.1")
            return "ok"
        except Problem as error:
            return error.code

    def test_no_raw_text_token_ip_or_provider_content_persists(self):
        self.parse(text="番茄鸡蛋 test-secret")
        with closing(sqlite3.connect(self.db)) as db:
            serialized = json.dumps([row for table in ("ai_parse_requests", "ai_usage_daily") for row in db.execute(f"SELECT * FROM {table}")], default=str)
        for value in ["番茄鸡蛋", "test-secret", TOKEN, "127.0.0.1", "prompt"]:
            self.assertNotIn(value, serialized)
        self.assertRegex(self.rows("ai_parse_requests")[0][0], r"^[a-f0-9]{64}$")
        self.assertRegex(self.rows("ai_parse_requests")[0][2], r"^[a-f0-9]{64}$")
        self.assertNotIn("番茄", json.dumps(self.logs, ensure_ascii=False))

    def test_provider_error_log_and_sqlite_never_expose_request_data_or_secrets(self):
        self.provider.failure = RuntimeError(" ".join([
            "raw-provider-body-secret", "番茄鸡蛋 private-request", TOKEN, "127.0.0.1",
            "https://url-user:url-password@provider.example/v1",
        ]))
        error = self.assert_problem("AI_PROVIDER_ERROR", lambda: self.parse(text="番茄鸡蛋 private-request"))
        self.assertEqual(self.logs, [])
        surfaces = [str(error), repr(error), json.dumps(self.logs), json.dumps(self.rows("ai_parse_requests")), json.dumps(self.rows("ai_usage_daily"))]
        for value in ["private-request", "raw-provider-body-secret", "url-user", "url-password", TOKEN, "127.0.0.1"]:
            for surface in surfaces:
                self.assertNotIn(value, surface)
        self.assertEqual(json.loads(self.rows("ai_parse_requests")[0][4]), {"errorCode": "AI_PROVIDER_ERROR"})

    def test_cleanup_removes_expired_rows(self):
        self.parse()
        self.advance(31 * DAY)
        self.service.cleanup()
        self.assertEqual(self.rows("ai_parse_requests"), [])
        self.assertEqual(self.rows("ai_usage_daily"), [])

    def test_all_shared_contract_vectors(self):
        for vector in VECTORS:
            with self.subTest(vector=vector["name"]):
                provider = type("VectorProvider", (), {
                    "configured": True, "enabled": True,
                    "parse": lambda self, text, session_id=None, output=vector["modelOutput"]: provider_result(output),
                })()
                service = AiService(Path(self.tmp.name) / (vector["name"] + ".sqlite"), provider, {})
                if vector["expectedCode"]:
                    with self.assertRaises(Problem) as raised:
                        service.parse(TOKEN, vector["request"]["requestId"], vector["request"]["text"], "127.0.0.1")
                    self.assertEqual(raised.exception.code, vector["expectedCode"])
                else:
                    result = service.parse(TOKEN, vector["request"]["requestId"], vector["request"]["text"], "127.0.0.1")
                    self.assertEqual(result["preferences"], vector["expectedPreferences"])
                    self.assertEqual(result["unsupported"], vector["expectedUnsupported"])


class ContractTests(unittest.TestCase):
    def test_request_validation_and_summary(self):
        self.assertEqual(validateAiParseRequest({"requestId": REQUEST_ID, "text": " 番茄 "}), {"requestId": REQUEST_ID, "text": "番茄"})
        for value in [{"requestId": REQUEST_ID, "text": " "}, {"requestId": "short", "text": "番茄"}, {"requestId": REQUEST_ID, "text": "🍅" * 201}, {"requestId": REQUEST_ID, "text": "番茄", "extra": 1}]:
            with self.assertRaises(Problem) as raised:
                validateAiParseRequest(value)
            self.assertEqual(raised.exception.code, "INVALID_REQUEST")
        self.assertEqual(buildAiSummary({**OUTPUT, "unsupported": []}), "番茄、鸡蛋；清淡；不吃牛肉")
        self.assertEqual(buildAiSummary({"ingredientIds": [], "avoidIngredientIds": [], "staple": "any", "flavor": "any"}), "暂无具体偏好")

    def test_request_trim_uses_exact_ecmascript_whitespace_set(self):
        whitespace = "\t\n\v\f\r \u00a0\u1680" + "".join(chr(code) for code in range(0x2000, 0x200B)) + "\u2028\u2029\u202f\u205f\u3000\ufeff"
        for char in whitespace:
            with self.subTest(char=ascii(char)):
                self.assertEqual(validateAiParseRequest({"requestId": REQUEST_ID, "text": char + "番茄" + char})["text"], "番茄")
                with self.assertRaises(Problem) as raised:
                    validateAiParseRequest({"requestId": REQUEST_ID, "text": char})
                self.assertEqual(raised.exception.code, "INVALID_REQUEST")
        for char in "\u0085\u001c":
            with self.subTest(char=ascii(char)):
                self.assertEqual(validateAiParseRequest({"requestId": REQUEST_ID, "text": char + "番茄" + char})["text"], char + "番茄" + char)

    def test_model_output_vectors_and_exact_enums(self):
        for vector in VECTORS:
            with self.subTest(vector=vector["name"]):
                try:
                    result = validateAiModelOutput(vector["modelOutput"])
                except Problem as error:
                    self.assertEqual(error.code, vector["expectedCode"])
                else:
                    self.assertNotEqual(vector["expectedCode"], "AI_INVALID_RESPONSE")
                    self.assertEqual({key: result[key] for key in OUTPUT}, vector["expectedPreferences"])
                    self.assertEqual(result["unsupported"], vector["expectedUnsupported"])


class Response:
    def __init__(self, body, status=200):
        self.body = body
        self.status = status

    def read(self, size=-1):
        return self.body if isinstance(self.body, bytes) else json.dumps(self.body).encode()

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


class ProviderTests(unittest.TestCase):
    env = {"AI_ENABLED": "1", "AI_API_KEY": "test-secret", "AI_BASE_URL": "https://provider.example/v1", "AI_MODEL": "test-model"}

    def test_request_shape_and_safe_config(self):
        seen = {}

        def open_url(request, timeout):
            seen.update(url=request.full_url, timeout=timeout, headers=dict(request.header_items()), body=json.loads(request.data))
            return Response({"choices": [{"message": {"content": json.dumps({**OUTPUT, "unsupported": []})}}], "usage": {"total_tokens": 42}})

        provider = AiProvider(self.env, open_url)
        result = provider.parse("番茄")
        self.assertEqual(seen["url"], "https://provider.example/v1/chat/completions")
        self.assertEqual(seen["timeout"], 8)
        self.assertEqual(seen["headers"]["Authorization"], "Bearer test-secret")
        self.assertEqual(set(seen["body"]), {"model", "temperature", "max_tokens", "response_format", "messages"})
        self.assertEqual(seen["body"]["messages"][1], {"role": "user", "content": json.dumps({"text": "番茄"}, ensure_ascii=False, separators=(",", ":"))})
        self.assertEqual(json.loads(seen["body"]["messages"][1]["content"]), {"text": "番茄"})
        for page_data in [TOKEN, "127.0.0.1", "device-token", "page-state"]:
            self.assertNotIn(page_data, json.dumps(seen["body"]))
        self.assertEqual(seen["body"]["temperature"], 0)
        self.assertEqual(result["usage"], {"totalTokens": 42})
        for url in ["http://provider.example/v1", "https://key@provider.example/v1", "https://provider.example/v1?x=1", "ftp://provider.example", "not a URL"]:
            with self.assertRaises(Problem) as raised:
                AiProvider({**self.env, "AI_BASE_URL": url}, open_url)
            self.assertEqual(raised.exception.code, "AI_NOT_CONFIGURED")
        for url in ["http://localhost:8787/v1", "http://127.0.0.1:8787/v1", "http://[::1]:8787/v1"]:
            self.assertTrue(AiProvider({**self.env, "AI_BASE_URL": url}, open_url).configured)

    def test_opencode_session_header_uses_request_id(self):
        seen = {}

        def open_url(request, timeout):
            seen["headers"] = dict(request.header_items())
            return Response({"choices": [{"message": {"content": json.dumps({**OUTPUT, "unsupported": []})}}]})

        provider = AiProvider({**self.env, "AI_BASE_URL": "https://opencode.ai/zen/go/v1"}, open_url)
        provider.parse("番茄", REQUEST_ID)
        self.assertEqual(seen["headers"]["X-opencode-session"], REQUEST_ID)

    def test_provider_errors_are_sanitized_and_refundable_errors_preserved(self):
        for failure, code in [(socket.timeout("secret"), "AI_TIMEOUT"), (OSError("secret"), "AI_PROVIDER_ERROR")]:
            with self.assertRaises(Problem) as raised:
                AiProvider(self.env, lambda request, timeout: (_ for _ in ()).throw(failure)).parse("番茄")
            self.assertEqual(raised.exception.code, code)
            self.assertNotIn("secret", str(raised.exception))
        for body, status, code in [(b"secret upstream", 500, "AI_PROVIDER_ERROR"), (b"not json", 200, "AI_INVALID_RESPONSE"), ({"choices": []}, 200, "AI_INVALID_RESPONSE")]:
            with self.assertRaises(Problem) as raised:
                AiProvider(self.env, lambda request, timeout: Response(body, status)).parse("番茄")
            self.assertEqual(raised.exception.code, code)
            self.assertNotIn("secret", str(raised.exception))

    def test_disabled_and_invalid_limits(self):
        self.assertFalse(AiProvider({}).enabled)
        self.assertFalse(AiProvider({}).configured)
        for key, value in [("AI_DAILY_LIMIT", "0"), ("AI_IP_PER_MINUTE", "x"), ("AI_MAX_TOKENS", "1.5")]:
            with self.assertRaises(Problem) as raised:
                AiProvider({**self.env, key: value})
            self.assertEqual(raised.exception.code, "AI_NOT_CONFIGURED")


class HttpAiTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.provider = FakeProvider()
        self.ai = AiService(Path(self.tmp.name) / "ai.sqlite", self.provider, {})
        self.server = make_server(RoomService(Path(self.tmp.name) / "rooms.sqlite", []), host="127.0.0.1", port=0, ai=self.ai)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.port = self.server.server_address[1]

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(5)
        self.tmp.cleanup()

    def request(self, payload=None, raw=None, headers=None):
        body = raw if raw is not None else json.dumps(payload, ensure_ascii=False).encode()
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        connection.request("POST", "/api/ai/preferences/parse", body=body, headers={"Content-Type": "application/json", **(headers or {})})
        response = connection.getresponse()
        data = json.loads(response.read())
        result = response.status, data, dict(response.getheaders())
        connection.close()
        return result

    def test_missing_and_invalid_token_precede_malformed_json(self):
        for headers in [{"x-community-token": "b" * 64}, {"Authorization": "Bearer " + "b" * 39}]:
            status, data, _ = self.request(raw=b"{broken", headers=headers)
            self.assertEqual((status, data["code"]), (401, "INVALID_TOKEN"))
        status, data, _ = self.request(raw=b"{broken", headers={"x-device-token": TOKEN})
        self.assertEqual((status, data["code"]), (400, "INVALID_REQUEST"))
        self.assertEqual(self.provider.calls, 0)
        with closing(sqlite3.connect(self.ai.database)) as db:
            for table in ("ai_parse_requests", "ai_usage_daily"):
                self.assertEqual(db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0], 0)

    def test_invalid_request_boundaries_http_make_no_provider_call_and_persist_nothing(self):
        invalid = [
            (REQUEST_ID, " \t\n "), (REQUEST_ID, "🍅" * 201),
            ("a" * 15, "番茄"), ("a" * 129, "番茄"), (REQUEST_ID + "\n", "番茄"),
            *((REQUEST_ID[:-1] + char, "番茄") for char in "+/="),
        ]
        for request_id, text in invalid:
            with self.subTest(request_id=request_id, code_points=len(text)):
                status, data, _ = self.request({"requestId": request_id, "text": text}, headers={"x-device-token": TOKEN})
                self.assertEqual((status, data["code"]), (400, "INVALID_REQUEST"))
                self.assertEqual(self.provider.calls, 0)
                with closing(sqlite3.connect(self.ai.database)) as db:
                    for table in ("ai_parse_requests", "ai_usage_daily"):
                        self.assertEqual(db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0], 0)

    def test_unpaired_surrogate_http_returns_invalid_request_without_provider_or_persistence(self):
        raw = ('{"requestId":"' + REQUEST_ID + '","text":"\\ud800"}').encode("ascii")
        status, data, _ = self.request(raw=raw, headers={"x-device-token": TOKEN})
        self.assertEqual((status, data["code"]), (400, "INVALID_REQUEST"))
        self.assertEqual(self.provider.calls, 0)
        with closing(sqlite3.connect(self.ai.database)) as db:
            for table in ("ai_parse_requests", "ai_usage_daily"):
                self.assertEqual(db.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0], 0)

    def test_valid_codepoint_and_request_id_boundaries_http_reach_provider(self):
        for request_id, text in [("a" * 16, "🍅"), ("a" * 128, "🍅" * 200)]:
            with self.subTest(code_points=len(text), request_id_length=len(request_id)):
                before = self.provider.calls
                status, data, _ = self.request({"requestId": request_id, "text": text}, headers={"x-device-token": TOKEN})
                self.assertEqual(status, 200)
                self.assertEqual(data["requestId"], request_id)
                self.assertEqual(set(data["preferences"]), set(OUTPUT))
                self.assertEqual(self.provider.calls, before + 1)
                self.assertEqual(self.provider.texts[-1], text)
                self.assertNotIn(text, json.dumps(data, ensure_ascii=False))

    def test_global_ai_disabled_blocks_cached_http_response_and_provider(self):
        payload = {"requestId": REQUEST_ID, "text": "番茄鸡蛋"}
        self.assertEqual(self.request(payload, headers={"x-device-token": TOKEN})[0], 200)
        calls = []

        def unexpected_provider_call(*args, **kwargs):
            calls.append((args, kwargs))
            self.fail("disabled provider must not be called")

        self.ai.provider = AiProvider({**ProviderTests.env, "AI_ENABLED": "0"}, unexpected_provider_call)
        status, data, _ = self.request(payload, headers={"x-device-token": TOKEN})
        self.assertEqual((status, data["code"]), (503, "AI_DISABLED"))
        self.assertEqual(calls, [])
        self.assertEqual(self.provider.calls, 1)

    def test_validation_errors_and_retry_after(self):
        headers = {"x-device-token": TOKEN}
        for raw in [b"[]", b"null", b"{broken", b"x" * 4097]:
            status, data, _ = self.request(raw=raw, headers=headers)
            self.assertEqual((status, data["code"]), (400, "INVALID_REQUEST"))
        for i in range(6):
            self.request({"requestId": REQUEST_ID[:-1] + str(i), "text": "番茄"}, headers=headers)
        status, data, response_headers = self.request({"requestId": REQUEST_ID[:-1] + "6", "text": "番茄"}, headers=headers)
        self.assertEqual((status, data["code"]), (429, "AI_RATE_LIMITED"))
        self.assertTrue(response_headers["Retry-After"].isdigit())

    def test_bearer_fallback_and_cached_http_response(self):
        payload = {"requestId": REQUEST_ID, "text": " 番茄鸡蛋 "}
        first = self.request(payload, headers={"Authorization": "Bearer " + TOKEN, "x-community-token": "b" * 64})
        second = self.request(payload, headers={"x-device-token": TOKEN})
        self.assertEqual(first[0], 200)
        self.assertEqual(first[1], second[1])
        self.assertEqual(self.provider.calls, 1)
        self.assertEqual(second[1]["ok"], True)
        self.assertEqual(second[1]["requestId"], REQUEST_ID)

    def test_keep_alive_malformed_request_does_not_echo_previous_request_id(self):
        handler = self.server.RequestHandlerClass
        original_protocol = handler.protocol_version
        handler.protocol_version = "HTTP/1.1"
        self.addCleanup(setattr, handler, "protocol_version", original_protocol)
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        self.addCleanup(connection.close)
        payload = json.dumps({"requestId": REQUEST_ID, "text": "番茄"}).encode()
        connection.request("POST", "/api/ai/preferences/parse", body=payload, headers={"Content-Type": "application/json", "x-device-token": TOKEN})
        response = connection.getresponse()
        first = json.loads(response.read())
        self.assertEqual((response.status, first["requestId"]), (200, REQUEST_ID))
        first_socket = connection.sock
        self.assertIsNotNone(first_socket)
        connection.request("POST", "/api/ai/preferences/parse", body=b"{broken", headers={"Content-Type": "application/json", "x-device-token": TOKEN})
        response = connection.getresponse()
        second = json.loads(response.read())
        self.assertIs(connection.sock, first_socket)
        self.assertEqual((response.status, second["code"]), (400, "INVALID_REQUEST"))
        self.assertNotIn("requestId", second)

    def test_provider_failure_http_refunds_and_never_leaks_secrets(self):
        secrets = ["raw-provider-body-secret", "private-request", "url-user", "url-password", TOKEN, "127.0.0.1"]
        self.provider.failure = RuntimeError(" ".join(secrets + ["https://url-user:url-password@provider.example/v1"]))
        logs = []
        handler = self.server.RequestHandlerClass
        with patch.object(handler, "log_message", lambda *args: logs.append(args)):
            status, data, _ = self.request({"requestId": REQUEST_ID, "text": "番茄 private-request"}, headers={"x-device-token": TOKEN})
        self.assertEqual((status, data["code"]), (502, "AI_PROVIDER_ERROR"))
        self.assertTrue(logs)
        with closing(sqlite3.connect(Path(self.tmp.name) / "ai.sqlite")) as db:
            surfaces = [json.dumps(data, ensure_ascii=False), json.dumps(logs, ensure_ascii=False, default=str),
                        json.dumps(db.execute("SELECT * FROM ai_parse_requests").fetchall(), ensure_ascii=False),
                        json.dumps(db.execute("SELECT * FROM ai_usage_daily").fetchall(), ensure_ascii=False)]
            self.assertEqual([row[0] for row in db.execute("SELECT used FROM ai_usage_daily")], [0, 0])
        for secret in secrets:
            for surface in surfaces:
                self.assertNotIn(secret, surface)

    def test_disabled_and_unconfigured_http_codes(self):
        self.ai.provider.enabled = False
        for payload in [{"requestId": REQUEST_ID, "text": "番茄"}, b'{"requestId":"01JAZ8M6V8Q2W7E9N4R5T6Y8H0","text":"x"}']:
            status, data, _ = self.request(raw=payload, headers={"x-device-token": TOKEN}) if isinstance(payload, bytes) else self.request(payload, headers={"x-device-token": TOKEN})
            self.assertEqual((status, data["code"]), (503, "AI_DISABLED"))
        self.ai.provider.enabled = True
        self.ai.provider.configured = False
        status, data, _ = self.request({"requestId": REQUEST_ID, "text": "番茄"}, headers={"x-device-token": TOKEN})
        self.assertEqual((status, data["code"]), (503, "AI_NOT_CONFIGURED"))

    def test_options_allows_device_header_and_ai_absent_keeps_old_routes(self):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        connection.request("OPTIONS", "/api/ai/preferences/parse")
        response = connection.getresponse()
        self.assertIn("X-Device-Token", response.getheader("Access-Control-Allow-Headers"))
        response.read()
        connection.close()
        other = make_server(RoomService(Path(self.tmp.name) / "other-rooms.sqlite", []), host="127.0.0.1", port=0)
        other_thread = threading.Thread(target=other.serve_forever, daemon=True)
        other_thread.start()
        try:
            connection = http.client.HTTPConnection("127.0.0.1", other.server_address[1], timeout=5)
            connection.request("POST", "/api/ai/preferences/parse", body=b"bad")
            response = connection.getresponse()
            data = json.loads(response.read())
            self.assertEqual((response.status, data["code"]), (503, "AI_NOT_CONFIGURED"))
            connection.request("GET", "/api/health")
            response = connection.getresponse()
            self.assertEqual((response.status, json.loads(response.read())["status"]), (200, "ok"))
            connection.close()
        finally:
            other.shutdown()
            other.server_close()
            other_thread.join(5)

    def test_invalid_ai_configuration_does_not_prevent_startup_or_old_routes(self):
        ready = threading.Event()
        servers, failures = [], []
        real_make_server = make_server

        def capture_server(*args, **kwargs):
            server = real_make_server(*args, **kwargs)
            servers.append(server)
            real_serve = server.serve_forever

            def serve():
                ready.set()
                real_serve()

            server.serve_forever = serve
            return server

        def start():
            try:
                with patch("sys.argv", ["main.py", "--host", "127.0.0.1", "--port", "0", "--db", str(Path(self.tmp.name) / "startup.sqlite")]), \
                     patch.dict("os.environ", {
                         "AI_DAILY_LIMIT": "invalid-secret-value",
                         "COMMUNITY_DB": str(Path(self.tmp.name) / "community.sqlite"),
                         "UPLOADS_DIR": str(Path(self.tmp.name) / "uploads"),
                     }), \
                     patch("server.main.make_server", side_effect=capture_server):
                    main()
            except Exception as error:
                failures.append(error)

        output = io.StringIO()
        thread = threading.Thread(target=start, daemon=True)
        with redirect_stdout(output):
            thread.start()
            self.assertTrue(ready.wait(5), failures)
            connection = http.client.HTTPConnection("127.0.0.1", servers[0].server_address[1], timeout=5)
            try:
                for path in ("/api/health", "/api/restaurants"):
                    connection.request("GET", path)
                    response = connection.getresponse()
                    self.assertEqual(response.status, 200)
                    json.loads(response.read())
                connection.request("POST", "/api/ai/preferences/parse", body=b"bad")
                response = connection.getresponse()
                self.assertEqual((response.status, json.loads(response.read())["code"]), (503, "AI_NOT_CONFIGURED"))
            finally:
                connection.close()
                servers[0].shutdown()
                thread.join(5)
        self.assertFalse(thread.is_alive())
        self.assertEqual(failures, [])
        self.assertIn("AI 偏好解析初始化失败，已停用；其他服务继续运行。", output.getvalue())
        self.assertNotIn("invalid-secret-value", output.getvalue())
        self.assertNotIn("AI_NOT_CONFIGURED", output.getvalue())


if __name__ == "__main__":
    unittest.main()
