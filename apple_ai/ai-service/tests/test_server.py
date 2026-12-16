import os
import sys
import tempfile
import unittest
from pathlib import Path

SERVICE_DIR = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SERVICE_DIR))


class ServerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["AI_DATA_DIR"] = self.tmp.name
        os.environ["AI_DB"] = str(Path(self.tmp.name) / "test.sqlite3")
        os.environ["AI_CONFIG"] = str(Path(self.tmp.name) / "config.json")
        import importlib
        import server
        self.srv = importlib.reload(server)
        self.srv.init_db()

    def tearDown(self):
        self.tmp.cleanup()

    def test_resolve_effective_unconfigured_vs_configured(self):
        cfg = self.srv.read_config()
        eff = self.srv.resolve_effective(cfg)
        self.assertFalse(eff["ok"])

        cfg["keys"]["grok"] = "xai-test-key"
        self.srv.write_config(cfg)
        eff2 = self.srv.resolve_effective(self.srv.read_config())
        self.assertTrue(eff2["ok"])
        self.assertEqual(eff2["provider"], "grok")
        self.assertEqual(eff2["model"], "grok-4.7")

    def test_record_call_and_fetch_stats_and_detail(self):
        self.srv.record_call({
            "feature": "chat",
            "mode": "chat",
            "provider": "grok",
            "model": "grok-4.7",
            "session_id": "sess_1",
            "status": "success",
            "http_status": 200,
            "latency_ms": 420,
            "prompt_tokens": 12,
            "completion_tokens": 24,
            "total_tokens": 36,
            "request_summary": "今天天气怎么样",
            "request_messages": [{"role": "user", "parts": [{"type": "text", "text": "今天天气怎么样"}]}],
            "response_text": "晴天。",
        })
        stats = self.srv.fetch_stats()
        self.assertEqual(stats["summary"]["total_calls"], 1)
        self.assertEqual(stats["summary"]["total_tokens"], 36)
        self.assertEqual(len(stats["recent"]), 1)
        detail = self.srv.fetch_call_detail(stats["recent"][0]["id"])
        self.assertEqual(detail["response_text"], "晴天。")
        self.assertEqual(detail["request_messages"][0]["role"], "user")


if __name__ == "__main__":
    unittest.main()
