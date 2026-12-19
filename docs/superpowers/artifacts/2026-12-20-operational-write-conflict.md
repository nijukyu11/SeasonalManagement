# Gửi lại thay đổi vận hành khi lịch đã thay đổi

Production, 20/12/2026 06:24:04 (UTC+7). Bản sửa `e6e0162f`, migration `20261220090000_operational_write_conflict_http_status.sql`.

## Xử lý trên máy trạm

Khi Lịch ngày, Gate hoặc Check-in báo chưa xác nhận, bấm **Gửi lại yêu cầu** một lần trên đúng tài khoản và máy trạm. Không xóa dữ liệu ứng dụng. Nếu nhận thông báo lịch hoặc thông tin chuyến bay đã thay đổi, thao tác cũ đã bị từ chối. Tải lại lịch, kiểm tra dữ liệu mới rồi thực hiện lại thay đổi còn cần thiết. Nếu mất kết nối, giữ nguyên yêu cầu cho tới khi nhận được phản hồi.

## Đối soát production

- Ba RPC sửa tài nguyên, sửa lịch và tạo chuyến dùng PT409 cho năm trường hợp phiên bản hoặc giá trị gốc không khớp. Mã 40001 trước đây khiến PostgREST 14.12 [thử lại giao dịch liên tục](https://github.com/PostgREST/postgrest/issues/3673). Không đổi dữ liệu chuyến bay hoặc thứ tự kiểm tra biên nhận.
- Ba yêu cầu ghi tài nguyên đang lặp trả HTTP 409 ngay sau khi triển khai. Tổng rollback tăng 8.533 trong 1,96 giây trước khi sửa và tăng 1 trong 25,65 giây sau đó. Không có biên nhận hoặc sự kiện với tiền tố 5594c1a1 lúc kiểm tra. Log HTTP không ghi mã yêu cầu nên không gán riêng ba phản hồi này cho tiền tố đó.
- PGlite và probe authenticated trong giao dịch không lưu: 5/5 xung đột PT409. M4 recovery và M9 schedule đạt. Suite M4 mutations lịch sử thiếu 20261215103000_operational_gate_layout.rollback.sql. Định nghĩa ba hàm khớp digest trước và sau; chạy lại và diễn tập rollback đạt.
- Hồ sơ: `/home/ops/operational-write-conflict-20261220/`, SHA-256 đạt 11/11. File `20261220090000_operational_write_conflict_http_status.rollback.sql` khôi phục định nghĩa cũ; không dùng khi chưa xử lý rủi ro lặp 40001 ở PostgREST.
