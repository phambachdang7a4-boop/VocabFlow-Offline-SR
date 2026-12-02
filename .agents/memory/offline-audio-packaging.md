---
name: Audio và giọng neural offline
description: Cách phân phối audio từ điển lớn và giọng neural trên Android.
---

Giữ bộ audio từ điển hơn 100.000 mục ngoài APK và tải thành gói SQLite riêng từ App Storage khi người dùng chọn cài trong Cài đặt. Đóng gói hai giọng neural nhỏ (Mỹ Kristin và Anh Northern English) trong APK Android, nhưng chỉ nạp model khi bắt đầu phát âm để không kéo dài thời gian mở app. Không dùng Android system TTS làm dự phòng; nếu giọng neural và gói audio tùy chọn đều không phát được thì báo lỗi rõ ràng.

**Why:** Bộ audio chứa hơn 100.000 tệp Opus và lớn hơn 300 MB; nhúng nó vào APK sẽ làm ứng dụng tải về nặng hơn đáng kể. Người dùng muốn giọng neural hoạt động ngoại tuyến ngay sau khi cài, không bắt buộc mạng lúc mở app, và đã yêu cầu không để TTS Android tự thay giọng.

**How to apply:** Khi cập nhật audio tùy chọn, tạo lại gói SQLite có checksum và số mục cố định, tải lên App Storage, rồi cập nhật metadata/endpoint. Giữ model neural trong APK và khởi tạo lười theo giọng đã chọn; xác minh cả model, tokens, lexicon, giấy phép và ABIs ARM trong build Android. Khi mọi nguồn phát âm đều lỗi, báo lỗi thay vì chuyển sang Android system TTS.
