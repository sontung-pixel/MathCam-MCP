const JPEG = 'image/jpeg';
const frameMetadata = ({ image, ...metadata }) => metadata;

export class Camera {
  constructor(video, updated) {
    this.video = video;
    this.updated = updated;
    this.frames = [];
    this.recordings = [];
    this.generation = 0;
  }

  async list() {
    return (await navigator.mediaDevices.enumerateDevices()).filter(device => device.kind === 'videoinput')
      .map((device, i) => ({ id: device.deviceId, label: device.label || 'Camera ' + (i + 1) }));
  }

  get track() { return this.stream?.getVideoTracks()[0]; }
  get ready() { return this.track?.readyState === 'live'; }

  async start(id) {
    const generation = ++this.generation;
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { ...(id ? { deviceId: { exact: id } } : {}), width: { ideal: 1920 }, height: { ideal: 1080 } },
      audio: false,
    });
    if (generation !== this.generation) {
      stream.getTracks().forEach(track => track.stop());
      return false;
    }
    this.stream = stream;
    this.track.addEventListener('ended', this.updated, { once: true });
    this.video.srcObject = stream;
    void this.video.play().catch(() => {});
    return true;
  }

  stop() {
    ++this.generation;
    if (this.recorder?.state && this.recorder.state !== 'inactive') this.recorder.stop();
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = undefined;
    this.video.srcObject = null;
    this.frames = [];
  }

  canvas(maxWidth = Infinity) {
    if (!this.ready || !this.video.videoWidth || !this.video.videoHeight) throw new Error('Chưa có hình ảnh camera.');
    const canvas = document.createElement('canvas');
    const ratio = Math.min(1, maxWidth / Math.max(this.video.videoWidth, this.video.videoHeight));
    canvas.width = Math.max(1, Math.round(this.video.videoWidth * ratio));
    canvas.height = Math.max(1, Math.round(this.video.videoHeight * ratio));
    canvas.getContext('2d').drawImage(this.video, 0, 0, canvas.width, canvas.height);
    return canvas;
  }

  snap({ full = false, keep = false } = {}) {
    const canvas = this.canvas(full ? Infinity : 960);
    const frame = {
      id: crypto.randomUUID(), at: new Date().toISOString(),
      width: canvas.width, height: canvas.height, image: canvas.toDataURL(JPEG, full ? 0.94 : 0.8),
    };
    if (keep) {
      this.frames.push(frame);
      if (this.frames.length > 12) this.frames.shift();
    }
    return frame;
  }

  frame(id) {
    const frame = this.frames.find(item => item.id === id);
    if (!frame) throw new Error('Không tìm thấy khung hình trong bộ đệm.');
    return frame;
  }

  recent(limit = 3, liveSince = 0, images = false) {
    const frames = this.frames.filter(frame => Date.parse(frame.at) >= liveSince).slice(-(images ? Math.min(limit, 3) : limit));
    return images ? frames : frames.map(frameMetadata);
  }

  async edit(frame, { region, enhance = false } = {}) {
    const source = new Image();
    source.src = frame.image;
    await source.decode();
    const { x, y, width, height } = region ?? { x: 0, y: 0, width: 1, height: 1 };
    if (x + width > 1.000001 || y + height > 1.000001) throw new Error('Vùng chọn vượt ra ngoài ảnh.');
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(source.width * width));
    canvas.height = Math.max(1, Math.round(source.height * height));
    const context = canvas.getContext('2d');
    if (enhance) context.filter = 'grayscale(1) contrast(1.4)';
    context.drawImage(source, x * source.width, y * source.height, source.width * width, source.height * height, 0, 0, canvas.width, canvas.height);
    return { ...frameMetadata(frame), image: canvas.toDataURL(JPEG, 0.92), width: canvas.width, height: canvas.height };
  }

  async compare(before, after) {
    const pixels = async frame => {
      const image = new Image();
      image.src = frame.image;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = 160;
      canvas.height = 120;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(image, 0, 0, 160, 120);
      return ctx.getImageData(0, 0, 160, 120).data;
    };
    const [a, b] = await Promise.all([pixels(before), pixels(after)]);
    let changed = 0;
    let left = 160, right = -1, top = 120, bottom = -1;
    for (let pixel = 0; pixel < 160 * 120; pixel++) {
      const offset = pixel * 4;
      const delta = Math.abs(a[offset] - b[offset]) + Math.abs(a[offset + 1] - b[offset + 1]) + Math.abs(a[offset + 2] - b[offset + 2]);
      if (delta < 100) continue;
      changed++;
      const x = pixel % 160, y = Math.floor(pixel / 160);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
    return {
      fraction: changed / 19200,
      region: changed ? { x: left / 160, y: top / 120, width: (right - left + 1) / 160, height: (bottom - top + 1) / 120 } : null,
    };
  }

  record(liveSessionId = null) {
    if (!this.ready) throw new Error('Mở camera trước khi ghi hình.');
    if (this.recorder) throw new Error('Đang ghi hoặc đang hoàn tất bản ghi.');
    const recorder = new MediaRecorder(this.stream, { videoBitsPerSecond: 2500000 });
    const chunks = [];
    let bytes = 0;
    const at = Date.now();
    recorder.ondataavailable = event => {
      if (!event.data.size) return;
      chunks.push(event.data);
      bytes += event.data.size;
      if (bytes >= 90_000_000 && recorder.state !== 'inactive') recorder.stop();
    };
    recorder.onstop = () => {
      clearTimeout(limit);
      const blob = new Blob(chunks, { type: recorder.mimeType });
      if (blob.size) {
        this.recordings.push({ id: crypto.randomUUID(), liveSessionId, url: URL.createObjectURL(blob), mimeType: blob.type, bytes: blob.size, startedAt: new Date(at).toISOString(), elapsedMs: Date.now() - at });
        this.updated();
      }
      this.recorder = undefined;
      this.updated();
    };
    recorder.onerror = () => this.updated('Có lỗi khi ghi hình. Hãy kiểm tra phần video đã lưu trong tab.');
    recorder.onpause = recorder.onresume = () => this.updated();
    recorder.start(1000);
    this.recorder = recorder;
    const limit = setTimeout(() => { if (recorder.state !== 'inactive') recorder.stop(); }, 300000);
    this.updated();
  }
}
