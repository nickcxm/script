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

    def test_agy_provider_prompt_and_cli_parsing(self):
        from unittest import mock
        cfg = self.srv.read_config()
        cfg["provider"] = "agy"
        cfg["models"]["agy"] = "gemini-4-neon-medium"
        with mock.patch.object(self.srv, "find_agy_bin", return_value="/usr/local/bin/agy"):
            eff = self.srv.resolve_effective(cfg)
        self.assertTrue(eff["ok"])
        self.assertEqual(eff["provider"], "agy")
        self.assertEqual(eff["model"], "gemini-4-neon-medium")

        fake_json = '{"status":"SUCCESS","response":"Hello from AGY\\n","usage":{"input_tokens":100,"output_tokens":5,"total_tokens":105}}'
        completed = mock.Mock(returncode=0, stdout=fake_json, stderr="")
        with mock.patch.object(self.srv.subprocess, "run", return_value=completed) as run_mock:
            res = self.srv.call_upstream(eff, "Be concise.", [{"role": "user", "parts": [{"type": "text", "text": "Hi"}]}])
        self.assertTrue(res["ok"])
        self.assertEqual(res["text"], "Hello from AGY")
        self.assertEqual(res["total_tokens"], 105)
        self.assertIn("gemini-4-neon-medium", run_mock.call_args[0][0])

    def test_prepare_cli_prompt_writes_and_cleans_image(self):
        b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
        prompt, tmp_dir = self.srv.prepare_cli_prompt(
            "sys",
            [{"role": "user", "parts": [{"type": "image", "mime": "image/png", "data": b64}, {"type": "text", "text": "what is this"}]}],
        )
        self.assertIsNotNone(tmp_dir)
        self.assertIn("view_file", prompt)
        img_file = Path(tmp_dir) / "image_1.png"
        self.assertTrue(img_file.is_file())
        import shutil
        shutil.rmtree(tmp_dir, ignore_errors=True)

    def test_global_enabled_switch_persists(self):
        cfg = self.srv.read_config()
        self.assertTrue(cfg["enabled"])
        cfg["enabled"] = False
        self.srv.write_config(cfg)
        self.assertFalse(self.srv.read_config()["enabled"])


if __name__ == "__main__":
    unittest.main()
