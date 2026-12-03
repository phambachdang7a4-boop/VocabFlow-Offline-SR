---
name: Lexicon Sherpa
description: Định dạng lexicon Piper cần chuyển đổi trước khi dùng với Sherpa VITS.
---

Sherpa VITS cần lexicon runtime dạng `word phone phone ...`; không giữ dấu phân cách `||` từ tệp nguồn Piper vì Sherpa đọc nó như một phoneme không tồn tại. Với lexicon Mỹ, tách mỗi chuỗi phone theo code point Unicode để stress/độ dài ghép vào phone trong nguồn khớp với các token riêng trong `tokens.txt`. Chỉ giữ từ đơn vì luồng phát âm của app gửi từng từ.

**Why:** Logcat cho thấy model đã khởi tạo nhưng liên tục báo `Unknown token: ||` và đánh dấu từ thông dụng `amend` là OOV, nên lỗi nằm ở định dạng lexicon chứ không phải thiếu model trong APK.

**How to apply:** Khi thêm hoặc đổi giọng Sherpa, chuẩn hóa lexicon ở bước đóng gói và kiểm toàn bộ phoneme sau chuyển đổi với đúng `tokens.txt`; giữ nguyên tệp nguồn và xác nhận một mục thông dụng có trong từ điển.
