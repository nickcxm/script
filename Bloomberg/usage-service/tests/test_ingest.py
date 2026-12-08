import json
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from server import Ledger
from translation import Config, Translator
from test_translation import FakeApple, article


class StockIngestQueueTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.ledger = Ledger(Path(self.tmp.name) / 'usage.sqlite3')
        self.config = Config(Path(self.tmp.name) / 'config.json')
        self.config.update({
            'provider': 'apple',
            'stock_ingest_url': 'http://127.0.0.1:8888/api/articles/ingest',
            'stock_ingest_token': 'secret-ingest-token',
        })

    def tearDown(self):
        self.tmp.cleanup()

    def test_translate_succeeds_even_when_stock_is_down_and_retries_when_up(self):
        attempts = []
        fail_mode = {'fail': True}

        def sender(url, token, payload):
            attempts.append((url, token, payload))
            if fail_mode['fail']:
                raise RuntimeError('connection_refused')

        translator = Translator(self.ledger, self.config, FakeApple(), ingest_sender=sender)
        try:
            # 即使 Stock 不可达，翻译结果依然正常返回
            res = translator.translate(article())
            self.assertTrue(res['complete'])
            self.assertEqual(translator.ingest_queue.status()['pending'], 1)

            # 首次派发失败后，进入退避重试状态
            translator.ingest_queue.process_once()
            self.assertEqual(len(attempts), 1)
            self.assertEqual(translator.ingest_queue.status()['pending'], 1)
            with self.ledger.connect() as db:
                row = db.execute('SELECT attempt_count, next_retry_at FROM ingest_queue').fetchone()
                self.assertEqual(row['attempt_count'], 1)
                self.assertGreater(row['next_retry_at'], 0)
                # 模拟退避时间到达且 Stock 恢复
                db.execute('UPDATE ingest_queue SET next_retry_at=0')

            fail_mode['fail'] = False
            translator.ingest_queue.process_once()
            self.assertEqual(len(attempts), 2)
            self.assertEqual(attempts[1][0], 'http://127.0.0.1:8888/api/articles/ingest')
            self.assertEqual(attempts[1][1], 'secret-ingest-token')
            self.assertEqual(attempts[1][2]['source'], 'bloomberg')
            self.assertEqual(attempts[1][2]['readingStatus'], 'opened')
            self.assertEqual(translator.ingest_queue.status()['sent'], 1)
            self.assertEqual(translator.ingest_queue.status()['pending'], 0)

            # 同一篇文章再次命中缓存，不会重复发送
            cached = translator.translate(article())
            self.assertTrue(cached['cacheHit'])
            translator.ingest_queue.process_once()
            self.assertEqual(len(attempts), 2)
        finally:
            translator.ingest_queue.stop()
            translator.google_pool.shutdown(wait=True)

    def test_config_hides_stock_ingest_token(self):
        public = self.config.public()
        self.assertTrue(public['stock_ingest_token_configured'])
        self.assertNotIn('secret-ingest-token', json.dumps(public))


if __name__ == '__main__':
    unittest.main()
