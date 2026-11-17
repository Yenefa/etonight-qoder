import copy
import json
import secrets
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from server.core import Problem, RoomService
from server.main import make_server

CATALOG = json.loads((Path(__file__).resolve().parents[2] / 'tests/fixtures/catalog.demo.json').read_text(encoding='utf-8'))


class MatchingTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = Path(self.tmp.name) / 'rooms.sqlite'
        self.catalog = copy.deepcopy(CATALOG)
        self.service = RoomService(self.db, self.catalog)
        self.host, self.guest, self.third = [secrets.token_urlsafe(32) for _ in range(3)]
        self.request_id = secrets.token_urlsafe(24)
        self.room = self.service.create(self.host, '同学 A', request_id=self.request_id)
        self.code = self.room['code']

    def tearDown(self):
        self.tmp.cleanup()

    def start(self, filters=None):
        self.service.join(self.code, self.guest, '同学 B')
        return self.service.start(self.code, self.host, 1, filters or {'deckSize': 6})

    def choose_all(self, token, vote, room=None):
        room = room or self.service.read(self.code, token)
        for index, r in enumerate(room['restaurants']):
            accepted = vote(index, r) if callable(vote) else vote
            result = self.service.choose(self.code, token, room['round'], r['id'], accepted)
        return result

    def assert_problem(self, code, fn):
        with self.assertRaises(Problem) as raised:
            fn()
        self.assertEqual(raised.exception.code, code)

    def test_room_creation_is_idempotent_after_lost_response(self):
        again = self.service.create(self.host, '同学 A', request_id=self.request_id)
        self.assertEqual(again['code'], self.code)

    def test_room_theme_is_shared_with_both_members_and_never_changes_matching(self):
        theme = {"recipeId": "tomato-egg-noodles", "name": "番茄鸡蛋面"}
        room = self.service.create(
            self.host, "同学 A", request_id=secrets.token_urlsafe(24), theme=theme
        )
        self.assertEqual(room["theme"], theme)
        code = room["code"]
        joined = self.service.join(code, self.guest, "同学 B")
        self.assertEqual(joined["theme"], theme)
        started = self.service.start(code, self.host, 1, {"deckSize": 6})
        self.assertEqual(started["theme"], theme)
        self.assertEqual(len(started["restaurants"]), 6)
        for bad in [
            {"recipeId": "BAD ID", "name": "番茄鸡蛋面"},
            {"recipeId": "tomato-egg-noodles", "name": ""},
            "theme",
        ]:
            with self.assertRaises(Problem) as raised:
                self.service.create(
                    self.host, "同学 A", request_id=secrets.token_urlsafe(24), theme=bad
                )
            self.assertEqual(raised.exception.code, "INVALID_REQUEST")

    def test_same_device_cannot_be_its_own_partner(self):
        again = self.service.join(self.code, self.host, '另一个名字')
        self.assertEqual(again['memberCount'], 1)
        self.assertIsNone(again['partner'])

    def test_start_requires_a_real_second_participant(self):
        self.assert_problem('NEED_PARTNER', lambda: self.service.start(self.code, self.host, 1))

    def test_two_concurrent_guests_compete_for_exactly_one_slot(self):
        def join(token):
            try:
                return self.service.join(self.code, token, '饭搭子')['memberCount']
            except Problem as e:
                return e.code
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(join, [self.guest, self.third]))
        self.assertCountEqual(results, [2, 'ROOM_FULL'])

    def test_guest_cannot_start_and_outsider_cannot_read(self):
        self.service.join(self.code, self.guest, 'B')
        self.assert_problem('HOST_ONLY', lambda: self.service.start(self.code, self.guest, 1))
        self.assert_problem('NOT_A_MEMBER', lambda: self.service.read(self.code, self.third))

    def test_votes_remain_private_until_both_are_done(self):
        room = self.start()
        host = self.choose_all(self.host, True, room)
        self.assertEqual(host['phase'], 'choosing')
        self.assertIsNone(host['result'])
        guest = self.service.read(self.code, self.guest)
        self.assertEqual(guest['partner']['submitted'], 6)
        self.assertNotIn('choices', guest['partner'])
        self.assertNotIn('likes', guest['partner'])
        self.assertEqual(guest['me']['choices'], {})
        self.assertIsNone(guest['result'])

    def test_intersection_uses_both_actual_vote_sets_and_one_stable_result(self):
        room = self.start()
        self.choose_all(self.host, lambda i, r: i in (0, 1, 3), room)
        final = self.choose_all(self.guest, lambda i, r: i in (1, 2, 3), room)
        expected = {room['restaurants'][i]['id'] for i in (1, 3)}
        self.assertEqual(set(final['result']['matches']), expected)
        self.assertIn(final['result']['chosen'], expected)
        self.assertEqual(final['result'], self.service.read(self.code, self.host)['result'])
        self.assertEqual(final['result'], self.service.read(self.code, self.guest)['result'])

    def test_no_common_choices_produces_empty_result(self):
        room = self.start()
        self.choose_all(self.host, lambda i, r: i % 2 == 0, room)
        final = self.choose_all(self.guest, lambda i, r: i % 2 != 0, room)
        self.assertEqual(final['phase'], 'complete')
        self.assertEqual(final['result'], {'matches': [], 'chosen': None})

    def test_repeated_votes_are_idempotent_but_cannot_change(self):
        room = self.start()
        rid = room['restaurants'][0]['id']
        one = self.service.choose(self.code, self.host, 1, rid, True)
        two = self.service.choose(self.code, self.host, 1, rid, True)
        self.assertEqual(one['revision'], two['revision'])
        self.assertEqual(two['me']['submitted'], 1)
        self.assert_problem('CHOICE_LOCKED', lambda: self.service.choose(self.code, self.host, 1, rid, False))

    def test_reject_out_of_order_unknown_and_non_boolean_choices(self):
        room = self.start()
        for rid in [room['restaurants'][1]['id'], 'unknown']:
            self.assert_problem('OUT_OF_ORDER', lambda: self.service.choose(self.code, self.host, 1, rid, True))
        for vote in [1, 0, 'true', None, [], {}]:
            with self.assertRaises(Problem):
                self.service.choose(self.code, self.host, 1, room['restaurants'][0]['id'], vote)

    def test_replay_requires_both_people_and_rejects_old_round_votes(self):
        room = self.start()
        self.choose_all(self.host, True, room)
        self.choose_all(self.guest, True, room)
        one = self.service.replay(self.code, self.host, 1)
        self.assertEqual(one['phase'], 'complete')
        self.assertTrue(one['me']['replayReady'])
        two = self.service.replay(self.code, self.guest, 1)
        self.assertEqual(two['phase'], 'waiting')
        self.assertEqual(two['round'], 2)
        self.assertEqual(two['me']['choices'], {})
        self.assert_problem('STALE_ROUND', lambda: self.service.choose(self.code, self.host, 1, room['restaurants'][0]['id'], True))
        next_round = self.service.start(self.code, self.host, 2, {'deckSize': 6})
        self.assertEqual(next_round['me']['submitted'], 0)
        self.assertIsNone(next_round['result'])

    def test_restart_restores_room_and_frozen_original_catalog(self):
        room = self.start()
        first = room['restaurants'][0]
        self.service.choose(self.code, self.host, 1, first['id'], True)
        edited = copy.deepcopy(CATALOG)
        for restaurant in edited:
            restaurant['name'] = '新名字'
            restaurant['price'] = 99
        reopened = RoomService(self.db, edited)
        restored = reopened.read(self.code, self.host)
        self.assertEqual(restored['restaurants'][0], first)
        self.assertEqual(restored['me']['submitted'], 1)

    def test_filters_choose_only_eligible_restaurants_and_reject_empty_deck(self):
        room = self.start({'maxPrice': 15, 'categories': ['面食'], 'region': '校园食堂', 'deckSize': 24})
        self.assertTrue(room['restaurants'])
        self.assertTrue(all(r['price'] <= 15 and r['category'] == '面食' and r['region'] == '校园食堂' for r in room['restaurants']))

    def test_empty_filter_is_actionable_and_does_not_start_room(self):
        self.service.join(self.code, self.guest, 'B')
        self.assert_problem('NO_CANDIDATES', lambda: self.service.start(self.code, self.host, 1, {'categories': ['火锅'], 'maxPrice': 5}))
        self.assertEqual(self.service.read(self.code, self.host)['phase'], 'waiting')

    def test_malformed_filters_are_rejected_without_server_errors(self):
        for filters in [{'maxPrice': True}, {'maxPrice': float('nan')}, {'deckSize': '6'}, {'region': []}, {'categories': [{}]}, {'categories': '面食'}, []]:
            with self.assertRaises(Problem):
                self.service.filters(filters)

    def test_leaving_closes_both_clients_and_blocks_new_joins(self):
        self.start()
        self.service.leave(self.code, self.host, 1)
        self.assertEqual(self.service.read(self.code, self.guest)['phase'], 'closed')
        self.assert_problem('CLOSED', lambda: self.service.join(self.code, self.third, 'C'))

    def test_expired_rooms_fail_closed(self):
        with self.service.connection() as db:
            db.execute('UPDATE rooms SET expires=0 WHERE code=?', (self.code,))
        self.assert_problem('EXPIRED', lambda: self.service.read(self.code, self.host))

    def test_concurrent_last_votes_have_a_single_authoritative_result(self):
        room = self.start()
        for token in (self.host, self.guest):
            for r in room['restaurants'][:-1]:
                self.service.choose(self.code, token, 1, r['id'], True)
        last = room['restaurants'][-1]['id']
        with ThreadPoolExecutor(max_workers=2) as pool:
            list(pool.map(lambda token: self.service.choose(self.code, token, 1, last, True), [self.host, self.guest]))
        a, b = self.service.read(self.code, self.host), self.service.read(self.code, self.guest)
        self.assertEqual(a['phase'], 'complete')
        self.assertEqual(a['result'], b['result'])
        self.assertEqual(len(a['result']['matches']), 6)


class HttpIntegrationTests(unittest.TestCase):
    def test_two_independent_http_clients_and_cors(self):
        with tempfile.TemporaryDirectory() as tmp:
            service = RoomService(Path(tmp) / 'rooms.sqlite', CATALOG)
            server = make_server(service, port=0)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                origin = f'http://127.0.0.1:{server.server_port}'
                a, b = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
                def call(path, token, body=None):
                    headers = {'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json', 'Origin': 'http://localhost'}
                    req = urllib.request.Request(origin + path, data=None if body is None else json.dumps(body).encode(), headers=headers)
                    with urllib.request.urlopen(req) as response:
                        self.assertEqual(response.headers['Access-Control-Allow-Origin'], 'http://localhost')
                        self.assertEqual(response.headers['Cache-Control'], 'no-store')
                        return json.load(response)
                room = call('/api/rooms', a, {'name':'A','requestId':secrets.token_urlsafe(24)})['room']
                base = '/api/rooms/' + room['code']
                self.assertEqual(call(base + '/join', b, {'name':'B'})['room']['memberCount'], 2)
                room = call(base + '/start', a, {'round':1,'filters':{'deckSize':6}})['room']
                expected = room['restaurants'][0]['id']
                for token in (a, b):
                    for i, r in enumerate(room['restaurants']):
                        final = call(base + '/choose', token, {'round':1,'restaurantId':r['id'],'vote':i == 0})['room']
                self.assertEqual(final['result'], {'matches':[expected],'chosen':expected})
                self.assertEqual(call(base, a)['room']['result'], call(base, b)['room']['result'])
            finally:
                server.shutdown(); server.server_close(); thread.join(timeout=2)


if __name__ == '__main__':
    unittest.main()
