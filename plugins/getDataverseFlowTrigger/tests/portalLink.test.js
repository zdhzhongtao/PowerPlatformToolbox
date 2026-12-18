'use strict';

/**
 * Portal-link parsing.
 *
 * The regression this locks down: the user has the URL in the address bar
 * (a solution-scoped cloudflow page) and should never have to copy three GUIDs
 * by hand — pasting a wrong-but-plausible environment id silently queries the
 * wrong environment and returns "no runs found".
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { parsePortalLink, describeParse } = require('../src/portalLink');

const ENV = '5259dffa-62eb-4d36-b228-5a9141c21821';
const FLOW = '06b06f89-f6e2-f111-84ea-0017fa094c42';
const SOL = '9e46ced4-26e2-f111-84ea-0017fa0bd4ea';
const RUN = '08584230123456789012CU12';

test('parses the solution-scoped cloudflow URL from the portal', () => {
  const r = parsePortalLink(`https://make.powerapps.cn/environments/${ENV}/solutions/${SOL}/objects/cloudflows/${FLOW}/view`);
  assert.equal(r.ok, true);
  assert.equal(r.environment, ENV);
  assert.equal(r.flowId, FLOW);
  assert.equal(r.solutionId, SOL);
  assert.equal(r.runId, null);
  assert.equal(r.kind, 'flow');
  assert.equal(r.host, 'make.powerapps.cn');
});

test('parses a run URL and keeps the run id', () => {
  const r = parsePortalLink(`https://make.powerautomate.cn/environments/${ENV}/flows/${FLOW}/runs/${RUN}`);
  assert.equal(r.ok, true);
  assert.equal(r.environment, ENV);
  assert.equal(r.flowId, FLOW);
  assert.equal(r.runId, RUN);
  assert.equal(r.kind, 'run');
});

test('parses a plain flow URL with query string noise', () => {
  const r = parsePortalLink(`https://make.powerautomate.cn/environments/${ENV}/flows/${FLOW}?api-version=2016-11-01&v=3`);
  assert.equal(r.ok, true);
  assert.equal(r.flowId, FLOW);
});

test('accepts a URL pasted without the scheme', () => {
  const r = parsePortalLink(`make.powerapps.cn/environments/${ENV}/objects/cloudflows/${FLOW}/view`);
  assert.equal(r.ok, true);
  assert.equal(r.environment, ENV);
  assert.equal(r.flowId, FLOW);
});

test('lowercases uppercase GUIDs so the API gets a canonical id', () => {
  const r = parsePortalLink(`https://make.powerautomate.cn/environments/${ENV.toUpperCase()}/flows/${FLOW.toUpperCase()}`);
  assert.equal(r.environment, ENV);
  assert.equal(r.flowId, FLOW);
});

test('environment-only URL fills what it can and warns about the missing flow', () => {
  const r = parsePortalLink(`https://admin.powerplatform.microsoft.com/environments/${ENV}/settings`);
  assert.equal(r.ok, true);
  assert.equal(r.environment, ENV);
  assert.equal(r.flowId, null);
  assert.equal(r.kind, 'environment');
  assert.match(r.warning, /Flow ID/);
});

test('rejects text that carries no ids at all', () => {
  const r = parsePortalLink('just some text');
  assert.equal(r.ok, false);
  assert.match(r.error, /不是有效的链接|environments|flows/);
});

test('rejects an empty paste without throwing', () => {
  assert.equal(parsePortalLink('').ok, false);
  assert.equal(parsePortalLink(null).ok, false);
  assert.equal(parsePortalLink(undefined).ok, false);
});

test('describeParse summarises the ids it found', () => {
  const r = parsePortalLink(`https://make.powerautomate.cn/environments/${ENV}/flows/${FLOW}/runs/${RUN}`);
  const s = describeParse(r);
  assert.match(s, new RegExp(ENV));
  assert.match(s, new RegExp(FLOW));
  assert.match(s, new RegExp(RUN));
  assert.match(describeParse({ ok: false, error: 'boom' }), /boom/);
});
