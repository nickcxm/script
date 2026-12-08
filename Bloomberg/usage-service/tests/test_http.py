import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from http.server import ThreadingHTTPServer

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from server import Handler, Ledger
from translation import Config, Translator
from test_translation import FakeApple, article


class HTTPTest(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.ledger=Ledger(Path(self.tmp.name)/'usage.sqlite3')
        config=Config(Path(self.tmp.name)/'config.json')
        config.update({'provider':'apple'})
        self.translator=Translator(self.ledger,config,FakeApple())
        self.server=ThreadingHTTPServer(('127.0.0.1',0),Handler)
        self.server.ledger=self.ledger;self.server.translator=self.translator
        self.thread=threading.Thread(target=self.server.serve_forever,daemon=True);self.thread.start()
        self.base='http://127.0.0.1:'+str(self.server.server_port)

    def tearDown(self):
        self.server.shutdown();self.server.server_close();self.thread.join()
        self.translator.google_pool.shutdown(wait=True)
        self.tmp.cleanup()

    def request(self,path,data=None,headers=None):
        request=Request(self.base+path,data=json.dumps(data).encode() if data is not None else None,
                        headers=dict({'Content-Type':'application/json'} if data is not None else {},**(headers or {})))
        with urlopen(request,timeout=5) as response:
            return json.load(response)

    def test_translation_archive_stats_and_cached_response_over_http(self):
        first=self.request('/api/translate',article())
        self.assertTrue(first['complete']);self.assertFalse(first['cacheHit'])
        second=self.request('/api/translate',article())
        self.assertTrue(second['cacheHit'])
        saved=self.request('/api/articles/'+first['key'])
        self.assertEqual(saved['source']['paragraphs'],article()['paragraphs'])
        self.assertEqual(saved['title_translation'],'苹果译文0')
        self.assertEqual(self.request('/api/articles')['cache_hits'],1)
        self.assertEqual(self.request('/api/stats')['record_count'],1)

    def test_secret_is_not_returned_by_configuration_or_bad_request(self):
        self.request('/api/config',{'baidu_appid':'12345678','baidu_key':'DO_NOT_DISCLOSE'})
        public=self.request('/api/config')
        self.assertTrue(public['baidu_key_configured'])
        self.assertNotIn('DO_NOT_DISCLOSE',json.dumps(public))
        with self.assertRaises(HTTPError) as caught:
            self.request('/api/translate',dict(article(),Cookie='DO_NOT_DISCLOSE'))
        self.assertEqual(caught.exception.code,400)
        self.assertNotIn('DO_NOT_DISCLOSE',caught.exception.read().decode())

    def test_browser_cross_origin_writes_denied_and_legacy_clients_supported(self):
        with self.assertRaises(HTTPError) as caught:
            self.request('/api/config',{'provider':'google'},{'Origin':'https://untrusted.example'})
        self.assertEqual(caught.exception.code,403)
        ticket=self.request('/api/reserve',{'id':'legacy_request_00000001','provider':'google','appid':'','characters':10})
        self.assertTrue(ticket['allowed'])
        self.assertTrue(self.request('/api/complete',{'id':ticket['id'],'state':'success'})['updated'])
        self.assertEqual(self.request('/api/stats')['record_count'],1)

    def test_baidu_key_test_endpoint_uses_form_or_saved_and_hides_secret(self):
        missing=self.request('/api/config/test-baidu',{'baidu_appid':'','baidu_key':''})
        self.assertFalse(missing['ok'])
        self.translator._http=lambda *args:{'trans_result':[{'src':'Hello','dst':'你好'}]}
        direct=self.request('/api/config/test-baidu',{'baidu_appid':'12345678','baidu_key':'SECRET_KEY'})
        self.assertTrue(direct['ok'])
        self.assertIn('你好',direct['message'])
        self.assertNotIn('SECRET_KEY',json.dumps(direct))
        self.request('/api/config',{'baidu_appid':'12345678','baidu_key':'SECRET_KEY'})
        self.translator._http=lambda *args:{'error_code':'54001','error_msg':'Invalid Sign SECRET_KEY'}
        saved=self.request('/api/config/test-baidu',{'baidu_appid':'','baidu_key':''})
        self.assertFalse(saved['ok'])
        self.assertEqual(saved['code'],'baidu_54001')
        self.assertNotIn('SECRET_KEY',json.dumps(saved))

    def test_volc_key_test_endpoint_uses_form_or_saved_and_hides_secret(self):
        missing=self.request('/api/config/test-volc',{'volc_ak':'','volc_sk':''})
        self.assertFalse(missing['ok'])
        self.translator._http=lambda *args,**kwargs:{'TranslationList':[{'Translation':'你好'}]}
        direct=self.request('/api/config/test-volc',{'volc_ak':'AKLTtest1234','volc_sk':'VOLC_SECRET_KEY'})
        self.assertTrue(direct['ok'])
        self.assertIn('你好',direct['message'])
        self.assertNotIn('VOLC_SECRET_KEY',json.dumps(direct))
        self.request('/api/config',{'volc_ak':'AKLTtest1234','volc_sk':'VOLC_SECRET_KEY'})
        self.translator._http=lambda *args,**kwargs:{'ResponseMetadata':{'Error':{'Code':'InvalidAccessKey','Message':'bad VOLC_SECRET_KEY'}}}
        saved=self.request('/api/config/test-volc',{'volc_ak':'','volc_sk':''})
        self.assertFalse(saved['ok'])
        self.assertEqual(saved['code'],'volc_InvalidAccessKey')
        self.assertNotIn('VOLC_SECRET_KEY',json.dumps(saved))

    def test_ali_key_test_endpoint_uses_form_or_saved_and_hides_secret(self):
        missing=self.request('/api/config/test-ali',{'ali_ak':'','ali_sk':''})
        self.assertFalse(missing['ok'])
        self.translator._http=lambda *args,**kwargs:{'Code':'200','TranslatedList':[{'index':'0','code':'200','translated':'你好'}]}
        direct=self.request('/api/config/test-ali',{'ali_ak':'LTAI5tTestAK01','ali_sk':'ALI_SECRET_KEY'})
        self.assertTrue(direct['ok'])
        self.assertIn('你好',direct['message'])
        self.assertNotIn('ALI_SECRET_KEY',json.dumps(direct))
        self.request('/api/config',{'ali_ak':'LTAI5tTestAK01','ali_sk':'ALI_SECRET_KEY'})
        self.translator._http=lambda *args,**kwargs:{'Code':'InvalidAccessKeyId','Message':'bad ALI_SECRET_KEY'}
        saved=self.request('/api/config/test-ali',{'ali_ak':'','ali_sk':''})
        self.assertFalse(saved['ok'])
        self.assertEqual(saved['code'],'ali_InvalidAccessKeyId')
        self.assertNotIn('ALI_SECRET_KEY',json.dumps(saved))

    def test_openai_chat_completions_random_baidu_or_ali_general_and_stream(self):
        self.request('/api/config',{'baidu_appid':'12345678','baidu_key':'BD_SECRET','ali_ak':'LTAI5tTestAK01','ali_sk':'ALI_SECRET'})
        with self.ledger.connect() as db:
            from server import month_now
            db.execute("INSERT OR IGNORE INTO quotas(month,provider,appid,opening,used) VALUES (?,?,?,0,0)",(month_now(),'baidu','12345678'))
        def fake_http(host,path,deadline,body=None,headers=None):
            if host=='fanyi-api.baidu.com':
                return {'trans_result':[{'src':'Hello','dst':'百度:你好'}]}
            if host=='mt.cn-hangzhou.aliyuncs.com':
                return {'Code':'200','TranslatedList':[{'index':'0','code':'200','translated':'阿里:你好'}]}
            raise AssertionError(host)
        self.translator._http=fake_http
        seen=set()
        for _ in range(12):
            res=self.request('/v1/chat/completions',{'model':'gpt-4o-mini','messages':[{'role':'system','content':'Translate to Simplified Chinese.'},{'role':'user','content':'Hello'}]})
            self.assertEqual(res['object'],'chat.completion')
            seen.add(res['provider'])
            self.assertIn(res['choices'][0]['message']['content'],('百度:你好','阿里:你好'))
        self.assertTrue(seen.issubset({'baidu','ali_general'}))
        req=Request(self.base+'/v1/chat/completions',data=json.dumps({'model':'gpt-4o-mini','stream':True,'messages':[{'role':'user','content':'Hello'}]}).encode(),headers={'Content-Type':'application/json'})
        with urlopen(req,timeout=5) as resp:
            raw=resp.read().decode()
        self.assertIn('chat.completion.chunk',raw)
        self.assertIn('data: [DONE]',raw)
        # Bob-style prompt with ~~~ fence inside user message must strip prompt wrapper.
        seen_inputs=[]
        def capture_http(host,path,deadline,body=None,headers=None):
            if host=='fanyi-api.baidu.com':
                from urllib.parse import parse_qs
                seen_inputs.append(parse_qs(body.decode())['q'][0])
                return {'trans_result':[{'src':'x','dst':'结果'}]}
            from urllib.parse import parse_qs
            seen_inputs.append(json.loads(parse_qs(body.decode())['SourceText'][0])['0'])
            return {'Code':'200','TranslatedList':[{'index':'0','code':'200','translated':'结果'}]}
        self.translator._http=capture_http
        bob_msg='Translate the content between the ~~~ lines into Simplified Chinese.\n~~~\nHello Bob\n~~~'
        res=self.request('/v1/chat/completions',{'model':'gpt-4o-mini','messages':[{'role':'user','content':bob_msg}]})
        self.assertEqual(seen_inputs,['Hello Bob'])
        self.assertEqual(res['choices'][0]['message']['content'],'结果')


if __name__=='__main__':unittest.main()
