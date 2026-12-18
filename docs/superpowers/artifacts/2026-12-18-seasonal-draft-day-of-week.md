# Sửa `day_of_week` Chủ nhật trong Planning draft (JS 0..6)

Ngày: 2026-12-18. Trạng thái: **đã triển khai lên production** (`opsdata-supabase-db`, 100.91.158.79). Biên bản: `/home/ops/seasonal-draft-day-of-week-20261218/`. Commit code: `92c50d1`.

## 1. Sự cố

Xuất Excel từ Planning báo:

`Không khop ngày bay: NX977 vào ngày 2026-12-20: Ngày bay không khop voi du lieu goc cua chuyen bay.`

## 2. Nguyên nhân

- `apply_seasonal_draft_changes_v1` tính `v_new.day_of_week := extract(isodow from v_date)::integer` → Postgres `ISODOW` trả `1..7` (Chủ nhật = 7).
- Toàn bộ app và validation xuất Excel dùng `Date.getUTCDay()` (`0..6`, Chủ nhật = 0); `validateFlightLegsForSeasonalExport` so `leg.dayOfWeek !== expectedUtcDayOfWeek(leg.date)`. Vì vậy mọi draft được tạo/sửa lịch vào Chủ nhật đều lệch metadata.
- Production trước sửa: `seasonal_flight_drafts` có **224 dòng lệch** (tất cả `day_of_week = 7`, ngày Chủ nhật); NX977 ngày `2026-12-20` (`DRF_D_2026-12-20_3a17e08c106c603520efb19ed011b149`) có `day_of_week = 7`. `season_flight_records` không có dòng lệch (`0`).
- `seasonal_publish_snapshots` lịch sử là immutable/checksum, có 1786 phần tử `dayOfWeek: 7`; không sửa payload snapshot, chuẩn hóa khi đọc.

## 3. Sửa (`20261218090000_seasonal_draft_day_of_week_sunday.sql`)

1. `apply_seasonal_draft_changes_v1`: đổi `extract(isodow from v_date)` → `extract(dow from v_date)` (`0 = CN .. 6 = T7`).
2. Sửa 224 dòng `seasonal_flight_drafts` theo `extract(dow from date::date)` và lưu đúng các dòng đã sửa (giá trị cũ/mới, season, ngày) trong `seasonal_day_of_week_repair_20261218` để rollback chính xác.
3. `seasonal_published_flight_to_draft_json_v1`: chuẩn hóa `day_of_week` đọc từ snapshot bằng `% 7` (7 → 0). Nhờ đó export/khôi phục phiên bản lịch sử không còn lỗi và không cần sửa snapshot immutable.
4. `seasonal_planning_diff_v1`: loại `dayOfWeek` khỏi so sánh semantic để việc sửa draft từ 7 → 0 không tạo diff "modified" ảo so với snapshot cũ đã công bố.

### Ghi chú idempotence (không dùng marker guard)

Migration không bọc replacement trong `DO` block có marker `return` như một số migration rewrite động khác. Việc này được chấp nhận vì:

- Ba statement đều là `CREATE OR REPLACE FUNCTION` với cùng định nghĩa byte-exact; chạy lại không đổi `pg_get_functiondef(...)` digest.
- `INSERT ... ON CONFLICT (draft_id) DO NOTHING` giữ nguyên snapshot sửa đổi; `UPDATE` lọc đúng điều kiện lệch nên lần chạy lại sau sửa là `0 rows`, khi đó assertion cuối vẫn pass.
- Đã kiểm chứng chạy lại migration trong PGlite: digest sau không đổi, số dòng backup không đổi, dữ liệu không đổi; rollback/re-apply cũng khôi phục và tái lập đúng digest.
- Migration đã được áp lên production với bytes khớp receipt/pre-state và post-digest; không sửa bytes migration sau khi áp để giữ nguyên audit trail.

Digest `md5(pg_get_functiondef(...))`:

| Function | Trước | Sau |
|---|---|---|
| `apply_seasonal_draft_changes_v1` | `e5d08f9ae141fe3a8ffedabd81c96a93` | `763974b70a8fc27cd175eeb5c472cb19` |
| `seasonal_published_flight_to_draft_json_v1` | `1193a688349f28fafb95fea172df3d6f` | `2b87f04ef95086f8f5104a2d7d3066f7` |
| `seasonal_planning_diff_v1` | `f91fcedbaae3ab26a5d747a5ab6afd37` | `4e1e0b9c6be495481c2f1ac3297e89e3` |

## 4. Kiểm chứng

- PGlite rehearsal (`tmp/audit/day-of-week-20261218/rehearse.mjs`): pre-digest khớp production; apply sửa đúng dòng lệch; chạy lại migration idempotent (digest và dữ liệu không đổi); `rollback.sql` khôi phục byte-exact preimage digest và dữ liệu cũ (7), sau đó apply lại khớp post-digest.
- Regression test mới `app/supabase/tests/seasonal_draft_day_of_week_pglite.mjs`: pass (tạo draft Chủ nhật và sửa giờ đều `day_of_week=0`; export snapshot draft trả 0; published mapping 7→0; diff chỉ khác `dayOfWeek` báo `unchanged`).
- Các suite liên quan chạy pass: `seasonal_operational_separation_m7_publish_pglite.mjs`, `seasonal_operational_separation_m9_schedule_pglite.mjs`, `seasonal_draft_changes_pglite.mjs`, `seasonal_operational_separation_m6_planning_pglite.mjs`.

## 5. Triển khai production

- Áp `migration.sql` (ON_ERROR_STOP): `CREATE FUNCTION ×3`, `INSERT 0 224`, `UPDATE 224`, `COMMIT`.
- Verify sau áp: `draft_mismatch_count = 0`; `repair_backup_count = 224`; 3 digest sau khớp rehearsal; NX977 `2026-12-20` có `day_of_week = 0`; `snapshot_dow7_count = 1786` (snapshot immutable không bị thay đổi).
- Behavioral probe (transaction `ROLLBACK`): mapping snapshot Chủ nhật 7 → 0; diff chỉ khác `dayOfWeek` → `unchanged`; gọi `get_seasonal_draft_export_snapshot_v1` bằng role `authenticated` với operator có quyền `seasonal.read` trả `day_of_week = "0"` cho NX977.
- Rollback rehearsal bằng đúng bytes `rollback.sql` trong transaction riêng: 3 digest về preimage; `rollback_mismatch_count = 224`; NX977 về `day_of_week = 7`; bảng backup đã drop; sau `ROLLBACK` live vẫn ở trạng thái đã sửa (verify lại `mismatch = 0`, digest sau giữ nguyên).

## 6. Gỡ bỏ khẩn cấp

`python tmp/audit/ssh_sql.py < app/supabase/migrations/20261218090000_seasonal_draft_day_of_week_sunday.rollback.sql`

Rollback khôi phục byte-exact 3 function preimage và chỉ trả `day_of_week` về giá trị cũ cho đúng các draft đã được migration sửa.
