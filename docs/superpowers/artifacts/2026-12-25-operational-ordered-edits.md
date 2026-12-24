# Vận hành nhiều máy — Production 25/12/2026

Database đã áp dụng `20261225120000_operational_ordered_edits_v1` và `20261225121000_operational_settings_realtime`. Bản Windows `app-v0.1.48` dùng RPC mới; máy chưa nâng cấp vẫn dùng RPC cũ và có thể gặp xung đột phiên bản toàn cục. Cập nhật tất cả máy và mở lại ứng dụng sau khi xử lý xong các yêu cầu chưa xác nhận.

Hai lần ghi Gate trên cùng một chuyến thử với cùng revision ban đầu đều thành công, kết quả là giá trị của lần ghi sau. Giao dịch thử đã rollback, không còn chuyến thử. Đã đối chiếu định nghĩa hàm với PGlite, thử rollback và xác minh lại trạng thái sau triển khai.

## Khôi phục

Không gỡ RPC trong khi máy đang chạy bản mới. Ngừng phân phối bản mới, xử lý yêu cầu đang chờ và chuyển máy về bản tương thích RPC cũ trước. Trên máy ops, tại `/home/ops/ops-ordered-20261225/`, chạy `sha256sum -c SHA256SUMS`. Kiểm tra `receipt.txt` và dùng `rollback.sql` với `ON_ERROR_STOP=1` trên database `postgres` của `opsdata-supabase-db`. Script kiểm tra định nghĩa trước khi gỡ ba hàm mới và bỏ `operational_settings` khỏi publication. Không hoàn tác dữ liệu vận hành đã lưu. Nếu trạng thái không khớp, dừng và đối chiếu các thay đổi tiếp theo.
