---
name: Mở rộng WordNet quy mô lớn
description: Quy tắc xuất ứng viên WordNet và kiểm tra bản dịch tiếng Việt theo lô.
---

Với bộ dữ liệu OEWN lớn, truy vấn cơ sở dữ liệu SQLite đã cache theo lô bằng các phép nối tập hợp; tránh tra từng mục qua object API. Ghim và kiểm tra hash nguồn trước khi hợp nhất. Khi kiểm tra nghĩa tiếng Việt, không bắt buộc có dấu: cụm đúng có thể không dấu hoặc chứa tên riêng, như “chim Chunga Argentina”, “sinh con non” và “bay qua”; số đo ngắn như “10 gam” cũng hợp lệ. Từ đồng hình trong một cụm phải có đủ ngữ cảnh; giữ ngoại lệ đúng theo cụm thay vì cho phép mọi từ đơn lẻ. Lưu checkpoint nhỏ để phần tốt không mất nếu một lô lỗi.

Không nhập tự động bản dịch từ mô hình Argos/OPUS-MT Anh–Việt cho các gloss WordNet hiếm. Thử nghiệm cho thấy mô hình có thể bỏ mất chi tiết quan trọng, dịch sai thuật ngữ và thêm nghĩa không có trong nguồn.

**Why:** Dữ liệu từ điển cần giữ đúng nghĩa gốc; bản dịch trôi chảy nhưng sai hoặc có nghĩa bịa ra làm giảm độ tin cậy hơn là để trống chờ sửa.

**How to apply:** Chỉ dùng các bản dịch local này làm bản nháp riêng; yêu cầu rà soát trước khi nhập vào từ điển chính.

**Why:** Tra từng mục làm chậm quá trình xuất dữ liệu; bộ kiểm tra chỉ dựa vào dấu hoặc đòi hỏi hầu hết từ phải có trong từ điển đã từ chối cụm hợp lệ có tên riêng, từ đồng hình, và đơn vị đo không dấu, làm dừng cả lượt dịch lớn.

**How to apply:** Dùng truy vấn SQLite theo tập hợp khi nhập từ điển WordNet số lượng lớn. Với AI dịch tiếng Việt, chỉ chấp nhận mẫu số + đơn vị trong danh sách hẹp, phân biệt từ Việt rõ ràng với từ đồng hình Anh–Việt, dùng ngoại lệ chính xác theo cụm khi cần, và ghi kết quả theo lô có thể tiếp tục sau lỗi.
