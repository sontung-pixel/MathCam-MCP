const PENDING = 'CHUA_CO_NHAN_XET';
const autoPrompt = 'So sánh các khung hình của vở. Chỉ nêu nhận xét nếu thấy bước mới đã hoàn thành và đủ rõ.';

function difference(a, b) {
  let total = 0;
  for (let i = 0; i < a.length; i += 4) total += Math.abs(a[i] - b[i]);
  return total / (a.length / 4);
}

export function watchCamera({ video, capture, auto, onAuto, stop, intervalMs = 30 * 60 * 1000 }) {
  const signature = document.createElement('canvas');
  signature.width = 64;
  signature.height = 48;
  const ctx = signature.getContext('2d', { willReadFrequently: true });
  let samples = [];
  let lastPixels;
  let lastReviewed;
  let stable = 0;
  let nextReview = Date.now() + 3000;
  const timer = setInterval(() => {
    if (video.readyState < 2) return;
    try {
      samples.push({ image: capture(), time: Date.now() });
      samples = samples.filter(item => Date.now() - item.time < 4200).slice(-5);
      if (!auto()) { lastPixels = lastReviewed = undefined; stable = 0; return; }
      ctx.drawImage(video, 0, 0, 64, 48);
      const pixels = ctx.getImageData(0, 0, 64, 48).data;
      stable = lastPixels && difference(pixels, lastPixels) < 1.8 ? stable + 1 : 0;
      lastPixels = pixels;
      if (stable >= 2 && Date.now() >= nextReview && (!lastReviewed || difference(pixels, lastReviewed) > 1.2)) {
        if (onAuto(autoPrompt)) {
          lastReviewed = pixels;
          nextReview = Date.now() + 12000;
        }
      }
    } catch { /* The camera may be between frames or closing. */ }
  }, 750);
  const limit = setTimeout(stop, intervalMs);
  return {
    frames() {
      const recent = samples.filter(item => Date.now() - item.time < 4200);
      const first = recent.at(0);
      const middle = recent.at(2);
      return [first?.image, middle?.image, capture(true)].filter(Boolean);
    },
    close() { clearInterval(timer); clearTimeout(limit); samples = []; },
  };
}

export async function localReply(response, onText, automatic) {
  if (!response.ok) throw new Error((await response.json()).error ?? 'Lỗi khi gọi Ollama.');
  let answer = '';
  let pending = '';
  let done = false;
  function read(line) {
    if (!line.trim()) return;
    const chunk = JSON.parse(line);
    if (chunk.error) throw new Error('Ollama báo lỗi khi đọc khung hình.');
    if (chunk.message?.content) {
      answer += chunk.message.content;
      if (!automatic) onText(chunk.message.content);
    }
    done ||= chunk.done === true;
  }
  for await (const fragment of response.body.pipeThrough(new TextDecoderStream())) {
    const lines = (pending + fragment).split('\n');
    pending = lines.pop();
    lines.forEach(read);
  }
  read(pending);
  if (!done) throw new Error('Ollama ngắt trước khi trả lời xong.');
  const text = answer.trim();
  if (automatic && text && text !== PENDING) onText(text);
  return text === PENDING ? '' : text;
}
