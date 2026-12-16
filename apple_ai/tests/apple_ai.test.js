'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const req = require('../apple_ai.request.js');
const acc = require('../apple_ai.account.js');
const web = require('../apple_ai.web.js');

test('parseArgument handles Surge key="value" format and preserves & / =', () => {
  const parsed = req.parseArgument('Provider="claude"&ClaudeKey="sk-ant=123&456"&GrokModel="{{{GrokModel}}}"');
  assert.equal(parsed.Provider, 'claude');
  assert.equal(parsed.ClaudeKey, 'sk-ant=123&456');
  assert.equal(parsed.GrokModel, '');
});

test('resolveConfig resolves builtin provider and relay normalization', () => {
  const claude = req.resolveConfig({ Provider: 'claude', ClaudeKey: 'Bearer sk-test-123', ClaudeModel: 'claude-sonnet-5-5' });
  assert.equal(claude.ok, true);
  assert.equal(claude.format, 'anthropic');
  assert.equal(claude.key, 'sk-test-123');

  const relay = req.resolveConfig({
    Provider: 'relay',
    RelayURL: 'https://relay.example.com',
    RelayModel: 'gpt-4o',
    RelayFormat: 'openai',
  });
  assert.equal(relay.ok, true);
  assert.equal(relay.baseURL, 'https://relay.example.com/v1');
  assert.equal(relay.thirdParty, true);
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
  const siri = req.buildSiriBody({ text: '你好', continueUrl: 'https://grok.com', summary: '问候' });
  assert.match(siri, /event: session\.created/);
  assert.match(siri, /event: session\.response\.done/);
  assert.match(siri, /\\"content\\":\\"你好\\"/);

  const compose = req.buildComposeBody({
    text: '正文',
    refinements: ['a', 'b', 'c'],
    continueUrl: 'https://claude.ai',
  });
  assert.match(compose, /\\"body\\":\\"正文\\"/);
  assert.match(compose, /\\"refinements\\":\[\\"a\\", \\"b\\", \\"c\\"\]/);
});

test('renderAccountName, isConfigured & web route work as expected', () => {
  assert.equal(acc.renderAccountName('{provider} · {model}', { provider: 'Grok', model: 'grok-4.7' }), 'Grok · grok-4.7');
  assert.equal(acc.renderAccountName('{provider} · {balance}', { provider: 'Claude', balance: '' }), 'Claude');
  assert.equal(acc.isConfigured({ Provider: 'grok', GrokKey: '' }), null);
  assert.deepEqual(acc.isConfigured({ Provider: 'grok', GrokKey: 'xai-123', GrokModel: 'grok-4.7' })?.model, 'grok-4.7');
  assert.equal(req.resolveConfig({ Provider: 'grok', GrokKey: '' }).ok, false);

  assert.deepEqual(web.route('https://oauth2-open.qianwen.com/gateway/oauth/banned'), { kind: 'entry' });
  assert.deepEqual(web.route('https://oauth2-open.qianwen.com/apple-ai/?t=abcd1234'), { kind: 'page', token: 'abcd1234' });
  assert.deepEqual(web.route('https://oauth2-open.qianwen.com/apple-ai/api/models'), { kind: 'api', action: 'models' });
});
