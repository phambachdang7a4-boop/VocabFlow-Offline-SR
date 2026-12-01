---
name: Gói audio offline
description: Quyết định lưu trữ và tải bộ phát âm lớn của VocabFlow.
---

Giữ bộ audio từ điển ngoài APK và tải thành gói SQLite riêng từ App Storage khi người dùng chọn cài trong Cài đặt. Android không dùng system TTS làm dự phòng cho đọc từ: nếu audio offline thiếu, sai định dạng hoặc phát lỗi thì báo lỗi rõ ràng. TTS chỉ dùng ở chế độ được gọi rõ ràng như đọc chậm hoặc đọc ví dụ.

**Why:** Bộ audio chứa hơn 100.000 tệp Opus và lớn hơn 300 MB; nhúng vào APK sẽ làm ứng dụng tải về nặng hơn đáng kể. Người dùng yêu cầu không để giọng Android tự thay audio offline vì có thể phát âm nhiễu hoặc sai.

**How to apply:** Khi cập nhật audio, tạo lại gói SQLite có checksum và số mục cố định, tải lên App Storage, rồi cập nhật metadata/endpoint. Kiểm tra format_version, encoding và cấu trúc Opus trước khi phát; với Android, báo lỗi khi không phát được thay vì tự chuyển giọng. Giữ TTS chỉ ở các tính năng người dùng chủ động gọi.
