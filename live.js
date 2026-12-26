export const MODEL = 'gpt-live-1.2';
export const API = 'https://api.openai.com/v1';

const tutor = `You are a mathematics tutor observing a student's handwritten mathematical work.

Observe the student's work carefully.
Do not interrupt unnecessarily.
Track the mathematical progression across visible frames.
Distinguish unfinished work from an actual mathematical error.
When the student completes a meaningful step, evaluate its validity.
If a step is incorrect, identify the exact transformation that caused the problem.
If the work is correct, do not invent errors.
Do not reveal the full solution unless requested.
Use concise Vietnamese explanations.
When handwriting is unclear, ask for clarification rather than guessing.
Pay special attention to algebraic transformations, inequalities, equality conditions, domain restrictions, and mathematical notation.`;

const behaviors = {
  balanced: 'Observe quietly. Speak only after a meaningful error or an explicit question.',
  observe: 'Observe silently. Respond only to an explicit request for a short observation report.',
  immediate: 'Point out a clear mistake as soon as the student has finished writing that step.',
  asked: 'Wait for an explicit question before giving feedback.',
  steps: 'After a clearly completed meaningful step, give brief feedback if the session allows a reply.',
};

export function config(behavior) {
  if (!Object.hasOwn(behaviors, behavior)) throw new Error('Chọn cách phản hồi hợp lệ.');
  return {
    model: MODEL,
    instructions: tutor + '\n\n' + behaviors[behavior],
    speech_eagerness: behavior === 'immediate' || behavior === 'steps' ? 'medium' : 'low',
    store: false,
  };
}

export function acceptsCamera(sdp, remote = false) {
  const section = sdp.split(/\r?\n(?=m=)/).find(line => line.startsWith('m=video '));
  if (!section || /^m=video 0\s/.test(section) || !/^a=rtpmap:\d+ H264\//mi.test(section)) return false;
  const direction = /^a=(sendonly|sendrecv|recvonly|inactive)\r?$/m.exec(section)?.[1] ?? 'sendrecv';
  return direction === 'sendrecv' || direction === (remote ? 'recvonly' : 'sendonly');
}

export function upstreamError(status) {
  if (status === 401) return 'Project API key không hợp lệ hoặc đã hết hiệu lực.';
  if ([403, 404].includes(status)) return 'OpenAI từ chối truy cập gpt-live-1.2 hoặc Live API. Kiểm tra quyền của API project.';
  if (status === 429) return 'Project đã chạm giới hạn API hoặc hạn mức thanh toán.';
  if (status === 400) return 'OpenAI từ chối cấu hình Live hoặc đề nghị WebRTC. Kiểm tra quyền model và H.264.';
  return 'OpenAI Live không phản hồi thành công.';
}
