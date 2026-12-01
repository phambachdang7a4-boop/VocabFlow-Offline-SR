---
name: Mở rộng WordNet quy mô lớn
description: Quy tắc xuất ứng viên WordNet và kiểm tra bản dịch tiếng Việt theo lô.
---

Với bộ dữ liệu OEWN lớn, truy vấn cơ sở dữ liệu SQLite đã cache theo lô bằng các phép nối tập hợp; tránh tra từng mục qua object API. Ghim và kiểm tra hash nguồn trước khi hợp nhất. Khi kiểm tra nghĩa tiếng Việt, không bắt buộc có dấu: cụm đúng có thể không dấu hoặc chứa tên riêng, như “chim Chunga Argentina” hay “sinh con non”. Với cụm không dấu, chấp nhận một từ Việt rõ ràng; nếu từ đó cũng là đầu mục tiếng Anh mơ hồ thì cần thêm từ Việt khác. Lưu checkpoint nhỏ để phần tốt không mất nếu một lô lỗi.

**Why:** Tra từng mục làm chậm quá trình xuất dữ liệu; bộ kiểm tra chỉ dựa vào dấu hoặc đòi hỏi hầu hết từ phải có trong từ điển đã từ chối cụm hợp lệ có tên riêng/homograph và làm dừng cả lượt dịch lớn.

**How to apply:** Dùng truy vấn SQLite theo tập hợp khi nhập từ điển WordNet số lượng lớn. Với AI dịch tiếng Việt, phân biệt từ Việt rõ ràng với từ đồng hình Anh–Việt, yêu cầu thêm bằng chứng cho từ đồng hình, và ghi kết quả theo lô có thể tiếp tục sau lỗi.
