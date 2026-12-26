import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { createServer } from '../server.js';
import { MODEL, acceptsCamera, config } from '../live.js';
import { questionEvent, usageCost } from '../web/rtc.js';

const sdp = (direction, codec = 'H264') =>
  'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 102\r\na=' + direction + '\r\na=rtpmap:102 ' + codec + '/90000\r\n';

async function setup(t, options = {}) {
  const { server } = createServer({ key: 'server-only-test-key', token: 'mcp-test-token', ...options });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const client = randomUUID();
  const post = (path, data = {}, extra = {}) => fetch(origin + path, {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', ...extra },
    body: JSON.stringify({ client, ...data }),
  });
  return { origin, post };
}
const payload = () => ({ attempt: randomUUID(), seconds: 60, behavior: 'balanced', sdp: sdp('sendonly') });
const answer = direction => Response.json({ session: { id: 'live_test' }, transport: { type: 'webrtc', sdp: sdp(direction) } }, { status: 201 });

test('requires an accepted H.264 video section in both descriptions', () => {
  assert.ok(acceptsCamera(sdp('sendonly')));
  assert.ok(acceptsCamera(sdp('recvonly'), true));
  assert.ok(!acceptsCamera(sdp('sendonly'), true));
  assert.ok(!acceptsCamera(sdp('sendonly', 'VP8')));
  assert.ok(!acceptsCamera(sdp('recvonly').replace('video 9', 'video 0'), true));
  assert.ok(!acceptsCamera(sdp('inactive'), true));
});

test('uses the official GPT-Live session handshake and one active server lease', async t => {
  const calls = [];
  const { post, origin } = await setup(t, { request: async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('/hangup')) return new Response(null, { status: 204 });
    return answer('recvonly');
  } });
  const start = payload();
  const response = await post('/api/live/start', start);
  assert.equal(response.status, 201);
  const result = await response.json();
  assert.equal(result.model, MODEL);
  assert.ok(!JSON.stringify(result).includes('server-only-test-key'));
  assert.equal(calls[0].url, 'https://api.openai.com/v1/live/sessions');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer server-only-test-key');
  assert.deepEqual(JSON.parse(calls[0].options.body), {
    session: config('balanced'), transport: { type: 'webrtc', sdp: start.sdp },
  });
  assert.equal(config('balanced').store, false);
  assert.equal((await post('/api/live/start', payload())).status, 409);
  assert.equal((await post('/api/live/stop', { attempt: start.attempt }, { Origin: 'https://foreign.test' })).status, 403);
  assert.equal((await post('/api/live/heartbeat', { attempt: start.attempt }, { Origin: origin })).status, 200);
  assert.equal((await post('/api/live/stop', { attempt: start.attempt })).status, 200);
  assert.equal(calls[1].url, 'https://api.openai.com/v1/live/sessions/live_test/hangup');
});

test('camera preview is available without a project key and AI fails explicitly', async t => {
  const { post, origin } = await setup(t, { key: '' });
  assert.equal((await fetch(origin)).status, 200);
  assert.equal((await post('/api/live/start', payload())).status, 503);
});
test('does not allow an answer rejecting video and hangs up the unusable session', async t => {
  const calls = [];
  const { post } = await setup(t, { request: async url => {
    calls.push(url);
    return url.endsWith('/hangup') ? new Response(null, { status: 204 }) : answer('inactive');
  } });
  assert.equal((await post('/api/live/start', payload())).status, 502);
  assert.ok(calls.some(url => url.endsWith('/hangup')));
});
test('reports project denial without leaking the upstream response or switching models', async t => {
  const { post } = await setup(t, { request: async () => new Response('sensitive error', { status: 403 }) });
  const response = await post('/api/live/start', payload());
  assert.equal(response.status, 403);
  const { error } = await response.json();
  assert.match(error, /gpt-live-1\.2/);
  assert.doesNotMatch(error, /sensitive/);
});
test('stopping during OpenAI startup hangs up a late session', async t => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  let entered;
  const starting = new Promise(resolve => { entered = resolve; });
  const calls = [];
  const { post } = await setup(t, { request: async url => {
    calls.push(url);
    if (url.endsWith('/hangup')) return new Response(null, { status: 204 });
    entered();
    return pending;
  } });
  const start = payload();
  const response = post('/api/live/start', start);
  await starting;
  await post('/api/live/stop', { attempt: start.attempt });
  finish(answer('recvonly'));
  assert.equal((await response).status, 409);
  assert.ok(calls.some(url => url.endsWith('/hangup')));
});

test('MCP bridge requires both its local token and browser opt-in', async t => {
  const { post } = await setup(t);
  const auth = { Authorization: 'Bearer mcp-test-token' };
  assert.equal((await post('/bridge/tool', { tool: 'get_latest_frame' })).status, 403);
  assert.equal((await post('/bridge/tool', { tool: 'get_latest_frame' }, auth)).status, 409);
  await post('/bridge/enable');
  assert.equal((await post('/bridge/tool', { tool: 'start_recording' }, auth)).status, 403);
  const command = post('/bridge/tool', { tool: 'get_camera_status' }, auth);
  let message;
  for (let attempt = 0; attempt < 20; attempt++) {
    message = await (await post('/bridge/poll')).json();
    if (message.id) break;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  assert.equal(message.tool, 'get_camera_status');
  await post('/bridge/reply', { id: message.id, result: { value: { camera: true } } });
  assert.deepEqual(await (await command).json(), { value: { camera: true } });
  await post('/bridge/disable');
  assert.equal((await post('/bridge/tool', { tool: 'get_camera_status' }, auth)).status, 409);
});
test('cost requires video usage and typed questions stay in the current Live session', () => {
  assert.equal(usageCost({ seconds: 60 }), null);
  assert.equal(usageCost({ seconds: 60, video_seconds: 60 }), 0.07);
  assert.match(questionEvent('x²').content, /x²/);
  assert.equal(questionEvent('x²').delegation_id, null);
});

test('MCP SDK discovers live tools over stdio and defaults to no camera access', async t => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
  const client = new Client({ name: 'mathcam-test', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath, args: ['mcp.js'], env: { MATHCAM_PORT: '49144' }, stderr: 'pipe',
  });
  await client.connect(transport);
  t.after(() => client.close());
  const result = await client.listTools();
  assert.equal(result.tools.length, 26);
  for (const name of ['get_live_session_status', 'get_latest_live_frame', 'get_recent_live_frames', 'get_live_session_metadata', 'get_live_session_recording']) {
    assert.ok(result.tools.some(tool => tool.name === name));
  }
  const status = await client.callTool({ name: 'get_live_session_status', arguments: {} });
  assert.equal(status.isError, true);
});

test('local mode sends recent webcam images only to the installed loopback model and streams the answer', async t => {
  const webcam = 'data:image/jpeg;base64,/9j/2Q==';
  const calls = [];
  const { post } = await setup(t, {
    allowOpenAI: false,
    request: async (url, options) => {
      calls.push(url);
      if (url.endsWith('/tags')) return Response.json({ models: [{ name: 'qwen3-vl:8b' }] });
      const payload = JSON.parse(options.body);
      assert.equal(payload.model, 'qwen3-vl:8b');
      assert.equal(payload.stream, true);
      assert.deepEqual(payload.messages.at(-1).images, ['/9j/2Q==', '/9j/2Q==']);
      assert.equal(options.redirect, 'error');
      return new Response('{"message":{"content":"Dòng cuối đúng."},"done":false}\n{"done":true}\n');
    },
  });
  assert.deepEqual(await (await post('/api/local/status')).json(), { ready: true, model: 'qwen3-vl:8b' });
  const result = await post('/api/local/ask', { question: 'Dòng cuối có đúng không?', frames: [webcam, webcam] });
  assert.equal(result.status, 200);
  assert.match(await result.text(), /Dòng cuối đúng/);
  assert.equal((await post('/api/live/start', payload())).status, 403);
  assert.equal((await post('/api/still', { image: webcam })).status, 403);
  assert.equal((await post('/api/local/ask', { question: '?', frames: ['https://example.test/image.jpg'] })).status, 400);
  assert.ok(calls.every(url => url.startsWith('http://127.0.0.1:11434/')));
});

test('local tutor rejects a remote alias even at the loopback endpoint', async t => {
  const calls = [];
  const { post } = await setup(t, {
    request: async url => {
      calls.push(url);
      return Response.json({ models: [{ name: 'qwen3-vl:8b', remote_model: 'qwen3-vl:235b' }] });
    },
  });
  assert.equal((await post('/api/local/ask', { question: 'Đọc vở', frames: ['data:image/jpeg;base64,/9j/2Q=='] })).status, 503);
  assert.deepEqual(calls, ['http://127.0.0.1:11434/api/tags']);
});
