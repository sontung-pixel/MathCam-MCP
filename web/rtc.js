export const presets = {
  economy: { maxFramerate: 5, maxBitrate: 450000, scaleResolutionDownBy: 2 },
  balanced: { maxFramerate: 12, maxBitrate: 1200000, scaleResolutionDownBy: 1.5 },
  detailed: { maxFramerate: 24, maxBitrate: 2600000, scaleResolutionDownBy: 1 },
};

export const transitions = {
  IDLE: ['CAMERA_STARTING'],
  CAMERA_STARTING: ['CAMERA_READY', 'ERROR', 'STOPPING'],
  CAMERA_READY: ['AI_CONNECTING', 'STOPPING', 'ERROR'],
  AI_CONNECTING: ['AI_LIVE', 'ERROR', 'STOPPING'],
  AI_LIVE: ['AI_RECONNECTING', 'ERROR', 'STOPPING'],
  AI_RECONNECTING: ['AI_LIVE', 'ERROR', 'STOPPING'],
  ERROR: ['AI_CONNECTING', 'CAMERA_STARTING', 'STOPPING'],
  STOPPING: ['IDLE', 'CAMERA_READY', 'ERROR'],
};

function waitForIce(peer, signal) {
  if (peer.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(new Error('WebRTC không thu thập được ICE đúng hạn.')), 8500);
    const check = () => { if (peer.iceGatheringState === 'complete') finish(); };
    const abort = () => finish(signal.reason);
    function finish(error) {
      clearTimeout(timeout);
      peer.removeEventListener('icegatheringstatechange', check);
      signal.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve();
    }
    peer.addEventListener('icegatheringstatechange', check);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    else check();
  });
}

export function sendEvent(channel, type, fields = {}) {
  if (channel?.readyState !== 'open') throw new Error('Kênh sự kiện chưa mở.');
  channel.send(JSON.stringify({ ...fields, type, event_id: crypto.randomUUID() }));
}

export function questionEvent(question) {
  return {
    delegation_id: null,
    content: 'The caller typed this question. Answer it in Vietnamese using the current camera view when relevant. Reply now. Question: ' + JSON.stringify(question),
  };
}

export async function offer(call, track, profile) {
  const { peer, signal } = call;
  const codecs = RTCRtpSender.getCapabilities('video')?.codecs.filter(codec => codec.mimeType.toLowerCase() === 'video/h264');
  if (!codecs?.length) throw new Error('Trình duyệt chưa cung cấp H.264 cho WebRTC. Thử Chrome hoặc Edge trên Windows.');
  const video = peer.addTransceiver(track, {
    direction: 'sendonly', sendEncodings: [{ ...presets[profile] }],
  });
  video.setCodecPreferences(codecs);
  call.video = video.sender;

  // Keep an audio track negotiated for GPT-Live even when the mic is off.
  const context = new AudioContext();
  call.audioContext = context;
  void context.resume().catch(() => {});
  const destination = context.createMediaStreamDestination();
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  gain.gain.value = 0;
  oscillator.connect(gain).connect(destination);
  oscillator.start();
  call.silence = destination.stream.getAudioTracks()[0];
  call.audio = peer.addTransceiver(call.silence, { direction: 'sendrecv' }).sender;
  await peer.setLocalDescription(await peer.createOffer());
  await waitForIce(peer, signal);
  signal.throwIfAborted();
  return peer.localDescription.sdp;
}

export async function videoCounters(sender) {
  let bytes = 0;
  let frames = 0;
  for (const report of (await sender.getStats()).values()) {
    if (report.type === 'outbound-rtp' && (report.kind ?? report.mediaType) === 'video') {
      bytes += report.bytesSent ?? 0;
      frames += report.framesSent ?? report.framesEncoded ?? 0;
    }
  }
  return { bytes, frames };
}

export function usageCost(usage) {
  if (!Number.isFinite(usage?.seconds)) return null;
  const { seconds, video_seconds: video, paused_seconds: paused = 0, active_seconds: active = seconds - paused } = usage;
  if (!Number.isFinite(video)) return null;
  return (video * 0.07 + Math.max(0, active - video) * 0.05 + paused * 0.02) / 60;
}
