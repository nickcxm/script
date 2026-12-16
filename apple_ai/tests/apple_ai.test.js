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

test('identifyFeature distinguishes chat, compose, vision', () => {
  assert.equal(req.identifyFeature('VisualIntelligence (iPhone - Version 27.3.0)', {}), 'vision');
  assert.equal(req.identifyFeature('WritingTools (iPhone - Version 27.3.0)', {}), 'compose');
  assert.equal(req.identifyFeature('Siri (iPhone - Version 27.3.0)', {}), 'chat');
});

test('buildForwardUrl & forwardHeaders rewrite target to mini', () => {
  const url = req.buildForwardUrl('https://prod-yabuli.qianwen.com/v1/sessions/sess_123/responses?foo=1', 'http://192.168.50.71:18747');
  assert.equal(url, 'http://192.168.50.71:18747/v1/sessions/sess_123/responses?foo=1');

  const hdrs = req.forwardHeaders({ Host: 'prod-yabuli.qianwen.com', 'User-Agent': 'Siri' }, 'http://192.168.50.71:18747');
  assert.equal(hdrs.Host, '192.168.50.71:18747');
  assert.equal(hdrs['User-Agent'], 'Siri');
});

test('renderAccountName formats template segments cleanly', () => {
  assert.equal(acc.renderAccountName('{provider} · {model}', { provider: 'Grok', model: 'grok-4.7' }), 'Grok · grok-4.7');
  assert.equal(acc.renderAccountName('{provider} · {balance}', { provider: 'Claude', balance: '' }), 'Claude');
});
