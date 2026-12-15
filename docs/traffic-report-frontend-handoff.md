# Bàn giao frontend: Báo cáo sản lượng khai thác

Backend production `20261215T0916-report-backend`, ngày 15/12/2026. Trang: https://report.ahtops.xyz/reports/traffic. Chỉ thay trang báo cáo; giữ dashboard `/reports/traffic/dashboard`, giao diện desktop và hợp đồng file xuất hiện có. Không cần truy cập Supabase trực tiếp.

## Phiên bản và nơi lưu mã nguồn (15/12/2026)

**Bắt đầu từ thư mục làm việc `C:\Users\tuan\Documents\SeasonalManagement` trên máy phát triển.** Phiên bản ứng dụng `0.1.43` theo `app/package.json`, nhánh `main`, commit nền `2f219fbc5e0237b79a9be4b8594308615b837e63`.

**Chỉ lấy `origin/main` hoặc checkout commit trên sẽ thiếu thay đổi.** Tại thời điểm bàn giao, phần xử lý bản lưu, khóa phiên bản xuất file, backend V2 mới, các migration ngày 15/12 và chính file handoff này chưa được commit/push. Nếu làm trên máy khác, cần nhận thêm các thay đổi của báo cáo, kể cả file mới chưa được Git theo dõi. Không dùng số phiên bản ứng dụng làm mã phát hành backend.

| Thành phần | Vị trí tính từ thư mục làm việc |
| --- | --- |
| Trang cần thiết kế lại | `app/src/app/(public-report)/reports/traffic/TrafficReportClient.tsx` và các component cùng thư mục |
| Hợp đồng và chuyển đổi dữ liệu | `app/src/lib/trafficReportV2Contract.ts`, `app/src/lib/trafficReportDataAdapter.ts` |
| Backend và SQL để đối chiếu | `app/supabase/functions/traffic-report/index.ts`, `app/supabase/migrations/20261215100000_traffic_report_summary_v2.sql` |
| Bản dựng tĩnh, không sửa trực tiếp | `app/out-report/` |

Trên production, giao diện đã phát hành nằm tại `/srv/seasonal-traffic-report/releases/20261215T0844-report-resilience/` (liên kết `current`), còn Edge nằm tại `/srv/seasonal-traffic-report/functions/20261215T0916-report-backend/`. Đây là hai bản phát hành riêng; không dùng thư mục triển khai thay cho mã nguồn frontend.

## Mục tiêu lần tải đầu

Gọi đúng **một GET** `/api/report/v2/overview?detail=summary` cùng origin, `credentials: 'omit'`. Không gọi `/version` trước, không tự động gọi timeline, dimension, dimension-share hay regular-flights khi mount. Nginx tự kiểm tra thế hệ dữ liệu; số truy vấn nội bộ có thể khác số request trình duyệt. Giao diện hiện tại vẫn dùng overview đầy đủ và tự gọi các endpoint con. Frontend mới chịu trách nhiệm loại bỏ các lần gọi đó.

Ví dụ có khoảng ngày: `/api/report/v2/overview?from=2026-01-01&to=2026-12-14&detail=summary`. Dùng `URLSearchParams`, theo thứ tự `from`, `to`, `type`, `airline`, `route`, `country`, `comp`, `tz`, `detail`, `expected_watermark`, `read_version`. Bỏ giá trị mặc định `type=all`, `comp=previous`, `tz=local`. Các bộ lọc danh sách lặp khóa, không nối dấu phẩy; tối đa 24 giá trị mỗi loại. Không gửi tham số điều hướng UI vào API. Query chưa chuẩn có thể nhận 308. Hai ngày phải có cùng nhau, dạng YYYY-MM-DD, bao gồm cả hai đầu. Khi không truyền, sử dụng lại `normalized_filter` của phản hồi, không tự suy diễn ngày theo máy người dùng. Không gọi lại chỉ vì đồng bộ URL sau lần tải đầu.

## Dữ liệu dùng chung

| Trường JSON | Sử dụng |
| --- | --- |
| `current`, `comparison` | KPI kỳ hiện tại, kỳ so sánh và biên ngày so sánh. `comp=none` tắt so sánh. |
| `timeline` | Chuỗi ngày; tái sử dụng để dựng xu hướng, tổng hợp tháng theo quy tắc hiện hành. Giữ ngày thiếu dữ liệu. |
| `dimensions.{airline,route,country}` | Bảng hiện tại và biểu đồ tỷ trọng, không lấy Top 10 từ trang bảng đang mở. |
| `comparison_dimensions` | Cùng cấu trúc dòng như `dimensions`, nhưng có thể là `{}` hoặc thiếu từng nhóm. Ghép bằng `dimension` và `key`, không dùng vị trí. Không có dòng không đồng nghĩa bằng 0. |
| `dimensions_truncated` | Đúng nếu ít nhất một nhóm hiện tại hoặc so sánh bị giới hạn ở 732 dòng. Khi đúng, không tự suy ra tổng, Top 10 khách hay phần còn lại từ tập bị cắt; hiển thị giới hạn. Các API dimension hiện cũng có giới hạn này. |
| `report.breakdowns` | Giờ cao điểm, theo tháng, thứ, nhóm tàu, loại tàu, loại chuyến. Trong summary, `peak_hour[].regular_flights` có hai mảng rỗng do chưa tải, không có nghĩa là không có chuyến thường lệ. |
| `source_watermark`, `read_version_token`, `data_as_of`, `source_mode`, `projection_refreshed_at` | Mốc bản đã công bố, token truy vấn con, thời điểm tính nghiệp vụ, trạng thái và thời điểm đồng bộ. Không thay thế các trường này cho nhau. |

`flight_share` và `pax_share` là tỷ lệ 0–1, có thể null. `reported_pax=null` nghĩa là chưa có số liệu, `0` là đã báo cáo bằng 0. Không cộng trung bình hoặc cộng tỷ lệ. Giữ nguyên phân biệt `missing`, `partial`, `future`, `zero`, `complete`. Ngày khai thác bắt đầu 05:00 giờ Việt Nam. Hiển thị `projection_refreshed_at` theo `Asia/Ho_Chi_Minh`.

## Luồng tương tác

- Khi thay bộ lọc toàn trang: hủy request cũ, lấy summary mới không kèm token cũ, thay nguyên bundle. Giữ trạng thái tab trong URL riêng. Không để phản hồi chậm ghi đè lựa chọn mới.
- Khi đổi phạm vi riêng một biểu đồ sang `A` hoặc `D`: dùng API theo scope nếu bundle không đủ chỉ tiêu. Các truy vấn con dùng ngày cụ thể và `read_version` lấy từ `read_version_token`; nếu gửi `expected_watermark` phải đúng `source_watermark`. Dùng lại builder hiện có cho `/timeline`, `/dimension`, `/dimension-share`. Dùng chung một promise cho truy vấn giống nhau, hủy khi đổi bộ lọc.
- Khi chọn cột giờ: `GET /api/report/v2/regular-flights?from=2026-01-01&to=2026-12-14&hour=0&read_version=...`. Truyền cùng bộ lọc và `tz` như overview, `hour` là số 0–23 không đệm số 0, đặt trước `expected_watermark` và `read_version`. Bỏ `detail`. Kết quả gồm `hour`, `regular_flights.arrivals`, `regular_flights.departures` và phiên bản. Dùng cùng kiểu dòng như `peak_hour` cũ. Cache cục bộ theo token, bộ lọc, giờ. Kiểm thử cả giờ 0 và 23.
- `GET /api/report/v2/version` không tham số, dùng khi cần kiểm tra thay đổi lúc quay lại tab. Có `business_date`, `source_mode`, `source_watermark`, `projection_refreshed_at`, `data_version`, `contract_version`. So sánh cả trạng thái, ngày và mốc dữ liệu. Không poll từng component. `data_as_of` của lượt đọc mới được làm tròn theo phút. Không tự tạo, giải mã hay lưu token vào URL chia sẻ.
- Dùng bộ nhớ đệm HTTP mặc định, không thêm timestamp chống cache. Chỉ dùng lại bản đã có khi 304. Không dùng 304 làm JSON. Bản trả `snapshot-fallback` phải hiển thị cảnh báo kèm giờ đồng bộ, không ghi “mới nhất”, khóa xuất file. Bản không tải được không được thay bằng số 0.
- Xuất Excel `/api/report/v1/workbook-export`, HTML `/api/report/v2/html-export`: giữ builder và header `X-Report-Expected-Watermark` của dialog hiện tại. Không cache file. Nếu 409, yêu cầu xem lại dữ liệu rồi xuất lại; không tự tải file lần hai.
- 409 `READ_VERSION_CHANGED` hoặc `DATA_VERSION_CHANGED` khi đọc: làm mới summary một lần tập trung rồi bỏ dữ liệu con cũ. 503 `REPORT_BACKEND_BUSY`: tôn trọng `Retry-After`, thêm jitter và tối đa hai lần retry cho cả trang. 503 `REPORT_SYNCING`: giữ bản đã biết, hiện trạng thái. 429: chờ theo header. 400: sửa bộ lọc, không retry. Không lặp lại khi tab ẩn hay bộ lọc đã đổi.

## Điểm sửa trong repo

- `app/src/lib/trafficReportV2Contract.ts`: bổ sung kiểu, validation và decode `comparison_dimensions`, `dimensions_truncated` (tên camelCase phía model). Phải giữ tương thích `overview` không có `detail=summary`. Không suy ra có dữ liệu so sánh từng nhóm từ `comparison` tổng.
- `app/src/lib/trafficReportDataAdapter.ts`: thêm query summary, phương thức tra giờ và giữ bundle V2 đầy đủ. Không chỉ dùng `toTrafficReportPresentationBundle` vì model trình bày cũ không giữ trường so sánh mới.
- Trong `app/src/app/(public-report)/reports/traffic/`: `TrafficReportClient.tsx` quản lý dữ liệu dùng chung. `TrafficReportTrend.tsx`, `TrafficTrendTable.tsx`, `TrafficReportDimensionSection.tsx` dùng dữ liệu truyền xuống trước khi fetch. `TrafficReportAdvancedCharts.tsx` tải chi tiết giờ theo thao tác. `TrafficWorkbookExportDialog.tsx` giữ cơ chế khóa phiên bản.
- Đối chiếu logic tháng, tỷ trọng và nhóm còn lại với `app/supabase/functions/_shared/trafficReportPresentationAggregates.ts`. Nếu thêm thư viện frontend mới vào `src/lib`, cập nhật allowlist `app/scripts/build-traffic-report-only.mjs`.

## Thiết kế và nghiệm thu

Header có liên kết dashboard, trạng thái và thời điểm cập nhật. Thanh lọc chung dễ tiếp cận khi cuộn, chips chỉ cho điều kiện đang áp dụng, nút xuất file rõ ràng. Bốn KPI: tổng chuyến, tổng khách, đến, đi. Tab tổng quan, xu hướng, thị trường, hãng bay, giờ cao điểm, tàu bay và chi tiết. Chỉ dựng biểu đồ khi cần. Không để footer hoặc thanh lọc che dữ liệu trên mobile; hỗ trợ bàn phím và focus khi chuyển tab. Không thay đổi logic nghiệp vụ để khớp mockup.

1. Kiểm tra Network trên lần mở mới: một request summary, không có GET con tự động; mở tab dùng dữ liệu sẵn có không phát sinh request. Không lấy bản cũ từ cache ứng dụng sau khi đổi bộ lọc.
2. So sánh KPI, từng ngày, nhóm, thứ hạng và phần còn lại với overview đầy đủ trên cùng phiên bản. Kiểm tra `previous`, `year_ago`, `none`, A/D, local/UTC, khách null/0, không có so sánh, chuyển ngày và token hết hạn.
3. Kiểm tra bản lưu, lỗi 400/409/429/503, hủy request, load chi tiết giờ, export Excel/HTML và liên kết dashboard trên desktop/mobile. Không thử tải đồng thời trên production.
4. Chạy `npm --prefix app run test:traffic-report-contract` và `npm --prefix app run build:traffic-report`. Kiểm tra bằng trình duyệt thực; không dùng chỉ số thời gian của một lần tải làm cam kết p95.
