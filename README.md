# MathCam

Gia sư Toán tiếng Việt cho bài viết tay trước webcam PC. MathCam gửi track video H.264 qua WebRTC trực tiếp đến `gpt-live-1.2`. Dùng mic hoặc gõ câu hỏi để trao đổi trong cùng phiên. MCP stdio là công cụ bổ trợ cho ảnh, bản ghi và thông tin phiên.

## Chạy trên Windows

Cài Node.js 22.9 trở lên, dùng Chrome hoặc Edge có hỗ trợ H.264, rồi chạy trong PowerShell:

```powershell
git clone https://github.com/sontung-pixel/MathCam-MCP.git
cd MathCam-MCP
npm ci
Copy-Item .env.example .env
npm start
```

Mở [http://127.0.0.1:3737](http://127.0.0.1:3737) và bấm **Mở Preview**. Preview dùng được khi bỏ trống API key. Để bật AI, điền `OPENAI_API_KEY` của project được cấp quyền Live vào `.env` trên PC, rồi khởi động lại server. Với camera bị chặn, kiểm tra quyền camera trong Windows và trong trình duyệt. Máy cần webcam vật lý hoặc nguồn camera tương thích với Windows.

| Chế độ | Camera gửi đi | Mic | Phản hồi |
| --- | --- | --- | --- |
| Preview | Tắt | Tắt | Xem trước trên PC |
| AI Live | WebRTC đến OpenAI | Người dùng bật nếu muốn | Bản chép lời, có thể bật tiếng |
| Silent AI Live | WebRTC đến OpenAI | Tắt | Gõ câu hỏi và đọc bản chép lời, có thể bật tiếng chủ động |

Đặt vở trong vùng sáng, chờ **Video tới OpenAI · Đang gửi**, rồi hỏi về một dòng chưa gõ vào ứng dụng. Chỉ báo dựa trên WebRTC đã kết nối, sự kiện `session.started` và bộ đếm RTP video đang tăng. Nội dung câu trả lời mới cho biết gia sư hiểu gì từ vở. GPT-Live tự lấy mẫu, đổi kích thước và có thể bỏ qua nét mờ hoặc biến đổi thoáng qua. [Tài liệu WebRTC của OpenAI](https://developers.openai.com/api/docs/guides/voice-webrtc)

Ba preset **Tiết kiệm**, **Cân bằng**, **Chi tiết** giới hạn tốc độ khung hình gửi ở 5, 12 và 24 fps, cùng bitrate và hệ số thu nhỏ. Đây là giới hạn phía trình duyệt. Tài liệu Live hiện không công bố cấu hình số khung hình model lấy mỗi giây. Giá Live video được công bố theo phút. Các tác vụ backend tính token riêng, nên gửi thêm ảnh hoặc khung hình cho model backend có thể làm tăng token. [Giá và model](https://developers.openai.com/api/docs/models/gpt-live-1.2)

**Tải ảnh rõ nét** lưu ảnh theo độ phân giải webcam hiện có. Cấu hình tùy chọn `MATHCAM_STILL_MODEL` bằng ID một model Responses có nhận ảnh để hiện nút **Gửi ảnh rõ nét để đọc**. Nút này gửi một ảnh JPEG ở chế độ chi tiết cao và có thể phát sinh phí riêng. Câu trả lời ảnh tĩnh xuất hiện trong giao diện dưới nhãn **Đọc ảnh tĩnh**. Phiên GPT-Live vẫn dùng đúng model đã chỉ định.

## Camera, quyền riêng tư và chi phí

- Preview chỉ xin quyền camera khi được mở. Bật AI là một thao tác riêng, còn mic cần nút **Bật mic**.
- **Dừng phiên và camera** ngắt camera và mic ngay. Ứng dụng chờ ngắn để lấy số liệu cuối rồi đóng WebRTC. Nếu mất mạng lâu hoặc đóng tab, server sẽ cố ngắt phiên qua Live API. Khi kết nối lỗi, Preview vẫn chạy nếu camera còn hoạt động.
- Server chỉ nghe ở loopback và giữ API key ở phía server. Video Live đến OpenAI, với `store: false`. Có thể thay giới hạn tối đa bằng `MATHCAM_MAX_MINUTES` từ 1 đến 60 phút.
- Chi phí hiển thị là ước tính từ số giây OpenAI báo về khi có đủ dữ liệu. Tài liệu công bố 0,07 USD/phút hoạt động có video, 0,05 USD/phút hoạt động chỉ âm thanh và mức riêng cho standby. [Chi tiết thu phí](https://developers.openai.com/api/docs/pricing#live-session-duration)
- Bản ghi video không thu mic. Tab phát lại và cho tải bản ghi về máy. Mỗi lượt ghi tự dừng sau 5 phút hoặc khi đạt khoảng 90 MB. Tải bản ghi cần giữ trước khi đóng hoặc tải lại tab.

## MCP cục bộ

Khởi động ứng dụng, mở tab và bật **Cho phép client MCP lấy ảnh và thông tin phiên**. Bật quyền điều khiển riêng nếu muốn MCP dừng camera hay quản lý ghi hình. Việc mở camera lần đầu luôn cần thao tác trong trình duyệt. Cấu hình ví dụ cho client stdio trên Windows:

```json
{
  "mcpServers": {
    "mathcam": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": ["C:\\duong-dan\\MathCam-MCP\\mcp.js"],
      "env": { "MATHCAM_PORT": "3737" }
    }
  }
}
```

Các công cụ ảnh trả MCP image content. Với `get_recent_live_frames`, đặt `images: true` để lấy tối đa ba ảnh tham chiếu gần nhất. Công cụ ghi hình trả metadata và chỉ vị trí bản ghi ở tab để tải thủ công. MathCam không dựng WebRTC qua MCP, và bộ đệm MCP chứa khung hình local chứ không phản ánh chính xác các khung GPT-Live đã lấy mẫu.

## Kiểm thử

```powershell
npm test
npx playwright install chromium
npm run test:browser
```

Bài kiểm thử trình duyệt dùng camera giả lập và một WebRTC peer cục bộ để giải mã video H.264. Các lời thoại của model trong bài test này là dữ liệu mô phỏng. Có thể đặt `MATHCAM_CHROMIUM` tới bản Chrome/Chromium có H.264 nếu cần. [Kiến trúc](docs/architecture.md) · [Nghiệm thu webcam Windows](docs/windows-acceptance.md)
