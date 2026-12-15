# Bàn giao Frontend → Backend/Ops: Kiểm tra & Triển khai Production (`/reports/traffic`)

- **Ngày bàn giao:** 15/12/2026
- **Mục tiêu:** Triển khai giao diện mới (4 KPI · 7 Tab lazy · 1 GET `overview?detail=summary`) cho `https://report.ahtops.xyz/reports/traffic`, tương thích với Backend Edge `20261215T0916-report-backend`.
- **Phạm vi thay đổi:** Chỉ thay trang công khai `/reports/traffic`. Giữ nguyên `/reports/traffic/dashboard`, ứng dụng desktop và hợp đồng xuất Excel/HTML.
- **Nền mã nguồn:** Working tree `C:\Users\tuan\Documents\SeasonalManagement`, nhánh `main`, commit nền `851987c` và các thay đổi báo cáo chưa commit/push.
- **Bản dựng:** `npm --prefix app run build:traffic-report` tạo `app/out-report/` gồm cả dashboard. Không phát hành nguyên thư mục khi chỉ thay giao diện báo cáo.

---

## 1. Danh sách file Frontend đã cập nhật

### Hợp đồng & Adapter (`app/src/lib/`)
- `app/src/lib/trafficReportContract.ts`: Thêm trạng thái `tab` (`overview | trend | market | airline | peak-hour | fleet | details`) vào URL trang (không gửi vào API).
- `app/src/lib/trafficReportV2Contract.ts`: Bổ sung kiểu camelCase, validation và decode cho `comparisonDimensions` (`comparison_dimensions`), `dimensionsTruncated` (`dimensions_truncated`), `TrafficV2RegularFlightsResponse`, và `TrafficV2VersionResponse`. Giữ tương thích ngược với `overview` không có `detail=summary`.
- `app/src/lib/trafficReportDataAdapter.ts`:
  - Thêm `fetchTrafficReportV2SummaryBundle` (`GET /api/report/v2/overview?detail=summary`), `buildTrafficReportV2RegularFlightsUrl`, `fetchTrafficReportV2RegularFlights`, `fetchTrafficReportV2Version`.
  - Thêm gộp promise dùng chung (**in-flight deduplication**), parse `Retry-After`, xử lý `304`, và bộ dựng dữ liệu cục bộ từ summary (`buildV2MonthlyTimelineFromSummary`, `buildV2DimensionShareFromSummary`, `buildV2DimensionPageFromSummary`, `buildV2ComparisonDimensionMap`).

### Giao diện (`/reports/traffic`)
- `app/src/app/(public-report)/reports/traffic/WebReportShell.tsx`: Chuyển sang `flex min-h-dvh flex-col` (footer bám đáy), thêm link điều hướng `/reports/traffic/dashboard` và slot hiển thị trạng thái nguồn + thời điểm đồng bộ.
- `app/src/app/(public-report)/reports/traffic/TrafficReportFilters.tsx`: Thanh lọc sticky gọn trên mobile, luôn khả dụng cả khi gặp lỗi, bổ sung hàng **Active Filter Chips** có nút `×` xóa nhanh và chọn múi giờ `Local/UTC`.
- `app/src/app/(public-report)/reports/traffic/TrafficReportClient.tsx`: Quản lý `v2Bundle` dùng chung, **4 thẻ KPI** (*Tổng chuyến bay*, *Sản lượng khách*, *Chuyến bay đến*, *Chuyến bay đi*), **7 tab WAI-ARIA** lazy-mount có hỗ trợ bàn phím, bỏ nút/cơ chế in `beforeprint`, banner **"Có dữ liệu mới — Bấm để làm mới"** khi `/v2/version` đổi lúc quay lại tab.
- `app/src/app/(public-report)/reports/traffic/TrafficReportTrend.tsx` & `TrafficTrendTable.tsx`: Tái sử dụng `timeline` từ summary khi `scope === 'all'` (kể cả chi tiết ngày trong tháng) → **0 GET con**.
- `app/src/app/(public-report)/reports/traffic/TrafficReportDimensionSection.tsx`: Tái sử dụng `dimensions` và `comparisonDimensions` (ghép theo `key`, không theo vị trí) khi `scope === 'all'` → **0 GET con**; thêm tìm nhanh trên bảng và cảnh báo giới hạn `732` nhóm khi `dimensionsTruncated === true` (không tự tính tổng/Top 10/Khác từ tập bị cắt).
- `app/src/app/(public-report)/reports/traffic/TrafficReportAdvancedCharts.tsx`: Tải lazy `/api/report/v2/regular-flights` khi người dùng click cột giờ `0..23`, cache cục bộ theo `(token, filter, hour)`.
- `app/src/app/(public-report)/reports/traffic/TrafficWorkbookExportDialog.tsx`: Giữ nguyên hợp đồng export & header `X-Report-Expected-Watermark`, khóa nút xuất khi `source_mode === 'snapshot-fallback'`.

### Kiểm thử đã cập nhật
- `app/src/lib/trafficReportV2Contract.test.ts`
- `app/src/lib/trafficReportDataAdapter.test.ts`
- `app/src/app/(public-report)/reports/traffic/TrafficReportPresentation.source.test.ts`

---

## 2. Đối chiếu Hợp đồng API để Backend kiểm tra

| Luồng / Endpoint | Hành vi Frontend đã triển khai | Điểm cần Backend xác nhận |
|---|---|---|
| **Lần tải đầu** `GET /api/report/v2/overview?detail=summary` | Đúng **1 GET**, `credentials: 'omit'`, thứ tự param chuẩn (`from`, `to`, `type`, `airline`, `route`, `country`, `comp`, `tz`, `detail`, `expected_watermark`, `read_version`), bỏ giá trị mặc định. Không gọi `/version` trước, không phát sinh GET con khi mount hay chuyển qua 7 tab ở `scope='all'`. | Không trả `308` cho query chuẩn; `X-Cache-Status: HIT` từ lượt thứ 2; payload chứa đủ `comparison_dimensions`, `dimensions_truncated`, `projection_refreshed_at`, `source_mode`. |
| **Chi tiết giờ** `GET /api/report/v2/regular-flights` | Chỉ gọi khi click cột giờ `0..23` (số nguyên không đệm `0`, bỏ `detail`, đặt `hour` trước `expected_watermark` và `read_version`), cache cục bộ theo `(token, filter, hour)`. | Hoạt động đúng với cả `hour=0` và `hour=23`, cả `tz=local` và `tz=utc`. |
| **Đổi scope `A`/`D`** `/timeline`, `/dimension`, `/dimension-share` | Chỉ gọi khi người dùng đổi phạm vi riêng sang `A` hoặc `D`; dùng `from`/`to` cụ thể, `expected_watermark` và `read_version` từ `v2Bundle`; có in-flight deduplication và hủy khi đổi bộ lọc. | Chấp nhận cùng `read_version` và trả `409` nếu phiên bản thay đổi. |
| **Quay lại tab** `GET /api/report/v2/version` | Khi tab hiện lại (giãn cách 15 giây), so sánh `source_mode`, `business_date`, `source_watermark`, `data_version` và `projection_refreshed_at` để báo có dữ liệu mới. | Kiểm tra cả khi chỉ phiên bản hoặc thời điểm đồng bộ thay đổi. |
| **Bản lưu dự phòng & Lỗi** | `snapshot-fallback`: cảnh báo kèm giờ đồng bộ (`Asia/Ho_Chi_Minh`), không ghi "mới nhất", khóa xuất file. `409` đọc: reload summary 1 lần tập trung. `503 REPORT_BACKEND_BUSY`: theo `Retry-After` + jitter, tối đa 2 lần, dừng khi tab ẩn/đổi bộ lọc. `503 REPORT_SYNCING`: giữ bản đã biết. `429`: hiện thời gian chờ. `400`: không retry. `304`: giữ bản đã có. | Khớp mã lỗi `error_code` và header `Retry-After` của Edge `20261215T0916-report-backend`. |
| **Xuất Excel / HTML** | Giữ nguyên `/api/report/v1/workbook-export`, `/api/report/v2/html-export`, `cache: 'no-store'`, header `X-Report-Expected-Watermark`. Khi `409` yêu cầu xem lại dữ liệu, không tự tải lại. | Không thay đổi hợp đồng xuất file hiện có. |

---

## 3. Kết quả kiểm thử local (đã chạy trước bàn giao)

- `npm --prefix app run test:traffic-report-contract`: **PASS 100%**
  - Contract & Adapter: `44/44 pass`
  - Presentation & Dashboard source tests: `43/43 pass`
  - Operational hours: `7/7 pass`
  - `public_traffic_report_v1_pglite`, `traffic-report-edge-contract`, `traffic-report-isolation`, `dashboard-runner-contract`: **PASS**
- `npm --prefix app run build:traffic-report`: **PASS 100%** (`app/out-report`, 50 files, biên dịch & TypeScript sạch).

---

## 4. Hướng dẫn triển khai Production & Kiểm tra sau Deploy

1. **Tạo thư mục release mới trên server (`ops@100.91.158.79`):**
   - Lưu `previous=$(readlink -f /srv/seasonal-traffic-report/current)`. Sao chép bản cũ sang thư mục release mới, chỉ thay `reports/traffic.html`, `reports/traffic.txt` và các đoạn `reports/traffic/__next*`. Thêm tài nguyên `_next/static` mới, dừng nếu trùng tên khác nội dung. Đối chiếu SHA-256 của dashboard và tài nguyên cũ trước khi chuyển.
2. **Chuyển symlink nguyên tử** trong `/srv/seasonal-traffic-report`, với `release` là đường dẫn tuyệt đối đã kiểm tra:
   - `test "$(readlink -f current)" = "$previous" && ln -s "$release" "current.new.$$" && mv -Tf "current.new.$$" current`
3. **Smoke test trên trình duyệt thật (Desktop + Mobile, không thử tải đồng thời trên production):**
   - Mở `https://report.ahtops.xyz/reports/traffic` (tab ẩn danh, mở DevTools Network):
     - Xác nhận đúng **1 GET** `/api/report/v2/overview?detail=summary` (status `200`, không có `308`, không có GET con tự động).
     - Chuyển lần lượt 7 tab (*Tổng quan → Xu hướng → Thị trường → Hãng bay → Giờ cao điểm → Tàu bay → Chi tiết*): **0 request mới**.
     - Chọn `00:00` và `23:00`, kiểm tra `hour=0` và `hour=23`. Đổi tab rồi quay lại chọn giờ đã xem không gọi lại mạng; đổi bộ lọc hoặc phiên bản phải tải lại.
     - Trong tab *Xu hướng* hoặc *Thị trường*, đổi scope sang `Chuyến bay đến (A)`: xác nhận gọi API theo scope kèm `read_version`.
     - Kiểm tra link `KPI khách năm ↗` mở đúng `/reports/traffic/dashboard`.
     - Kiểm tra nút `Xuất báo cáo` mở dialog và tải thử 1 file HTML/Excel.
     - Kiểm tra mobile viewport (`390px`): thanh lọc không che bảng, footer bám đáy, chuyển tab bằng bàn phím hoạt động đúng.
4. **Rollback nhanh (nếu có sự cố):**
   - `test "$(readlink -f current)" = "$release" && ln -s "$previous" "current.rollback.$$" && mv -Tf "current.rollback.$$" current`
