import http from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { MODEL, API, config, acceptsCamera, upstreamError } from './live.js';
import { localTutor } from './local.js';

const files = {
  '/': ['index.html', 'text/html'],
  '/style.css': ['style.css', 'text/css'],
  '/app.js': ['app.js', 'text/javascript'],
  '/local-tutor.js': ['local-tutor.js', 'text/javascript'],
  '/rtc.js': ['rtc.js', 'text/javascript'],
  '/camera.js': ['camera.js', 'text/javascript'],
};
const send = (res, status, data) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
};
const validId = id => typeof id === 'string' && /^[a-f0-9-]{36}$/i.test(id);
const httpError = (status, message) => Object.assign(new Error(message), { status });

async function body(req, max = 65536) {
  if (!req.headers['content-type']?.startsWith('application/json')) throw httpError(415, 'Cần JSON.');
  if (Number(req.headers['content-length']) > max) throw httpError(413, 'Dữ liệu quá lớn.');
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > max) throw httpError(413, 'Dữ liệu quá lớn.');
    chunks.push(chunk);
  }
  try {
    const result = JSON.parse(Buffer.concat(chunks).toString());
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error();
    return result;
  } catch {
    throw httpError(400, 'JSON không hợp lệ.');
  }
}

export function createServer({ key, port = 3737, cap = 30, token, request = fetch, stillModel, localModel, allowOpenAI = true } = {}) {
  let lease;
  let bridge;
  let stillAt = 0;
  let stillBusy = false;
  let localBusy = false;
  const local = localTutor(request, localModel);
  const origin = () => 'http://127.0.0.1:' + (server.address()?.port ?? port);
  const headers = () => ({ Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' });

  async function release(current) {
    current.cancelled = true;
    if (!current.sessionId || current.closing) return current.closing;
    current.closing = (async () => {
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const response = await request(API + '/live/sessions/' + encodeURIComponent(current.sessionId) + '/hangup', {
              method: 'POST', headers: headers(), signal: AbortSignal.timeout(5000),
            });
            if (response.ok || response.status === 404) return;
          } catch { /* Retry a failed hangup once. */ }
        }
        console.error('MathCam: OpenAI hangup could not be confirmed.');
      } finally {
        if (lease === current) lease = undefined;
      }
    })();
    return current.closing;
  }

  function clearBridge() {
    bridge?.pending?.finish({ error: 'Cầu nối MCP đã ngắt.' });
    bridge = undefined;
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; media-src 'self' blob:; img-src 'self' blob: data:; frame-ancestors 'none'; form-action 'none'; base-uri 'none'");
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self)');
    try {
      if (req.headers.host !== new URL(origin()).host) throw httpError(403, 'Chỉ dùng địa chỉ loopback trong README.');
      const path = req.url;
      if (req.method === 'GET' && Object.hasOwn(files, path)) {
        const [name, mime] = files[path];
        res.writeHead(200, { 'Content-Type': mime + '; charset=utf-8' });
        return res.end(await readFile(new URL('./web/' + name, import.meta.url)));
      }
      if (req.method !== 'POST') throw httpError(404, 'Không tìm thấy endpoint.');
      const mcp = path === '/bridge/tool';
      if (mcp) {
        const actual = Buffer.from(req.headers.authorization ?? '');
        const expected = Buffer.from('Bearer ' + token);
        if (!token || actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw httpError(403, 'MCP chưa được cấp quyền.');
      } else if (req.headers.origin !== origin()) {
        throw httpError(403, 'Sai origin.');
      }
      const data = await body(req, ['/api/still', '/api/local/ask', '/bridge/reply'].includes(path) ? 5_500_000 : 65536);
      if (!mcp && !validId(data.client)) throw httpError(400, 'Thiếu mã tab.');
      if (path === '/api/settings') return send(res, 200, { cap, still: allowOpenAI && Boolean(stillModel), cloud: allowOpenAI });
      if (path === '/api/local/status') return send(res, 200, await local.status());
      if (path === '/api/local/ask') {
        if (localBusy) throw httpError(409, 'Model đang xử lý một câu hỏi. Đợi chút rồi thử lại.');
        localBusy = true;
        const controller = new AbortController();
        const abort = () => controller.abort();
        res.once('close', abort);
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]);
        try {
          const available = await local.status(signal);
          if (!available.ready) throw httpError(503, available.error);
          const upstream = await local.ask(data, signal);
          if (!upstream.ok || !upstream.body) throw httpError(502, 'Ollama không xử lý được yêu cầu. Kiểm tra model và VRAM.');
          res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
          for await (const chunk of upstream.body) {
            if (res.destroyed) break;
            if (!res.write(chunk)) {
              await new Promise(resolve => {
                const resume = () => {
                  res.off('drain', resume);
                  res.off('close', resume);
                  resolve();
                };
                res.once('drain', resume);
                res.once('close', resume);
              });
            }
          }
          if (!res.destroyed) res.end();
          return;
        } catch (error) {
          if (res.destroyed) return;
          if (res.headersSent) return res.end();
          throw error;
        } finally {
          localBusy = false;
          res.off('close', abort);
        }
      }
      if (!allowOpenAI && (path === '/api/live/start' || path === '/api/still')) {
        throw httpError(403, 'Chế độ dùng OpenAI đang tắt. Chọn AI Live trên máy.');
      }
      if (path === '/api/live/start') {
        if (!key) throw httpError(503, 'Thiếu OPENAI_API_KEY phía server. Preview vẫn dùng được.');
        if (lease) throw httpError(409, 'Đã có phiên AI đang mở hoặc đang kết thúc.');
        const { client, attempt, sdp, seconds, behavior } = data;
        if (!validId(attempt) || !Number.isInteger(seconds) || seconds < 60 || seconds > cap * 60 ||
            typeof sdp !== 'string' || !acceptsCamera(sdp)) throw httpError(400, 'Cần SDP H.264 gửi video và giới hạn phiên hợp lệ.');
        let session;
        try { session = config(behavior); } catch (error) { throw httpError(400, error.message); }
        const current = { client, attempt, deadline: Date.now() + seconds * 1000, seen: Date.now() };
        lease = current;
        try {
          const upstream = await request(API + '/live/sessions', {
            method: 'POST', headers: headers(), signal: AbortSignal.timeout(15000),
            body: JSON.stringify({ session, transport: { type: 'webrtc', sdp } }),
          });
          if (!upstream.ok) throw httpError(upstream.status, upstreamError(upstream.status));
          const answer = await upstream.json();
          if (typeof answer.session?.id === 'string') current.sessionId = answer.session.id;
          if (current.cancelled || res.destroyed) throw httpError(409, 'Phiên đã được dừng.');
          if (!current.sessionId || typeof answer.transport?.sdp !== 'string' || !acceptsCamera(answer.transport.sdp, true)) {
            throw httpError(502, 'OpenAI không thương lượng nhận video H.264.');
          }
          return send(res, 201, { sessionId: current.sessionId, sdp: answer.transport.sdp, model: MODEL, deadline: current.deadline });
        } catch (error) {
          if (current.sessionId) void release(current);
          else if (lease === current) lease = undefined;
          throw error;
        }
      }
      if (path === '/api/live/heartbeat' || path === '/api/live/stop') {
        const current = lease;
        if (!current || data.client !== current.client || data.attempt !== current.attempt) {
          if (path.endsWith('/stop')) return send(res, 200, { stopped: true });
          throw httpError(409, 'Phiên không còn hoạt động.');
        }
        if (path.endsWith('/stop')) {
          if (data.finalized === true && current.sessionId && !current.closing) lease = undefined;
          else await release(current);
          return send(res, 200, { stopped: true });
        }
        if (current.cancelled) throw httpError(409, 'Phiên đang kết thúc.');
        current.seen = Date.now();
        return send(res, 200, { deadline: current.deadline });
      }
      if (path === '/api/still') {
        if (!key || !stillModel) throw httpError(503, 'Chưa cấu hình model xem ảnh tĩnh.');
        if (stillBusy || Date.now() - stillAt < 5000) throw httpError(429, 'Đợi một chút trước khi gửi ảnh mới.');
        if (typeof data.image !== 'string' || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(data.image)) {
          throw httpError(400, 'Cần ảnh JPEG.');
        }
        stillAt = Date.now();
        stillBusy = true;
        try {
          const response = await request(API + '/responses', {
            method: 'POST', headers: headers(), signal: AbortSignal.timeout(25000),
            body: JSON.stringify({
              model: stillModel, store: false, max_output_tokens: 240,
              input: [{ role: 'user', content: [
                { type: 'input_text', text: 'Đọc biểu thức toán nhìn rõ trong ảnh. Nếu có phép biến đổi sai, chỉ rõ bước. Nếu nét mờ, nói rõ chỗ mờ. Trả lời bằng tiếng Việt.' },
                { type: 'input_image', image_url: data.image, detail: 'high' },
              ] }],
            }),
          });
          if (!response.ok) throw httpError(response.status, 'Model ảnh tĩnh từ chối yêu cầu. Kiểm tra cấu hình và quyền API.');
          const output = await response.json();
          const text = output.output?.flatMap(item => item.content ?? []).filter(part => part.type === 'output_text').map(part => part.text).join('\n');
          return send(res, 200, { text: text || 'Model chưa trả về văn bản.' });
        } finally { stillBusy = false; }
      }
      if (path === '/bridge/enable') {
        if (bridge && bridge.client !== data.client) throw httpError(409, 'Cầu nối đang được dùng bởi tab khác.');
        bridge ??= { client: data.client, seen: Date.now(), control: false };
        bridge.control = data.control === true;
        return send(res, 200, { enabled: true });
      }
      if (path === '/bridge/disable') {
        if (bridge?.client === data.client) clearBridge();
        return send(res, 200, { enabled: false });
      }
      if (path === '/bridge/poll' || path === '/bridge/reply') {
        if (bridge?.client !== data.client) throw httpError(403, 'Cầu nối MCP chưa bật.');
        bridge.seen = Date.now();
        if (path.endsWith('/reply')) {
          if (data.id === bridge.pending?.id) bridge.pending?.finish(data.result);
          return send(res, 200, { ok: true });
        }
        const command = bridge.pending;
        if (!command || command.delivered) return send(res, 200, {});
        command.delivered = true;
        return send(res, 200, { id: command.id, tool: command.tool, args: command.args });
      }
      if (mcp) {
        if (!bridge) throw httpError(409, 'Bật chia sẻ MCP trong tab MathCam trước.');
        if (!bridge.control && ['connect_camera', 'disconnect_camera', 'start_recording', 'pause_recording', 'resume_recording', 'stop_recording'].includes(data.tool)) {
          throw httpError(403, 'Bật quyền điều khiển camera và ghi hình trong tab MathCam.');
        }
        if (bridge.pending) throw httpError(409, 'Đợi lệnh MCP hiện tại hoàn tất.');
        const target = bridge;
        const result = await new Promise(resolve => {
          const pending = { id: randomBytes(12).toString('hex'), tool: data.tool, args: data.args, finish };
          const timer = setTimeout(() => finish({ error: 'Tab MathCam không phản hồi kịp.' }), 10000);
          function finish(value) {
            clearTimeout(timer);
            if (target.pending === pending) target.pending = undefined;
            resolve(value);
          }
          target.pending = pending;
        });
        return send(res, 200, result ?? { error: 'Thiếu kết quả MCP.' });
      }
      throw httpError(404, 'Không tìm thấy endpoint.');
    } catch (error) {
      if (!res.destroyed) send(res, error.status ?? 502, { error: error.status ? error.message : 'Kết nối dịch vụ thất bại hoặc quá thời gian.' });
    }
  });
  const watchdog = setInterval(() => {
    const now = Date.now();
    if (lease && (now >= lease.deadline || now - lease.seen > 35000)) void release(lease);
    if (bridge && now - bridge.seen > 8000) clearBridge();
  }, 1000);
  watchdog.unref();
  server.once('close', () => { clearInterval(watchdog); clearBridge(); });
  return { server, stop: async () => { if (lease) await release(lease); server.close(); } };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.env.MATHCAM_PORT ?? 3737);
  const cap = Number(process.env.MATHCAM_MAX_MINUTES ?? 30);
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !Number.isInteger(cap) || cap < 1 || cap > 60) {
    throw new Error('MATHCAM_PORT phải từ 1024 đến 65535, MATHCAM_MAX_MINUTES từ 1 đến 60.');
  }
  const localPath = join(dirname(fileURLToPath(import.meta.url)), '.mathcam');
  const token = randomBytes(32).toString('hex');
  const { server, stop } = createServer({
    key: process.env.OPENAI_API_KEY, stillModel: process.env.MATHCAM_STILL_MODEL,
    allowOpenAI: process.env.MATHCAM_ENABLE_OPENAI === '1', localModel: process.env.MATHCAM_LOCAL_MODEL, port, cap, token,
  });
  server.listen(port, '127.0.0.1', async () => {
    try {
      await mkdir(localPath, { recursive: true, mode: 0o700 });
      await writeFile(join(localPath, 'mcp-token'), token, { mode: 0o600 });
      console.log('MathCam: http://127.0.0.1:' + port);
    } catch (error) {
      console.error('Không ghi được token MCP:', error.code);
      await stop();
      process.exitCode = 1;
    }
  });
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
