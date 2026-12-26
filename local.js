const OLLAMA = 'http://127.0.0.1:11434';
const modeNames = {
  balanced: 'Chỉ báo lỗi chắc chắn và đáng kể khi quan sát tự động.',
  immediate: 'Báo lỗi chắc chắn ngay khi thấy một bước đã hoàn thành.',
  steps: 'Nhận xét ngắn khi thấy một bước mới đã hoàn thành.',
  observe: 'Quan sát và mô tả ngắn khi được hỏi.',
  asked: 'Chỉ nhận xét khi được hỏi.',
};

export function localTutor(request, selected) {
  const model = selected === 'qwen3-vl:4b' ? selected : 'qwen3-vl:8b';
  async function status(signal = AbortSignal.timeout(2500)) {
    try {
      const result = await request(OLLAMA + '/api/tags', { signal, redirect: 'error' });
      if (!result.ok) throw new Error();
      const { models } = await result.json();
      const installed = models?.some(item => item.name === model && !item.remote_model && !item.remote_host);
      return { model, ready: Boolean(installed), error: installed ? undefined : 'Mở PowerShell và chạy: ollama pull ' + model };
    } catch {
      return { model, ready: false, error: 'Chưa kết nối được Ollama trên máy. Cài và mở Ollama rồi thử lại.' };
    }
  }

  function ask({ question, frames, automatic, behavior, previous }, signal) {
    const jpeg = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/;
    if (
      typeof question !== 'string' || question.length > 350 || !question.trim() ||
      !Array.isArray(frames) || frames.length < 1 || frames.length > 3 ||
      frames.some(frame => typeof frame !== 'string' || frame.length > 1_500_000 || !jpeg.test(frame))
    ) throw Object.assign(new Error('Cần câu hỏi và 1–3 khung JPEG hợp lệ.'), { status: 400 });

    const rules = 'Bạn là gia sư Toán chấm vở viết tay bằng tiếng Việt. ' +
      'Ảnh theo thứ tự cũ đến mới, ưu tiên ảnh cuối để đọc vở. Trích đúng dòng nhìn rõ. ' +
      'Kiểm tra phép biến đổi, điều kiện, dấu bằng. Nếu mờ thì nói rõ phần chưa đọc được. ' +
      'Không tự bịa chữ, không chấm dòng đang viết dở, không giải thay trừ khi được yêu cầu. ' +
      (Object.hasOwn(modeNames, behavior) ? modeNames[behavior] : modeNames.balanced) +
      (automatic ? ' Đây là lượt quan sát tự động. Nếu chưa có bước đủ rõ để nhận xét, chỉ in CHUA_CO_NHAN_XET.' : '');
    const history = previous && typeof previous.question === 'string' && typeof previous.answer === 'string'
      ? [{ role: 'user', content: previous.question.slice(0, 350) }, { role: 'assistant', content: previous.answer.slice(0, 1800) }] : [];
    return request(OLLAMA + '/api/chat', {
      method: 'POST', redirect: 'error', signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model, stream: true, think: false, keep_alive: '10m',
        messages: [{ role: 'system', content: rules }, ...history,
          { role: 'user', content: question.trim(), images: frames.map(frame => jpeg.exec(frame)[1]) }],
        options: { temperature: 0.15, num_ctx: 8192, num_predict: 350 },
      }),
    });
  }
  return { status, ask };
}
