# Kiến trúc MathCam

```mermaid
flowchart TD
  C["Webcam PC"] --> E["Camera engine trong trình duyệt"]
  E --> P["Preview và ghi hình local"]
  E --> R["WebRTC H.264"]
  R <--> L["GPT-Live 1.2"]
  R --> T["Chỉ báo RTP và bản chép lời"]
  E --> B["Bộ đệm ảnh được bật theo lựa chọn"]
  B --> S["Cầu nối loopback"]
  S <--> M["Client MCP stdio"]
  N["Backend Node"] -->|"POST /v1/live/sessions"| L
  R <-->|"SDP offer và answer"| N
```

## Live

Browser khởi tạo audio và video transceiver, ưu tiên H.264, rồi chờ ICE trước khi gửi SDP offer. Backend dùng project key gửi JSON `{ session, transport }` tới OpenAI. Luồng GPT-Live chính thức dùng kết quả `transport.sdp` làm answer. Luồng này xác thực bằng project key trên backend, nên không cấp client secret cho browser. Media không đi qua backend MathCam. [Kết nối WebRTC](https://developers.openai.com/api/docs/guides/voice-webrtc) · [Tham chiếu tạo phiên](https://developers.openai.com/api/reference/typescript/resources/live/methods/create)

UI xác nhận phiên khi WebRTC kết nối và data channel đã nhận `session.started`. Chỉ báo gửi video xác nhận RTP phía máy gửi. Bài nghiệm thu cần đánh giá nội dung model đọc được từ vở. Sự kiện đóng, lỗi và số liệu tích lũy được xử lý trên `oai-events`. Kiểu kết nối này không phát `session.start` từ data channel.

GPT-Live WebRTC cung cấp bản chép lời từ lượt phát giọng. Silent AI Live dùng `session.thinking.append` cho câu hỏi gõ, giữ playback tắt và đọc `session.output_transcript.delta`. Track âm thanh im lặng sinh trong trình duyệt giữ phần âm thanh WebRTC đã thương lượng. Khi người dùng tắt mic, track mic vật lý được dừng và thay bằng track im lặng trong cùng phiên. Transcript và phản hồi chỉ bằng chữ tại UI dựa trên đường sự kiện transcript có tài liệu. [Phiên và bản chép lời](https://developers.openai.com/api/docs/guides/live-conversations) · [Câu hỏi gõ](https://developers.openai.com/api/docs/guides/live-delegation)

CPU/browser giới hạn RTP theo preset. Codec đàm phán, chất lượng đường truyền, lấy mẫu và resize phía model quyết định chất lượng mà model nhận được. Hành vi gia sư dựa vào prompt và nhịp phản hồi. Chưa có cam kết model tự phát hiện mọi bước viết tay trong im lặng. Một câu hỏi rõ ràng là cách kiểm tra trực tiếp.

## Vòng đời

Camera và Live dùng trạng thái phiên. Ghi hình có trạng thái độc lập `recording` hoặc `paused` để tiếp tục chạy song song với Live hoặc Preview. Trình duyệt chờ WebRTC tự phục hồi ngắn hạn khi gián đoạn cùng phiên. Nếu không phục hồi, cắt kết nối AI, giữ Preview và cho phép người dùng mở phiên mới. Lượt kết nối mới luôn do người dùng bấm. Backend giữ một lease cập nhật từ heartbeat, chặn phiên trùng, giới hạn thời gian và cố hang up khi tab không còn heartbeat.

## MCP

SDK MCP dùng stdio. Tiến trình con xác thực vào loopback bằng token riêng của máy chạy. Tab thực thi yêu cầu của MCP thông qua cầu nối theo lượt; chỉ bật khi được đồng ý. Khi bật, bộ đệm giữ tối đa 12 ảnh tham chiếu trong bộ nhớ trình duyệt. Quyền đổi trạng thái camera hoặc ghi hình được bật riêng. MCP dùng chung camera engine trong tab nên có thể lấy ảnh trong lúc WebRTC và MediaRecorder chạy. Lệnh xử lý ảnh hỗ trợ cắt, tăng tương phản và so sánh điểm ảnh. So sánh điểm ảnh nhạy với tay che, thay đổi góc và ánh sáng. Bản ghi được phát và tải từ blob tại tab.

Mô hình triển khai là một người dùng trên một PC, loopback. Triển khai nhiều người dùng, remote MCP, lịch sử lâu dài và phân tích bước toán tự động ở backend nằm ngoài bản này.
