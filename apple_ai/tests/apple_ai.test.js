'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const req = require('../apple_ai.request.js');
const acc = require('../apple_ai.account.js');

test('parseConfig parses Surge JSON argument', () => {
  const cfg = req.parseConfig('{"enabled":true,"miniUrl":"http://192.168.50.71:18747","debug":false}');
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.miniUrl, 'http://192.168.50.71:18747');
  assert.equal(cfg.debug, false);
});

test('identifyFeature & detectRequest distinguish chat, compose, vision', () => {
  assert.equal(req.identifyFeature('VisualIntelligence (iPhone - Version 27.3.0)', {}), 'vision');
  assert.equal(req.identifyFeature('WritingTools (iPhone - Version 27.3.0)', {}), 'compose');
  assert.equal(req.identifyFeature('Siri (iPhone - Version 27.3.0)', {}), 'chat');

  assert.deepEqual(
    req.detectRequest({ response_format: { json_schema: { content_property: 'body' } } }),
    { mode: 'compose', contentKey: 'body' }
  );
  assert.deepEqual(req.detectRequest({}), { mode: 'chat', contentKey: 'content' });
});

test('cleanSpeech strips wake words and keeps core question', () => {
  assert.equal(req.cleanSpeech('嘿 Siri，帮我问千问今天天气怎么样'), '今天天气怎么样');
  assert.equal(req.cleanSpeech('千问是什么公司开发的'), '千问是什么公司开发的');
});

test('splitCompose extracts body and 3 refinements', () => {
  const res = req.splitCompose('这是正文内容。\n@@@\n- 更简短\n2. 更正式\n更礼貌');
  assert.equal(res.body, '这是正文内容。');
  assert.deepEqual(res.refinements, ['更简短', '更正式', '更礼貌']);
});

test('buildSiriBody & buildComposeBody emit valid SSE frames', () => {
  const siri = req.buildSiriBody({ text: '你好', continueUrl: 'http://192.168.50.71:18747', summary: '问候' });
  assert.match(siri, /event: session\.created/);
  assert.match(siri, /event: session\.response\.done/);
  assert.match(siri, /\\"content\\":\\"你好\\"/);

  const compose = req.buildComposeBody({
    text: '正文',
    refinements: ['a', 'b', 'c'],
    continueUrl: 'http://192.168.50.71:18747',
  });
  assert.match(compose, /\\"body\\":\\"正文\\"/);
  assert.match(compose, /\\"refinements\\":\[\\"a\\", \\"b\\", \\"c\\"\]/);
});

test('renderAccountName formats template segments cleanly', () => {
  assert.equal(acc.renderAccountName('{provider} · {model}', { provider: 'Grok', model: 'grok-4.7' }), 'Grok · grok-4.7');
  assert.equal(acc.renderAccountName('{provider} · {balance}', { provider: 'Claude', balance: '' }), 'Claude');
});
