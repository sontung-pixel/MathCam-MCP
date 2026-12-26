import { Camera } from './camera.js';
import { localReply, watchCamera } from './local-tutor.js';
import { transitions, offer, sendEvent, questionEvent, videoCounters, usageCost } from './rtc.js';

const $ = id => document.getElementById(id);
const client = crypto.randomUUID();
const camera = new Camera($('preview'), onCameraUpdate);
const post = (path, data = {}, options = {}) => fetch(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...data, client }), ...options,
});
const api = async (path, data, options) => {
  const response = await post(path, data, options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
};

let state = 'IDLE';
let local;
let localStarting = false;
let call;
let cap = 30;
let usage;
let lastSession;
let bridgeOn = false;
let bridgeWorking = false;
let bridgeVersion = 0;
let busyMic = false;

function notice(message = '') { $('notice').textContent = message; }
function move(next) {
  if (!transitions[state].includes(next)) throw new Error('Invalid transition: ' + state + ' → ' + next);
  state = next;
  render();
}
function render() {
  const ready = camera.ready;
  const active = state === 'AI_LIVE';
  const microphone = call?.mic?.readyState === 'live';
  const parts = {
    mode: local ? 'AI Live trên máy' : call?.mode ?? 'Preview',
    'cam-state': ready ? 'Bật' : 'Tắt',
    'ai-state': {
      IDLE: 'Chưa kết nối', CAMERA_STARTING: 'Đang mở camera', CAMERA_READY: 'Chưa kết nối',
      AI_CONNECTING: 'Đang kết nối', AI_LIVE: 'Đã kết nối', AI_RECONNECTING: 'Đang khôi phục',
      ERROR: 'Có lỗi', STOPPING: 'Đang dừng',
    }[state],
    tx: active && call.transmitting ? 'Đang gửi' : call && !call.closing ? 'Chưa xác nhận' : 'Tắt',
    'mic-state': microphone ? 'Bật' : 'Tắt',
    'rec-state': { recording: 'Đang ghi', paused: 'Tạm dừng' }[camera.recorder?.state] ?? 'Tắt',
  };
  if (local) {
    parts['ai-state'] = local.pending ? 'Đang đọc vở' : local.failed ? 'Ollama báo lỗi' : 'Ollama · Sẵn sàng';
    parts.tx = 'Nội bộ PC';
  } else if (localStarting) parts['ai-state'] = 'Đang kiểm tra Ollama';
  $('tx-label').textContent = local ? 'Đường truyền' : 'Video tới OpenAI';
  $('local').disabled = !ready || Boolean(call || local || localStarting) || !['CAMERA_READY', 'ERROR'].includes(state);
  $('local-auto').disabled = !local || ['observe', 'asked'].includes($('behavior').value);
  for (const [id, value] of Object.entries(parts)) $(id).textContent = value;
  $('tx').dataset.active = String(parts.tx === 'Đang gửi');
  $('off').hidden = ready;
  $('preview-on').disabled = ready || !['IDLE', 'ERROR'].includes(state);
  for (const id of ['live', 'silent']) $(id).disabled = Boolean(local || localStarting) || !ready || state === 'STOPPING' || state === 'AI_CONNECTING' || state === 'AI_RECONNECTING';
  $('live').textContent = call ? 'Chuyển AI Live' : 'Bắt đầu AI Live';
  $('silent').textContent = call ? 'Chuyển Silent AI Live' : 'Bắt đầu Silent AI Live';
  if (call?.mode === 'AI Live') $('live').disabled = true;
  if (call?.mode === 'Silent AI Live') $('silent').disabled = true;
  $('stop').disabled = state === 'IDLE' || state === 'STOPPING';
  $('mic').textContent = microphone ? 'Tắt mic' : 'Bật mic';
  $('mic').disabled = !active || call.mode !== 'AI Live' || busyMic;
  $('voice').textContent = call?.voice ? 'Tắt tiếng AI' : 'Bật tiếng AI';
  $('voice').disabled = !active;
  $('question').disabled = !active && !local;
  $('send').disabled = $('question').disabled || Boolean(local?.pending);
  $('camera').disabled = ready || state === 'CAMERA_STARTING';
  for (const id of ['profile', 'minutes', 'behavior']) $(id).disabled = Boolean(call || local || localStarting);
  $('photo').disabled = $('inspect').disabled = !ready;
  $('record').disabled = !ready || Boolean(camera.recorder);
  $('pause').disabled = !['recording', 'paused'].includes(camera.recorder?.state);
  $('pause').textContent = camera.recorder?.state === 'paused' ? 'Tiếp tục ghi' : 'Tạm dừng';
  $('record-stop').disabled = $('pause').disabled;
  $('control').disabled = !bridgeOn;
  displayUsage();
}
function displayUsage() {
  const startedAt = local?.createdAt ?? call?.createdAt;
  const elapsed = startedAt ? Math.max(0, Math.floor((Date.now() - startedAt) / 1000)) : lastSession?.elapsed ?? 0;
  $('duration').textContent = Math.floor(elapsed / 60) + ':' + String(elapsed % 60).padStart(2, '0');
  if (local) { $('cost').textContent = '0 USD API'; return; }
  const cost = usageCost(usage);
  $('cost').textContent = cost === null
    ? usage?.seconds != null ? usage.seconds + ' giây tính phí' : call ? 'Đợi dữ liệu' : 'Chưa có'
    : '≈ $' + cost.toFixed(3) + (lastSession?.finalized && !call ? '' : ' · tạm tính');
}

function transcript(role, text, continuous = false) {
  const element = $('transcript');
  const last = element.lastElementChild;
  if (continuous && last?.dataset.role === role && last?.dataset.continuous === 'true') last.lastChild.appendData(text);
  else {
    const row = document.createElement('div');
    row.dataset.role = role;
    row.dataset.continuous = String(continuous);
    const heading = document.createElement('strong');
    heading.textContent = role + ' · ';
    row.append(heading, document.createTextNode(text));
    element.append(row);
  }
  element.scrollTop = element.scrollHeight;
}
async function populateCameras() {
  const devices = await camera.list();
  const select = $('camera');
  const selected = camera.track?.getSettings().deviceId ?? select.value;
  select.replaceChildren(new Option('Mặc định', ''), ...devices.filter(item => item.id).map(item => new Option(item.label, item.id)));
  if (devices.some(item => item.id === selected)) select.value = selected;
}

async function startCamera(id = $('camera').value) {
  if (camera.ready || !['IDLE', 'ERROR'].includes(state)) throw new Error('Hãy dừng camera hiện tại trước.');
  if (!navigator.mediaDevices) throw new Error('Mở đúng địa chỉ loopback để dùng webcam.');
  notice();
  move('CAMERA_STARTING');
  try {
    if (!await camera.start(id)) return;
    move('CAMERA_READY');
    await populateCameras().catch(() => {});
  } catch (error) {
    if (state !== 'CAMERA_STARTING') return;
    move('ERROR');
    throw new Error(error.name === 'NotAllowedError' ? 'Quyền camera bị từ chối hoặc đang bị Windows chặn.' : error.message);
  }
}

function onCameraUpdate(message) {
  if (!camera.ready && (local || !['IDLE', 'CAMERA_STARTING', 'STOPPING', 'ERROR'].includes(state))) {
    void stop(true, 'Camera đã ngắt.');
  }
  if (typeof message === 'string') notice(message);
  addRecordings();
  render();
}

function addRecordings() {
  for (const recording of camera.recordings) {
    if (document.getElementById(recording.id)) continue;
    const container = document.createElement('div');
    container.id = recording.id;
    const player = document.createElement('video');
    player.controls = true;
    player.src = recording.url;
    const link = document.createElement('a');
    link.href = recording.url;
    link.download = 'mathcam-' + recording.id + (recording.mimeType.includes('mp4') ? '.mp4' : '.webm');
    link.textContent = 'Lưu video · ' + new Date(recording.startedAt).toLocaleTimeString('vi-VN');
    container.append(player, link);
    $('recordings').prepend(container);
  }
}

function reconcile(current) {
  if (call !== current || current.closing) return;
  const peerState = current.peer.connectionState;
  if (current.started && peerState === 'connected' && current.channel.readyState === 'open') {
    clearTimeout(current.reconnect);
    clearTimeout(current.startTimer);
    if (['AI_CONNECTING', 'AI_RECONNECTING'].includes(state)) move('AI_LIVE');
  } else if (peerState === 'failed' || peerState === 'closed') {
    void stop(false, 'Mất kết nối WebRTC. Camera Preview vẫn hoạt động.', true);
  } else if (state === 'AI_LIVE') {
    current.transmitting = false;
    move('AI_RECONNECTING');
    current.reconnect = setTimeout(() => {
      if (call === current) void stop(false, 'Không khôi phục được WebRTC. Anh có thể mở phiên mới.', true);
    }, 8500);
  }
}
function handleEvent(current, message) {
  if (call !== current) return;
  let event;
  try { event = JSON.parse(message.data); } catch { return; }
  switch (event.type) {
    case 'session.started':
      current.started = true;
      reconcile(current);
      break;
    case 'session.input_transcript.delta':
    case 'session.output_transcript.delta':
      if (typeof event.delta === 'string') transcript(event.type.includes('input') ? 'Anh (mic)' : 'Gia sư', event.delta, true);
      break;
    case 'session.usage.updated':
      usage = event.usage;
      displayUsage();
      break;
    case 'session.closed':
      usage = event.usage ?? usage;
      current.finalized = true;
      if (!current.closing) void stop(false, 'OpenAI đã kết thúc phiên. Preview vẫn hoạt động.');
      else current.closed?.();
      break;
    case 'error':
      notice('GPT-Live: ' + (event.error?.message ?? 'Lỗi phiên.'));
      if (!current.started && !current.closing) void stop(false, $('notice').textContent, true);
      break;
  }
}

async function startLive(mode) {
  if (!camera.ready || !['CAMERA_READY', 'ERROR'].includes(state) || call) return;
  const input = $('minutes');
  if (!input.reportValidity() || Number(input.value) > cap) return;
  const peer = new RTCPeerConnection();
  const channel = peer.createDataChannel('oai-events');
  const controller = new AbortController();
  const current = {
    mode, peer, channel, controller, signal: controller.signal, attempt: crypto.randomUUID(),
    createdAt: Date.now(), voice: false, transmitting: false,
  };
  channel.addEventListener('message', event => handleEvent(current, event));
  channel.addEventListener('open', () => reconcile(current));
  channel.addEventListener('close', () => {
    if (call === current && !current.closing) void stop(false, 'Đã ngắt kênh sự kiện GPT-Live.', true);
  });
  peer.addEventListener('connectionstatechange', () => reconcile(current));
  peer.addEventListener('track', event => {
    if (event.track.kind === 'audio' && call === current && !current.closing) {
      $('audio').srcObject = new MediaStream([event.track]);
    }
  });
  call = current;
  usage = undefined;
  $('transcript').replaceChildren();
  notice();
  move('AI_CONNECTING');
  current.startTimer = setTimeout(() => {
    if (call === current) void stop(false, 'Hết thời gian bắt tay với GPT-Live.', true);
  }, 28500);
  try {
    const sdp = await offer(current, camera.track, $('profile').value);
    current.posted = true;
    const response = await api('/api/live/start', {
      attempt: current.attempt, seconds: Number(input.value) * 60, behavior: $('behavior').value, sdp,
    }, { signal: current.signal });
    current.signal.throwIfAborted();
    current.sessionId = response.sessionId;
    current.deadline = response.deadline;
    current.limit = setTimeout(() => {
      if (call === current) void stop(false, 'Đã đạt giới hạn thời lượng phiên.');
    }, Math.max(0, current.deadline - Date.now()));
    await peer.setRemoteDescription({ type: 'answer', sdp: response.sdp });
    current.heartbeat = setInterval(async () => {
      if (call !== current || current.closing) return;
      try { await api('/api/live/heartbeat', { attempt: current.attempt }, { signal: AbortSignal.timeout(4000) }); }
      catch {
        if (call === current && !current.closing) void stop(false, 'Mất kết nối tới server MathCam.', true);
      }
    }, 10000);
  } catch (error) {
    if (call === current && !current.closing) await stop(false, error.message, true);
  }
}

function cutMic(current) {
  current.micEpoch = (current.micEpoch ?? 0) + 1;
  current.mic?.stop();
  current.mic = undefined;
  if (current.audio && current.silence) return current.audio.replaceTrack(current.silence).catch(() => {});
  return Promise.resolve();
}

async function switchMode(mode) {
  if (!call) return startLive(mode);
  const current = call;
  if (state !== 'AI_LIVE') return;
  current.mode = mode;
  if (mode === 'Silent AI Live') {
    current.voice = false;
    $('audio').muted = true;
    await cutMic(current);
  }
  render();
}
async function toggleMic() {
  const current = call;
  if (!current || current.mode !== 'AI Live' || state !== 'AI_LIVE' || busyMic) return;
  if (current.mic) {
    await cutMic(current);
    render();
    return;
  }
  busyMic = true;
  const epoch = current.micEpoch ?? 0;
  render();
  let track;
  try {
    [track] = (await navigator.mediaDevices.getUserMedia({ audio: true, video: false })).getAudioTracks();
    if (call !== current || current.closing || current.mode !== 'AI Live' || (current.micEpoch ?? 0) !== epoch) {
      track.stop();
      return;
    }
    current.mic = track;
    track.addEventListener('ended', async () => {
      if (current.mic === track) await cutMic(current);
      render();
    }, { once: true });
    await current.audio.replaceTrack(track);
  } catch {
    track?.stop();
    if (current.mic === track) current.mic = undefined;
    notice('Không bật được mic. Anh vẫn có thể gõ câu hỏi.');
  } finally {
    busyMic = false;
    render();
  }
}

function endLocal() {
  local?.watch.close();
  local?.pending?.abort();
  local = undefined;
  $('local-auto').checked = false;
}

async function startLocal() {
  if (!camera.ready || local || call || localStarting) return;
  const input = $('minutes');
  if (!input.reportValidity()) return;
  const track = camera.track;
  localStarting = true;
  render();
  try {
    const status = await api('/api/local/status');
    if (!camera.ready || camera.track !== track || state === 'STOPPING') return;
    if (!status.ready) throw new Error(status.error);
    const current = { createdAt: Date.now() };
    current.watch = watchCamera({
      video: $('preview'),
      capture: full => camera.canvas(full ? 1600 : 720).toDataURL('image/jpeg', full ? 0.90 : 0.72),
      auto: () => local === current && $('local-auto').checked && !$('local-auto').disabled && !current.pending,
      onAuto: question => {
        if (local !== current || current.pending) return false;
        void askLocal(current, question, true);
        return true;
      },
      stop: () => {
        if (local !== current) return;
        endLocal();
        notice('Đã hết thời lượng AI trên máy. Preview vẫn hoạt động.');
        render();
      },
      intervalMs: Number(input.value) * 60000,
    });
    local = current;
    $('transcript').replaceChildren();
    notice(status.model + ' · Hướng webcam xuống vở rồi gõ câu hỏi.');
  } finally { localStarting = false; render(); }
}

async function askLocal(current, question, automatic = false) {
  if (current.pending) return;
  const controller = new AbortController();
  current.pending = controller;
  current.failed = false;
  if (!automatic) transcript('Anh', question);
  render();
  try {
    const response = await post('/api/local/ask', {
      frames: current.watch.frames(), question, automatic,
      previous: current.previous, behavior: $('behavior').value,
    }, { signal: controller.signal });
    if ($('transcript').lastElementChild) $('transcript').lastElementChild.dataset.continuous = 'false';
    const answer = await localReply(response, text => {
      if (local !== current) return;
      transcript('Gia sư trên máy', text, true);
    }, automatic);
    if (local !== current) return;
    if (answer) current.previous = { question, answer };
    else if (!automatic) notice('Model chưa trả lời. Giữ vở yên và thử lại.');
  } catch (error) {
    if (local === current && !controller.signal.aborted) {
      current.failed = true;
      $('local-auto').checked = false;
      notice(error.message);
    }
  } finally { current.pending = undefined; render(); }
}

async function stop(closeCamera, message = '', isError = false) {
  if (state === 'STOPPING' || state === 'IDLE') return;
  const current = call;
  endLocal();
  move('STOPPING');
  if (closeCamera) camera.stop();
  if (current) {
    current.closing = true;
    current.controller.abort();
    current.transmitting = false;
    void cutMic(current);
    void current.video?.replaceTrack(null).catch(() => {});
    current.silence?.stop();
    void current.audioContext?.close().catch(() => {});
    $('audio').muted = true;
    $('audio').srcObject = null;
    for (const timer of ['limit', 'reconnect', 'startTimer', 'heartbeat']) clearTimeout(current[timer]);
    render();
    if (current.started && !current.finalized && current.channel.readyState === 'open') {
      await new Promise(resolve => {
        const timeout = setTimeout(resolve, 1500);
        current.closed = () => { clearTimeout(timeout); resolve(); };
        try { sendEvent(current.channel, 'session.close'); } catch { current.closed(); }
      });
    }
    current.channel.close();
    current.peer.close();
    if (current.posted) {
      try {
        await api('/api/live/stop', { attempt: current.attempt, finalized: Boolean(current.finalized) },
          { signal: AbortSignal.timeout(12000), keepalive: true });
      } catch { message ||= 'Media đã tắt. Chưa xác nhận được việc đóng phiên phía OpenAI.'; }
    }
    lastSession = {
      sessionId: current.sessionId, startedAt: new Date(current.createdAt).toISOString(),
      endedAt: new Date().toISOString(), elapsed: Math.floor((Date.now() - current.createdAt) / 1000),
      finalized: Boolean(current.finalized), usage,
    };
    if (current.started && !current.finalized) message ||= 'Đã ngắt media. Chưa nhận được số liệu cuối từ OpenAI.';
    call = undefined;
  }
  move(isError ? 'ERROR' : camera.ready ? 'CAMERA_READY' : 'IDLE');
  notice(message);
}

function metadata() {
  return {
    state, mode: local ? 'AI Live trên máy' : call?.mode ?? 'Preview', camera: camera.ready, cameraSettings: camera.track?.getSettings(),
    microphone: call?.mic?.readyState === 'live', videoTransmitting: Boolean(call?.transmitting),
    peerState: call?.peer.connectionState ?? 'closed', sessionId: call?.sessionId,
    startedAt: call ? new Date(call.createdAt).toISOString() : null,
    deadline: call?.deadline ?? null, model: call?.sessionId ? 'gpt-live-1.2' : null,
    recording: camera.recorder?.state ?? 'inactive', usage, lastSession,
  };
}

const recordingMetadata = recording => {
  if (!recording) return { available: false, location: 'browser-tab' };
  const { url, ...summary } = recording;
  return { available: true, location: 'browser-tab', ...summary };
};

async function toolCall(tool, args) {
  const snapshot = (full = false) => camera.snap({ full, keep: true });
  const live = Boolean(call?.started && !call.closing && call.peer.connectionState === 'connected');
  const compare = () => camera.compare(camera.frame(args.before), camera.frame(args.after));
  switch (tool) {
    case 'list_cameras': return camera.list();
    case 'connect_camera': {
      if (!camera.ready) throw new Error('Mở Preview trong trình duyệt để cấp quyền camera.');
      if (args.id && camera.track.getSettings().deviceId !== args.id) throw new Error('Chọn camera khác trong giao diện MathCam.');
      return metadata();
    }
    case 'disconnect_camera': await stop(true); return metadata();
    case 'get_camera_status':
    case 'get_live_session_status':
    case 'get_live_session_metadata': return metadata();
    case 'capture_photo':
    case 'get_math_work_snapshot': return snapshot(true);
    case 'get_latest_frame': return snapshot();
    case 'get_frame_by_id': return camera.frame(args.id);
    case 'get_recent_frames':
    case 'get_recent_visual_context': return camera.recent(args.limit, 0, args.images);
    case 'get_latest_live_frame':
      if (!live) throw new Error('Không có phiên AI Live đang kết nối.');
      return snapshot();
    case 'get_recent_live_frames': return live ? camera.recent(args.limit, call.createdAt, args.images) : [];
    case 'crop_frame':
    case 'get_document_region': return camera.edit(camera.frame(args.id), { region: args.region });
    case 'enhance_frame': return camera.edit(camera.frame(args.id), { enhance: true });
    case 'compare_frames':
    case 'get_changed_regions': return compare();
    case 'start_recording': camera.record(call?.sessionId); break;
    case 'pause_recording':
      if (camera.recorder?.state !== 'recording') throw new Error('Không có video đang ghi.');
      camera.recorder.pause(); break;
    case 'resume_recording':
      if (camera.recorder?.state !== 'paused') throw new Error('Ghi hình chưa tạm dừng.');
      camera.recorder.resume(); break;
    case 'stop_recording':
      if (!['recording', 'paused'].includes(camera.recorder?.state)) throw new Error('Không có video đang ghi.');
      await new Promise(resolve => {
        camera.recorder.addEventListener('stop', resolve, { once: true });
        camera.recorder.stop();
      });
      break;
    case 'get_recording_status': return { state: camera.recorder?.state ?? 'inactive' };
    case 'get_recording_metadata': return recordingMetadata(args.id ? camera.recordings.find(item => item.id === args.id) : camera.recordings.at(-1));
    case 'get_live_session_recording': {
      const id = args.id ?? call?.sessionId ?? lastSession?.sessionId;
      return recordingMetadata(id && camera.recordings.findLast(item => item.liveSessionId === id));
    }
    default: throw new Error('Công cụ MCP không hợp lệ.');
  }
  return { state: camera.recorder?.state ?? 'inactive', latest: recordingMetadata(camera.recordings.at(-1)) };
}

async function pollBridge() {
  if (!bridgeOn || bridgeWorking) return;
  bridgeWorking = true;
  const version = bridgeVersion;
  try {
    const command = await api('/bridge/poll', {}, { signal: AbortSignal.timeout(2000) });
    if (!command.tool || !bridgeOn || bridgeVersion !== version) return;
    let result;
    try { result = { value: await toolCall(command.tool, command.args ?? {}) }; }
    catch (error) { result = { error: error.message }; }
    if (bridgeOn && bridgeVersion === version) {
      await api('/bridge/reply', { id: command.id, result }, { signal: AbortSignal.timeout(3000) });
    }
  } catch (error) {
    if (version !== bridgeVersion) return;
    bridgeOn = $('mcp').checked = $('control').checked = false;
    camera.frames = [];
    notice(error.message);
    render();
  } finally { bridgeWorking = false; }
}

const action = (id, handler, event = 'click') => $(id).addEventListener(event, async e => {
  e.preventDefault?.();
  try { await handler(); } catch (error) { notice(error.message); }
});

action('preview-on', () => startCamera());
action('local', startLocal);
action('live', () => switchMode('AI Live'));
action('silent', () => switchMode('Silent AI Live'));
action('stop', () => stop(true));
action('mic', toggleMic);
action('voice', async () => {
  if (!call || state !== 'AI_LIVE') return;
  call.voice = !call.voice;
  $('audio').muted = !call.voice;
  if (call.voice) void $('audio').play().catch(() => notice('Trình duyệt chưa phát được tiếng AI.'));
  render();
});
action('ask', () => {
  const question = $('question').value.trim();
  if (!question) return;
  if (local && !local.pending) { $('question').value = ''; return askLocal(local, question); }
  if (state !== 'AI_LIVE') return;
  sendEvent(call.channel, 'session.thinking.append', questionEvent(question));
  transcript('Anh', question);
  $('question').value = '';
}, 'submit');
action('photo', () => {
  const { image, id } = camera.snap({ full: true });
  const link = document.createElement('a');
  link.href = image;
  link.download = 'mathcam-' + id + '.jpg';
  link.click();
});
action('inspect', async () => {
  const { image } = camera.snap({ full: true });
  $('inspect').disabled = true;
  try {
    const result = await api('/api/still', { image }, { signal: AbortSignal.timeout(28000) });
    transcript('Đọc ảnh tĩnh', result.text);
  } finally { render(); }
});
action('record', () => camera.record(call?.sessionId));
action('pause', () => camera.recorder?.state === 'recording' ? camera.recorder.pause() : camera.recorder?.resume());
action('record-stop', () => camera.recorder?.stop());
$('mcp').addEventListener('change', async () => {
  ++bridgeVersion;
  try {
    if ($('mcp').checked) {
      await api('/bridge/enable', { control: false });
      bridgeOn = true;
    } else {
      bridgeOn = false;
      $('control').checked = false;
      camera.frames = [];
      await api('/bridge/disable');
    }
  } catch (error) { bridgeOn = $('mcp').checked = false; notice(error.message); }
  render();
});
$('control').addEventListener('change', async () => {
  try { await api('/bridge/enable', { control: $('control').checked }); }
  catch (error) { $('control').checked = false; notice(error.message); }
});

navigator.mediaDevices?.addEventListener('devicechange', () => void populateCameras().catch(() => {}));
$('preview').addEventListener('loadeddata', render);
setInterval(async () => {
  const current = call;
  if (state === 'AI_LIVE' && current?.video && !current.readingStats) {
    current.readingStats = true;
    try {
      const counters = await videoCounters(current.video);
      if (call === current && !current.closing && state === 'AI_LIVE') {
        current.transmitting = counters.bytes > (current.counters?.bytes ?? 0)
          && counters.frames > (current.counters?.frames ?? 0);
        current.counters = counters;
      }
    } catch { current.transmitting = false; }
    finally { current.readingStats = false; }
  }
  render();
}, 1000);
setInterval(pollBridge, 450);
setInterval(() => {
  if (bridgeOn && camera.ready) {
    try { camera.snap({ keep: true }); } catch { /* The first frame may still be loading. */ }
  }
}, 1000);
window.addEventListener('pagehide', event => {
  endLocal();
  if (call) navigator.sendBeacon('/api/live/stop', new Blob([JSON.stringify({ client, attempt: call.attempt })], { type: 'application/json' }));
  if (bridgeOn) navigator.sendBeacon('/bridge/disable', new Blob([JSON.stringify({ client })], { type: 'application/json' }));
  call?.mic?.stop();
  call?.silence?.stop();
  void call?.audioContext?.close().catch(() => {});
  call?.peer.close();
  camera.stop();
  if (event.persisted) { call = undefined; state = 'IDLE'; bridgeOn = $('mcp').checked = $('control').checked = false; render(); }
});
void api('/api/settings').then(settings => {
  cap = settings.cap;
  $('minutes').max = cap;
  $('minutes').value = Math.min(10, cap);
  $('inspect').hidden = !settings.still;
  $('live').hidden = $('silent').hidden = !settings.cloud;
  if (settings.cloud) $('session-help').textContent += ' AI Live qua OpenAI có phí riêng khi anh bấm bắt đầu.';
}).catch(() => {});
void populateCameras().catch(() => {});
render();
import { Camera } from './camera.js';
import { transitions, offer, sendEvent, questionEvent, videoCounters, usageCost } from './rtc.js';

const $ = id => document.getElementById(id);
const client = crypto.randomUUID();
const camera = new Camera($('preview'), onCameraUpdate);
const api = async (path, data = {}, options = {}) => {
  const response = await fetch(path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...data, client }), ...options,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
};

let state = 'IDLE';
let call;
let cap = 30;
let usage;
let lastSession;
let bridgeOn = false;
let bridgeWorking = false;
let bridgeVersion = 0;
let busyMic = false;

function notice(message = '') { $('notice').textContent = message; }
function move(next) {
  if (!transitions[state].includes(next)) throw new Error('Invalid transition: ' + state + ' → ' + next);
  state = next;
  render();
}
function render() {
  const ready = camera.ready;
  const active = state === 'AI_LIVE';
  const microphone = call?.mic?.readyState === 'live';
  const parts = {
    mode: call?.mode ?? 'Preview',
    'cam-state': ready ? 'Bật' : 'Tắt',
    'ai-state': {
      IDLE: 'Chưa kết nối', CAMERA_STARTING: 'Đang mở camera', CAMERA_READY: 'Chưa kết nối',
      AI_CONNECTING: 'Đang kết nối', AI_LIVE: 'Đã kết nối', AI_RECONNECTING: 'Đang khôi phục',
      ERROR: 'Có lỗi', STOPPING: 'Đang dừng',
    }[state],
    tx: active && call.transmitting ? 'Đang gửi' : call && !call.closing ? 'Chưa xác nhận' : 'Tắt',
    'mic-state': microphone ? 'Bật' : 'Tắt',
    'rec-state': { recording: 'Đang ghi', paused: 'Tạm dừng' }[camera.recorder?.state] ?? 'Tắt',
  };
  for (const [id, value] of Object.entries(parts)) $(id).textContent = value;
  $('tx').dataset.active = String(parts.tx === 'Đang gửi');
  $('off').hidden = ready;
  $('preview-on').disabled = ready || !['IDLE', 'ERROR'].includes(state);
  for (const id of ['live', 'silent']) $(id).disabled = !ready || state === 'STOPPING' || state === 'AI_CONNECTING' || state === 'AI_RECONNECTING';
  $('live').textContent = call ? 'Chuyển AI Live' : 'Bắt đầu AI Live';
  $('silent').textContent = call ? 'Chuyển Silent AI Live' : 'Bắt đầu Silent AI Live';
  if (call?.mode === 'AI Live') $('live').disabled = true;
  if (call?.mode === 'Silent AI Live') $('silent').disabled = true;
  $('stop').disabled = state === 'IDLE' || state === 'STOPPING';
  $('mic').textContent = microphone ? 'Tắt mic' : 'Bật mic';
  $('mic').disabled = !active || call.mode !== 'AI Live' || busyMic;
  $('voice').textContent = call?.voice ? 'Tắt tiếng AI' : 'Bật tiếng AI';
  $('voice').disabled = !active;
  $('question').disabled = $('send').disabled = !active;
  $('camera').disabled = ready || state === 'CAMERA_STARTING';
  for (const id of ['profile', 'minutes', 'behavior']) $(id).disabled = Boolean(call);
  $('photo').disabled = $('inspect').disabled = !ready;
  $('record').disabled = !ready || Boolean(camera.recorder);
  $('pause').disabled = !['recording', 'paused'].includes(camera.recorder?.state);
  $('pause').textContent = camera.recorder?.state === 'paused' ? 'Tiếp tục ghi' : 'Tạm dừng';
  $('record-stop').disabled = $('pause').disabled;
  $('control').disabled = !bridgeOn;
  displayUsage();
}
function displayUsage() {
  const elapsed = call ? Math.max(0, Math.floor((Date.now() - call.createdAt) / 1000)) : lastSession?.elapsed ?? 0;
  $('duration').textContent = Math.floor(elapsed / 60) + ':' + String(elapsed % 60).padStart(2, '0');
  const cost = usageCost(usage);
  $('cost').textContent = cost === null
    ? usage?.seconds != null ? usage.seconds + ' giây tính phí' : call ? 'Đợi dữ liệu' : 'Chưa có'
    : '≈ $' + cost.toFixed(3) + (lastSession?.finalized && !call ? '' : ' · tạm tính');
}

function transcript(role, text, continuous = false) {
  const element = $('transcript');
  const last = element.lastElementChild;
  if (continuous && last?.dataset.role === role && last?.dataset.continuous === 'true') last.lastChild.appendData(text);
  else {
    const row = document.createElement('div');
    row.dataset.role = role;
    row.dataset.continuous = String(continuous);
    const heading = document.createElement('strong');
    heading.textContent = role + ' · ';
    row.append(heading, document.createTextNode(text));
    element.append(row);
  }
  element.scrollTop = element.scrollHeight;
}
async function populateCameras() {
  const devices = await camera.list();
  const select = $('camera');
  const selected = camera.track?.getSettings().deviceId ?? select.value;
  select.replaceChildren(new Option('Mặc định', ''), ...devices.filter(item => item.id).map(item => new Option(item.label, item.id)));
  if (devices.some(item => item.id === selected)) select.value = selected;
}

async function startCamera(id = $('camera').value) {
  if (camera.ready || !['IDLE', 'ERROR'].includes(state)) throw new Error('Hãy dừng camera hiện tại trước.');
  if (!navigator.mediaDevices) throw new Error('Mở đúng địa chỉ loopback để dùng webcam.');
  notice();
  move('CAMERA_STARTING');
  try {
    if (!await camera.start(id)) return;
    move('CAMERA_READY');
    await populateCameras().catch(() => {});
  } catch (error) {
    if (state !== 'CAMERA_STARTING') return;
    move('ERROR');
    throw new Error(error.name === 'NotAllowedError' ? 'Quyền camera bị từ chối hoặc đang bị Windows chặn.' : error.message);
  }
}

function onCameraUpdate(message) {
  if (!camera.ready && !['IDLE', 'CAMERA_STARTING', 'STOPPING', 'ERROR'].includes(state)) {
    void stop(true, 'Camera đã ngắt.');
  }
  if (typeof message === 'string') notice(message);
  addRecordings();
  render();
}

function addRecordings() {
  for (const recording of camera.recordings) {
    if (document.getElementById(recording.id)) continue;
    const container = document.createElement('div');
    container.id = recording.id;
    const player = document.createElement('video');
    player.controls = true;
    player.src = recording.url;
    const link = document.createElement('a');
    link.href = recording.url;
    link.download = 'mathcam-' + recording.id + (recording.mimeType.includes('mp4') ? '.mp4' : '.webm');
    link.textContent = 'Lưu video · ' + new Date(recording.startedAt).toLocaleTimeString('vi-VN');
    container.append(player, link);
    $('recordings').prepend(container);
  }
}

function reconcile(current) {
  if (call !== current || current.closing) return;
  const peerState = current.peer.connectionState;
  if (current.started && peerState === 'connected' && current.channel.readyState === 'open') {
    clearTimeout(current.reconnect);
    clearTimeout(current.startTimer);
    if (['AI_CONNECTING', 'AI_RECONNECTING'].includes(state)) move('AI_LIVE');
  } else if (peerState === 'failed' || peerState === 'closed') {
    void stop(false, 'Mất kết nối WebRTC. Camera Preview vẫn hoạt động.', true);
  } else if (state === 'AI_LIVE') {
    current.transmitting = false;
    move('AI_RECONNECTING');
    current.reconnect = setTimeout(() => {
      if (call === current) void stop(false, 'Không khôi phục được WebRTC. Anh có thể mở phiên mới.', true);
    }, 8500);
  }
}
function handleEvent(current, message) {
  if (call !== current) return;
  let event;
  try { event = JSON.parse(message.data); } catch { return; }
  switch (event.type) {
    case 'session.started':
      current.started = true;
      reconcile(current);
      break;
    case 'session.input_transcript.delta':
    case 'session.output_transcript.delta':
      if (typeof event.delta === 'string') transcript(event.type.includes('input') ? 'Anh (mic)' : 'Gia sư', event.delta, true);
      break;
    case 'session.usage.updated':
      usage = event.usage;
      displayUsage();
      break;
    case 'session.closed':
      usage = event.usage ?? usage;
      current.finalized = true;
      if (!current.closing) void stop(false, 'OpenAI đã kết thúc phiên. Preview vẫn hoạt động.');
      else current.closed?.();
      break;
    case 'error':
      notice('GPT-Live: ' + (event.error?.message ?? 'Lỗi phiên.'));
      if (!current.started && !current.closing) void stop(false, $('notice').textContent, true);
      break;
  }
}

async function startLive(mode) {
  if (!camera.ready || !['CAMERA_READY', 'ERROR'].includes(state) || call) return;
  const input = $('minutes');
  if (!input.reportValidity() || Number(input.value) > cap) return;
  const peer = new RTCPeerConnection();
  const channel = peer.createDataChannel('oai-events');
  const controller = new AbortController();
  const current = {
    mode, peer, channel, controller, signal: controller.signal, attempt: crypto.randomUUID(),
    createdAt: Date.now(), voice: false, transmitting: false,
  };
  channel.addEventListener('message', event => handleEvent(current, event));
  channel.addEventListener('open', () => reconcile(current));
  channel.addEventListener('close', () => {
    if (call === current && !current.closing) void stop(false, 'Đã ngắt kênh sự kiện GPT-Live.', true);
  });
  peer.addEventListener('connectionstatechange', () => reconcile(current));
  peer.addEventListener('track', event => {
    if (event.track.kind === 'audio' && call === current && !current.closing) {
      $('audio').srcObject = new MediaStream([event.track]);
    }
  });
  call = current;
  usage = undefined;
  $('transcript').replaceChildren();
  notice();
  move('AI_CONNECTING');
  current.startTimer = setTimeout(() => {
    if (call === current) void stop(false, 'Hết thời gian bắt tay với GPT-Live.', true);
  }, 28500);
  try {
    const sdp = await offer(current, camera.track, $('profile').value);
    current.posted = true;
    const response = await api('/api/live/start', {
      attempt: current.attempt, seconds: Number(input.value) * 60, behavior: $('behavior').value, sdp,
    }, { signal: current.signal });
    current.signal.throwIfAborted();
    current.sessionId = response.sessionId;
    current.deadline = response.deadline;
    current.limit = setTimeout(() => {
      if (call === current) void stop(false, 'Đã đạt giới hạn thời lượng phiên.');
    }, Math.max(0, current.deadline - Date.now()));
    await peer.setRemoteDescription({ type: 'answer', sdp: response.sdp });
    current.heartbeat = setInterval(async () => {
      if (call !== current || current.closing) return;
      try { await api('/api/live/heartbeat', { attempt: current.attempt }, { signal: AbortSignal.timeout(4000) }); }
      catch {
        if (call === current && !current.closing) void stop(false, 'Mất kết nối tới server MathCam.', true);
      }
    }, 10000);
  } catch (error) {
    if (call === current && !current.closing) await stop(false, error.message, true);
  }
}

function cutMic(current) {
  current.micEpoch = (current.micEpoch ?? 0) + 1;
  current.mic?.stop();
  current.mic = undefined;
  if (current.audio && current.silence) return current.audio.replaceTrack(current.silence).catch(() => {});
  return Promise.resolve();
}

async function switchMode(mode) {
  if (!call) return startLive(mode);
  const current = call;
  if (state !== 'AI_LIVE') return;
  current.mode = mode;
  if (mode === 'Silent AI Live') {
    current.voice = false;
    $('audio').muted = true;
    await cutMic(current);
  }
  render();
}
async function toggleMic() {
  const current = call;
  if (!current || current.mode !== 'AI Live' || state !== 'AI_LIVE' || busyMic) return;
  if (current.mic) {
    await cutMic(current);
    render();
    return;
  }
  busyMic = true;
  const epoch = current.micEpoch ?? 0;
  render();
  let track;
  try {
    [track] = (await navigator.mediaDevices.getUserMedia({ audio: true, video: false })).getAudioTracks();
    if (call !== current || current.closing || current.mode !== 'AI Live' || (current.micEpoch ?? 0) !== epoch) {
      track.stop();
      return;
    }
    current.mic = track;
    track.addEventListener('ended', async () => {
      if (current.mic === track) await cutMic(current);
      render();
    }, { once: true });
    await current.audio.replaceTrack(track);
  } catch {
    track?.stop();
    if (current.mic === track) current.mic = undefined;
    notice('Không bật được mic. Anh vẫn có thể gõ câu hỏi.');
  } finally {
    busyMic = false;
    render();
  }
}

async function stop(closeCamera, message = '', isError = false) {
  if (state === 'STOPPING' || state === 'IDLE') return;
  const current = call;
  move('STOPPING');
  if (closeCamera) camera.stop();
  if (current) {
    current.closing = true;
    current.controller.abort();
    current.transmitting = false;
    void cutMic(current);
    void current.video?.replaceTrack(null).catch(() => {});
    current.silence?.stop();
    void current.audioContext?.close().catch(() => {});
    $('audio').muted = true;
    $('audio').srcObject = null;
    for (const timer of ['limit', 'reconnect', 'startTimer', 'heartbeat']) clearTimeout(current[timer]);
    render();
    if (current.started && !current.finalized && current.channel.readyState === 'open') {
      await new Promise(resolve => {
        const timeout = setTimeout(resolve, 1500);
        current.closed = () => { clearTimeout(timeout); resolve(); };
        try { sendEvent(current.channel, 'session.close'); } catch { current.closed(); }
      });
    }
    current.channel.close();
    current.peer.close();
    if (current.posted) {
      try {
        await api('/api/live/stop', { attempt: current.attempt, finalized: Boolean(current.finalized) },
          { signal: AbortSignal.timeout(12000), keepalive: true });
      } catch { message ||= 'Media đã tắt. Chưa xác nhận được việc đóng phiên phía OpenAI.'; }
    }
    lastSession = {
      sessionId: current.sessionId, startedAt: new Date(current.createdAt).toISOString(),
      endedAt: new Date().toISOString(), elapsed: Math.floor((Date.now() - current.createdAt) / 1000),
      finalized: Boolean(current.finalized), usage,
    };
    if (current.started && !current.finalized) message ||= 'Đã ngắt media. Chưa nhận được số liệu cuối từ OpenAI.';
    call = undefined;
  }
  move(isError ? 'ERROR' : camera.ready ? 'CAMERA_READY' : 'IDLE');
  notice(message);
}

function metadata() {
  return {
    state, mode: call?.mode ?? 'Preview', camera: camera.ready, cameraSettings: camera.track?.getSettings(),
    microphone: call?.mic?.readyState === 'live', videoTransmitting: Boolean(call?.transmitting),
    peerState: call?.peer.connectionState ?? 'closed', sessionId: call?.sessionId,
    startedAt: call ? new Date(call.createdAt).toISOString() : null,
    deadline: call?.deadline ?? null, model: call?.sessionId ? 'gpt-live-1.2' : null,
    recording: camera.recorder?.state ?? 'inactive', usage, lastSession,
  };
}

const recordingMetadata = recording => {
  if (!recording) return { available: false, location: 'browser-tab' };
  const { url, ...summary } = recording;
  return { available: true, location: 'browser-tab', ...summary };
};

async function toolCall(tool, args) {
  const snapshot = (full = false) => camera.snap({ full, keep: true });
  const live = Boolean(call?.started && !call.closing && call.peer.connectionState === 'connected');
  const compare = () => camera.compare(camera.frame(args.before), camera.frame(args.after));
  switch (tool) {
    case 'list_cameras': return camera.list();
    case 'connect_camera': {
      if (!camera.ready) throw new Error('Mở Preview trong trình duyệt để cấp quyền camera.');
      if (args.id && camera.track.getSettings().deviceId !== args.id) throw new Error('Chọn camera khác trong giao diện MathCam.');
      return metadata();
    }
    case 'disconnect_camera': await stop(true); return metadata();
    case 'get_camera_status':
    case 'get_live_session_status':
    case 'get_live_session_metadata': return metadata();
    case 'capture_photo':
    case 'get_math_work_snapshot': return snapshot(true);
    case 'get_latest_frame': return snapshot();
    case 'get_frame_by_id': return camera.frame(args.id);
    case 'get_recent_frames':
    case 'get_recent_visual_context': return camera.recent(args.limit, 0, args.images);
    case 'get_latest_live_frame':
      if (!live) throw new Error('Không có phiên AI Live đang kết nối.');
      return snapshot();
    case 'get_recent_live_frames': return live ? camera.recent(args.limit, call.createdAt, args.images) : [];
    case 'crop_frame':
    case 'get_document_region': return camera.edit(camera.frame(args.id), { region: args.region });
    case 'enhance_frame': return camera.edit(camera.frame(args.id), { enhance: true });
    case 'compare_frames':
    case 'get_changed_regions': return compare();
    case 'start_recording': camera.record(call?.sessionId); break;
    case 'pause_recording':
      if (camera.recorder?.state !== 'recording') throw new Error('Không có video đang ghi.');
      camera.recorder.pause(); break;
    case 'resume_recording':
      if (camera.recorder?.state !== 'paused') throw new Error('Ghi hình chưa tạm dừng.');
      camera.recorder.resume(); break;
    case 'stop_recording':
      if (!['recording', 'paused'].includes(camera.recorder?.state)) throw new Error('Không có video đang ghi.');
      await new Promise(resolve => {
        camera.recorder.addEventListener('stop', resolve, { once: true });
        camera.recorder.stop();
      });
      break;
    case 'get_recording_status': return { state: camera.recorder?.state ?? 'inactive' };
    case 'get_recording_metadata': return recordingMetadata(args.id ? camera.recordings.find(item => item.id === args.id) : camera.recordings.at(-1));
    case 'get_live_session_recording': {
      const id = args.id ?? call?.sessionId ?? lastSession?.sessionId;
      return recordingMetadata(id && camera.recordings.findLast(item => item.liveSessionId === id));
    }
    default: throw new Error('Công cụ MCP không hợp lệ.');
  }
  return { state: camera.recorder?.state ?? 'inactive', latest: recordingMetadata(camera.recordings.at(-1)) };
}

async function pollBridge() {
  if (!bridgeOn || bridgeWorking) return;
  bridgeWorking = true;
  const version = bridgeVersion;
  try {
    const command = await api('/bridge/poll', {}, { signal: AbortSignal.timeout(2000) });
    if (!command.tool || !bridgeOn || bridgeVersion !== version) return;
    let result;
    try { result = { value: await toolCall(command.tool, command.args ?? {}) }; }
    catch (error) { result = { error: error.message }; }
    if (bridgeOn && bridgeVersion === version) {
      await api('/bridge/reply', { id: command.id, result }, { signal: AbortSignal.timeout(3000) });
    }
  } catch (error) {
    if (version !== bridgeVersion) return;
    bridgeOn = $('mcp').checked = $('control').checked = false;
    camera.frames = [];
    notice(error.message);
    render();
  } finally { bridgeWorking = false; }
}

const action = (id, handler, event = 'click') => $(id).addEventListener(event, async e => {
  e.preventDefault?.();
  try { await handler(); } catch (error) { notice(error.message); }
});

action('preview-on', () => startCamera());
action('live', () => switchMode('AI Live'));
action('silent', () => switchMode('Silent AI Live'));
action('stop', () => stop(true));
action('mic', toggleMic);
action('voice', async () => {
  if (!call || state !== 'AI_LIVE') return;
  call.voice = !call.voice;
  $('audio').muted = !call.voice;
  if (call.voice) void $('audio').play().catch(() => notice('Trình duyệt chưa phát được tiếng AI.'));
  render();
});
action('ask', () => {
  const question = $('question').value.trim();
  if (!question || state !== 'AI_LIVE') return;
  sendEvent(call.channel, 'session.thinking.append', questionEvent(question));
  transcript('Anh', question);
  $('question').value = '';
}, 'submit');
action('photo', () => {
  const { image, id } = camera.snap({ full: true });
  const link = document.createElement('a');
  link.href = image;
  link.download = 'mathcam-' + id + '.jpg';
  link.click();
});
action('inspect', async () => {
  const { image } = camera.snap({ full: true });
  $('inspect').disabled = true;
  try {
    const result = await api('/api/still', { image }, { signal: AbortSignal.timeout(28000) });
    transcript('Đọc ảnh tĩnh', result.text);
  } finally { render(); }
});
action('record', () => camera.record(call?.sessionId));
action('pause', () => camera.recorder?.state === 'recording' ? camera.recorder.pause() : camera.recorder?.resume());
action('record-stop', () => camera.recorder?.stop());
$('mcp').addEventListener('change', async () => {
  ++bridgeVersion;
  try {
    if ($('mcp').checked) {
      await api('/bridge/enable', { control: false });
      bridgeOn = true;
    } else {
      bridgeOn = false;
      $('control').checked = false;
      camera.frames = [];
      await api('/bridge/disable');
    }
  } catch (error) { bridgeOn = $('mcp').checked = false; notice(error.message); }
  render();
});
$('control').addEventListener('change', async () => {
  try { await api('/bridge/enable', { control: $('control').checked }); }
  catch (error) { $('control').checked = false; notice(error.message); }
});

navigator.mediaDevices?.addEventListener('devicechange', () => void populateCameras().catch(() => {}));
$('preview').addEventListener('loadeddata', render);
setInterval(async () => {
  const current = call;
  if (state === 'AI_LIVE' && current?.video && !current.readingStats) {
    current.readingStats = true;
    try {
      const counters = await videoCounters(current.video);
      if (call === current && !current.closing && state === 'AI_LIVE') {
        current.transmitting = counters.bytes > (current.counters?.bytes ?? 0)
          && counters.frames > (current.counters?.frames ?? 0);
        current.counters = counters;
      }
    } catch { current.transmitting = false; }
    finally { current.readingStats = false; }
  }
  render();
}, 1000);
setInterval(pollBridge, 450);
setInterval(() => {
  if (bridgeOn && camera.ready) {
    try { camera.snap({ keep: true }); } catch { /* The first frame may still be loading. */ }
  }
}, 1000);
window.addEventListener('pagehide', event => {
  if (call) navigator.sendBeacon('/api/live/stop', new Blob([JSON.stringify({ client, attempt: call.attempt })], { type: 'application/json' }));
  if (bridgeOn) navigator.sendBeacon('/bridge/disable', new Blob([JSON.stringify({ client })], { type: 'application/json' }));
  call?.mic?.stop();
  call?.silence?.stop();
  void call?.audioContext?.close().catch(() => {});
  call?.peer.close();
  camera.stop();
  if (event.persisted) { call = undefined; state = 'IDLE'; bridgeOn = $('mcp').checked = $('control').checked = false; render(); }
});
void api('/api/settings').then(settings => {
  cap = settings.cap;
  $('minutes').max = cap;
  $('minutes').value = Math.min(10, cap);
  $('inspect').hidden = !settings.still;
}).catch(() => {});
void populateCameras().catch(() => {});
render();
