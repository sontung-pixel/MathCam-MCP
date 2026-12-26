# Nghiệm thu bằng webcam Windows

Cần Windows, Chrome hoặc Edge, webcam vật lý và project key có quyền Live. Dùng vở thử với biểu thức riêng, không có tên, lớp hoặc thông tin cá nhân trong hình. Phần này là quy trình nghiệm thu thủ công. Bài kiểm thử tự động mô phỏng OpenAI nên không thay thế quy trình này.

- [ ] Mở tab và xác nhận webcam, mic và kết nối AI đang tắt.
- [ ] Bấm **Mở Preview**, cho phép camera và xác nhận webcam vật lý hiện khung vở.
- [ ] Bấm **Bắt đầu AI Live**. Xác nhận **Đã kết nối** và **Đang gửi**. Nếu cần, kiểm tra `outbound-rtp` video trong `chrome://webrtc-internals`.
- [ ] Viết ngẫu nhiên một biểu thức đủ lớn, chẳng hạn `9x² − 24x + 16 = (3x − 4)²`. Đưa vở ra trước camera. Gõ hoặc nói “Đọc lại dòng trên vở” mà không đưa biểu thức vào lời hỏi. Ghi lại chính xác phần model đọc.
- [ ] Trong cùng phiên, thêm dòng sai có chủ ý, chẳng hạn `(3x − 4)² = 0 ⇒ x = −4/3`. Giữ vở yên một lát. Hỏi “Bước biến đổi mới nhất sai ở đâu?”. Cần thấy model đọc được bước mới và chỉ ra dấu sai. Không gửi ảnh tĩnh hoặc ảnh MCP khi đang xác minh khả năng nhìn video của phiên này.
- [ ] Bật mic từ tay. Hỏi một câu và kiểm tra transcript. Tắt mic, xác nhận hệ điều hành giải phóng mic.
- [ ] Chuyển sang **Silent AI Live**. Xác nhận mic tắt và không nghe tiếng AI. Viết một biểu thức mới, gõ câu hỏi về dòng mới và kiểm tra transcript.
- [ ] Tắt mạng ngắn hạn để quan sát trạng thái kết nối. Khi kết nối thất bại kéo dài, kiểm tra Preview vẫn hiện.
- [ ] Bấm **Dừng phiên và camera**. Xác nhận camera đã dừng, chỉ báo truyền video tắt, WebRTC đã đóng và webcam đã giải phóng.
- [ ] Nếu dùng thêm MCP, bật cầu nối, thử list/capture/recent và kiểm tra một ảnh đúng vở. Ghi thử một clip, dừng và tải thủ công từ tab.

Ghi lại phiên bản Windows, trình duyệt, kết quả đọc hai biểu thức và trạng thái sau khi dừng. Khi test bằng project key bị từ chối, lưu mã HTTP và thông báo đã loại bỏ thông tin nhạy cảm. Không cần ghi API key, SDP hay hình vở vào issue công khai.
