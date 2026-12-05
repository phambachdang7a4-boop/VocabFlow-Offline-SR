---
name: Lexicon Sherpa
description: Định dạng lexicon Piper cần chuyển đổi trước khi dùng với Sherpa VITS.
---

Hai lexicon Sherpa VITS phải được lưu sẵn ở định dạng runtime `word phone phone ...`: từ viết thường, một từ mỗi dòng, mỗi phone đúng một code point Unicode thuộc `tokens.txt` của chính giọng đó, không có `||` hay dòng chú thích. Chỉ giữ một cách đọc cho mỗi từ. Bước đóng gói Android chỉ kiểm tra rồi sao chép, không chuyển đổi lại.

**Why:** Sherpa đọc `||` như một phone không tồn tại; một lexicon sai định dạng có thể khởi tạo model nhưng làm từ thông dụng thành OOV hoặc tạo âm thanh gần rỗng. Chuyển đổi ở nhiều nơi cũng khiến đầu vào sai khó bị phát hiện.

**How to apply:** Khi thay lexicon, dùng đúng `tokens.txt` cho từng giọng, dừng build nếu có phone lạ hoặc từ lặp, rồi chạy kiểm tra cả hai tệp trước APK. Không thay model hoặc fallback TTS để che lỗi lexicon.
