---
name: Kiểm tra APK Android
description: Phân biệt cảnh báo ZIP của APK Android với lỗi gói cài đặt thực sự.
---

Trên APK VocabFlow, `unzip -t` báo extra field rỗng ở một số thư viện native, nhưng bản 1.20 đã cài được và bản 1.21 đều có cùng cảnh báo; kiểm tra CRC bằng Python `zipfile` vẫn đạt.

**Why:** Cảnh báo này một mình không giải thích được lỗi “gói có vẻ không hợp lệ” trên Android và dễ dẫn đến sửa hoặc build lại sai hướng.

**How to apply:** So sánh với APK đã cài được, xác minh CRC cho mọi entry và dấu chứng thư ký; nếu các bước đó đạt nhưng máy vẫn từ chối, lấy log `PackageManager`/`PackageInstaller` tại đúng thời điểm cài.
