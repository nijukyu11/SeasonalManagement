# Kế hoạch: thông báo thay đổi lịch bay mùa trên Microsoft Teams

**Ngày:** 01/01/2027 · **Trạng thái:** Chờ duyệt trước khi triển khai.  
**Phạm vi:** Bản đầu mùa chỉ gửi tổng quan. Từ phiên bản thứ hai của cùng mùa, báo cáo đầy đủ mọi thay đổi. Ưu tiên một thẻ Teams; nếu vượt dung lượng, gửi đủ các phần đánh số. Không thay đổi cách công bố, dữ liệu vận hành, Telegram hoặc giao diện so sánh phiên bản trong đợt này.

## 1. Mục tiêu nghiệp vụ

Người đọc cần biết chuyến nào thay đổi, lịch cũ và mới khác nhau thế nào, áp dụng khi nào và tháng nào tăng hoặc giảm bao nhiêu lượt. Không dùng số dòng thêm/xóa làm tiêu đề nếu thực chất là chuyển ngày bay.

**Ví dụ chấp nhận:** VU8603 chuyển từ T2/T4/T6 sang T3/T5/T7 trong hai tuần. Sáu lượt cũ được thay bằng sáu lượt mới. Thông báo phải viết **“Đổi ngày khai thác · Giữ nguyên 3 chuyến/tuần · Sản lượng không đổi”**, không viết “Bỏ 6, thêm 6”. Chỉ kết luận như vậy khi lịch hai phía xác nhận cùng chuyến và cùng giai đoạn.

Phân biệt đơn vị tính và đơn vị trình bày:

- **Lượt bay:** một chặng theo một chiều vào một ngày cụ thể. Đây là đơn vị tính sản lượng. Một cặp đến/đi đủ hai chặng tính hai lượt.
- **Chuyến bị ảnh hưởng:** số hiệu có xét hãng và chiều. Một chuyến đổi cả ngày, giờ và tàu vẫn chỉ tính một lần trong tổng số chuyến bị ảnh hưởng. Tách theo chặng hoặc chuỗi khai thác nếu cùng số hiệu có nhiều lịch khác nhau.
- **Tần suất:** số lượt theo lịch tuần của từng giai đoạn, không phải số lượt thay đổi chia cho số tuần. Không đếm số thứ thay cho số lượt nếu một ngày có nhiều lượt.
- **Cặp đến/đi:** hai lượt liên kết hợp lệ tại DAD, trình bày trong một mục. Ghi **cặp/tuần** cho lịch chung, **chuyến/tuần** cho chiều riêng. Một cặp đủ hai chiều là hai lượt, không phải một lượt.

## 2. Cơ chế hiện tại trong mã nguồn

Đây là mô tả mã local, không phải xác nhận cấu hình đang chạy trên production. Phiên trước đã kiểm thử hàng đợi và thẻ cục bộ; chưa xác nhận đã cài migration, timer, Edge Function hay webhook thật trên production.

### 2.1. Từ công bố đến thông báo

| Bước | Cơ chế hiện tại | Hệ quả |
|---|---|---|
| 1. Công bố | `commit_seasonal_publish_v1` ghi phiên bản vào `seasonal_publish_versions`, lưu ảnh chụp lịch trong `seasonal_publish_snapshots` và chênh lệch từng lượt trong `seasonal_publish_diff_entries`. Các thao tác nằm trong cùng giao dịch. | `noop` không tạo phiên bản mới nên không tạo thông báo. Tổng số chuyến lấy từ lịch kế hoạch đang hoạt động, không phải số chuyến thực bay. |
| 2. Xếp hàng | Trigger `enqueue_publish_teams` chạy ngay sau khi chèn phiên bản, chỉ ghi `version_id` vào `publish_teams_deliveries`. Khóa chính là UUID phiên bản. | Trigger có thể chạy trước khi ghi xong diff. Worker chỉ nhìn thấy hàng sau commit; rollback xóa cả mục chờ. Lỗi mạng Teams không chặn công bố, nhưng lỗi SQL trong trigger vẫn có thể làm giao dịch thất bại. |
| 3. Lấy việc | Timer systemd gọi `publish-teams-notify` sau mỗi khoảng nghỉ 15 giây. Gateway kiểm tra JWT, hàm kiểm tra `x-publish-secret`. RPC `claim_publish_teams()` lấy một hàng `pending` theo thứ tự, khóa bằng `FOR UPDATE SKIP LOCKED`, chuyển sang `sending` và gọi `get_publish_pattern_summary` trong cùng giao dịch. | Hai worker không cùng nhận một hàng. Nếu truy vấn tổng hợp lỗi, thao tác nhận việc rollback. Nếu worker chết sau khi nhận việc, hàng có thể kẹt ở `sending`. |
| 4. Tổng hợp | RPC dùng `version_tag` kèm `version_id`, xác định bản đầu theo `publish_sequence` trong mùa. Bản đầu không liệt kê chi tiết. Các bản sau gom diff theo hãng, số hiệu, chiều, chặng; lấy thứ theo `operational_date`, khoảng ngày, số lượt thêm/bỏ/sửa và giờ thay đổi. | Tag chỉ duy nhất trong một mùa. Không dùng tag đơn lẻ để chọn bản. Nhóm vừa thêm vừa bỏ được gắn `FREQ_CHANGE` nhưng chưa chứng minh được thay đổi tần suất. |
| 5. Gửi Teams | `card.ts` dựng một Adaptive Card, dùng số đếm thô ở đầu thẻ, tối đa sáu nhóm chi tiết. `index.ts` POST tới Teams Workflows và lưu kết quả. | `accepted` chỉ là HTTP thành công, chưa chứng minh thẻ xuất hiện trên kênh. `failed` là phản hồi HTTP lỗi; `uncertain` là chưa rõ kết quả truyền. Chưa tự gửi lại các hàng này. |

**Hai luồng khác cần phân biệt:** Telegram hiện dùng luồng thông báo chỉnh sửa riêng. Màn hình so sánh lịch đã có cơ chế đọc hai snapshot và phân tích lịch tuần; thẻ Teams chưa dùng cơ chế đó.

### 2.2. Vì sao tin hiện tại dễ gây hiểu sai?

1. Diff chỉ chứa phần thay đổi. Nếu lịch T2/T4/T6 được bổ sung T3/T5, diff chỉ thấy hai thứ mới. Không thể kết luận từ đó là chuyến mới hoặc lịch chỉ bay hai ngày/tuần.
2. Sáu lượt bỏ và sáu lượt thêm có thể là đổi ngày, đổi chặng, hoặc hai đợt khai thác không liên quan. Tổng bằng nhau chỉ chứng minh **chênh lệch ròng bằng 0** trong phạm vi đang xét.
3. Gom mọi thứ trong cả mùa và lấy ngày nhỏ nhất/lớn nhất có thể che mất thời gian ngừng bay, ngoại lệ hoặc nhiều giai đoạn tần suất khác nhau.
4. Ngày vận hành có thể khác ngày bay ghi trên lịch, nhất là chuyến qua nửa đêm. Không trộn hai loại ngày khi xác định thứ.
5. Đếm thêm/bỏ ở phần đầu rồi giải thích “đổi ngày” ở phần dưới tạo hai cách hiểu. Cần sửa cả dữ liệu tổng hợp lẫn câu chữ.

### 2.3. Thành phần có thể tái sử dụng

Các đường dẫn sau tính từ thư mục gốc dự án.

| Thành phần | Nguồn đối chiếu |
|---|---|
| Ghi phiên bản, snapshot, diff và số đếm | `app/supabase/migrations/20261008090000_seasonal_publish_safety_v1.sql` và các migration sửa RPC công bố về sau |
| Tổng hợp hiện tại | `app/supabase/migrations/20261230120000_publish_pattern_summary_v1.sql` |
| Hàng đợi, trigger, claim | `app/supabase/migrations/20270101090000_publish_teams.sql` |
| Gửi và dựng thẻ | `app/supabase/functions/publish-teams-notify/index.ts`, `app/supabase/functions/publish-teams-notify/card.ts` |
| Lịch chạy | `deploy/publish-teams/seasonal-publish-teams.service`, `deploy/publish-teams/seasonal-publish-teams.timer` |
| So sánh snapshot, giữ ngày không đổi và kiểm tra liên kết cặp | `app/supabase/migrations/20261213140000_seasonal_schedule_changed_draft.sql` — `get_seasonal_schedule_changes_v1`, `seasonal_planning_diff_v1` |
| Phân tích lịch, chia chuỗi ngày và diễn giải nghiệp vụ | `app/src/lib/seasonalScheduleAnalysis.ts`, `app/src/lib/seasonalRecurrence.ts`, `app/src/lib/seasonalDiffFormatters.ts` |
| Kiểm thử hiện có | `app/supabase/tests/publish_teams_pglite.mjs` |

`get_seasonal_schedule_changes_v1` yêu cầu `auth.uid()` và quyền `seasonal.read`. Không giả danh người dùng hoặc nới quyền cho worker. Tái sử dụng truy vấn so sánh bên dưới qua hàm nội bộ giới hạn cho luồng công bố. `analyzeScheduleChanges` đang phục vụ bộ lọc và câu chữ giao diện; không phân tích ngược chuỗi hiển thị để tính số liệu Teams.

## 3. Cơ chế đề xuất

### 3.1. Chọn đúng hai lịch

**Tách nhận việc khỏi đọc lịch.** `claim_publish_teams()` chỉ nhận báo cáo đến lượt theo mục 3.5, chuyển sang `sending`, trả mã lần nhận việc, số phần kế tiếp và cặp UUID bản đích/bản trước theo chỉ mục mùa/sequence. Commit ngay, không đọc snapshot trong lúc giữ khóa. Khi chưa có nội dung đã lưu, RPC chỉ đọc kiểm tra lại cặp UUID theo quy tắc dưới đây. Khi gửi tiếp, dùng đúng nội dung đã lưu, không chọn lại phiên bản hay chia lại thẻ.

Nếu đọc lịch lỗi hoặc hết hạn trước khi gọi webhook, ghi lỗi ở bước đọc và chuyển hàng sang `failed` để có thể xử lý lại sau khi khắc phục; không để một bản lỗi chặn các bản kế tiếp. Nếu chưa rõ đã POST hay chưa, đối soát thủ công như mục 4. Không coi lỗi đọc là bản đầu mùa.

- Dùng UUID từ hàng đợi để cố định bản đích. Xác định bản gốc từ `base_version_id` nhất quán của diff; kiểm tra cùng mùa và đứng trước bản đích. Khi không có thông tin gốc trong diff, dùng bản có `publish_sequence` lớn nhất nhỏ hơn bản đích trong cùng mùa như màn hình so sánh. Nếu các nguồn mâu thuẫn, dừng suy luận chi tiết và ghi lý do.
- Không đọc bản nháp, lịch vận hành hiện tại hay “hai bản mới nhất” ở thời điểm gửi. Công bố tiếp theo không được làm thay đổi nội dung tin đang chờ.
- **Bản đầu mùa** là bản không có phiên bản nào cùng mùa đứng trước theo `publish_sequence`, không phải lần đầu hệ thống gửi Teams. Trả khoảng hiệu lực, quy mô mùa, sản lượng từng tháng có khai thác và tổng hợp theo hãng. Đếm số hiệu theo bộ (hãng, số hiệu chuẩn, chiều) duy nhất trong mùa, không cộng dồn số hiệu giữa các tháng. Không liệt kê từng chuyến, không chạy phân tích thay đổi, không coi lịch trước bằng 0. Nếu có bản trước nhưng thiếu snapshot, cảnh báo thiếu dữ liệu, không chuyển sang mẫu đầu mùa.
- So sánh các lượt đang hoạt động của hai snapshot. Dùng diff khoanh vùng danh tính bị thay đổi ở **cả hai phía**, rồi lấy đủ ngày kể cả ngày không đổi của các chuyến đó. Không chuyển hai snapshot nguyên mùa qua webhook hay đưa vào hàng đợi.
- Đề xuất dùng ngày bay theo lịch tại DAD (`scheduledDate`, dự phòng `date`) cho thứ và ngày hiển thị, giữ `operationalDate` để đối soát. Ghi rõ ngày hôm sau cho cặp qua đêm. Xác nhận quy ước bằng mẫu thực trước khi duyệt.
- Tạo `changed_keys` từ cả hai trạng thái của diff trước khi lọc snapshot. Dùng cùng quy tắc ở SQL khi tạo khóa và khớp ngày không đổi, rồi chuyển khóa chuẩn sang tầng phân tích. Chuẩn hóa chữ hoa, khoảng trắng, bỏ đúng một tiền tố hãng khớp, giữ hậu tố. Chỉ đồng nhất `VU0860`, `0860` và `860` khi quy ước số hiệu của hãng cho phép và không gây nhập nhằng; không gộp `860A` với `860`. Giữ số hiệu gốc để đối soát. Nếu nhiều chuỗi cùng khớp, lấy đủ ứng viên, không tự nhập chúng thành một chuyến.
- Với bản cập nhật, lấy thêm chiều liên kết của các lượt thay đổi ở từng snapshot, kể cả khi chiều đó không có trong diff. Giữ ngày, chiều, chặng và bằng chứng liên kết hai chiều để kiểm tra cặp. Không tính chuyến chỉ dùng làm ngữ cảnh vào số chuyến thay đổi.

### 3.2. Phân loại theo bằng chứng

Xét hãng + số hiệu chuẩn hóa + chiều trước, sau đó kiểm tra chặng, giai đoạn, giờ và liên kết để tách các chuỗi khác nhau. Không dùng giờ hoặc loại tàu làm khóa bất biến vì chính các trường này có thể thay đổi. Không tự ghép hai số hiệu chỉ vì có cùng sản lượng.

| Bằng chứng từ lịch trước/sau | Cách viết |
|---|---|
| Không có chuyến ở một phía trong cả phạm vi mùa, đã loại trừ đổi chặng/đổi định danh | Bổ sung chuyến mới hoặc ngừng khai thác trong lịch mùa |
| Cùng chuyến, thay đổi đầu/cuối giai đoạn, phần giao nhau giữ lịch | Bắt đầu sớm/muộn hơn, kéo dài hoặc rút ngắn thời gian khai thác |
| Hai lịch tuần đều xác nhận được, khác thứ nhưng bằng số lượt/tuần | Đổi ngày khai thác; ghi thứ cũ → mới, tần suất giữ nguyên và chênh lệch lượt thực tế |
| Số lượt/tuần tăng hoặc giảm trong giai đoạn tương ứng | Tăng/giảm tần suất X → Y chuyến/tuần; nêu thứ thay đổi |
| Chỉ một vài ngày ngoài lịch thường lệ | Bổ sung/bỏ các ngày cụ thể; nếu xác nhận được chuyển ngày thì ghi ngày cũ → mới. Không suy diễn thành thay đổi dài hạn |
| Cùng lượt thay đổi giờ, tàu hoặc chặng được xác nhận | Nêu giá trị trước → sau, phân theo giai đoạn nếu khác nhau; tính lệch phút có xét đổi ngày |
| Có nhiều thay đổi cùng chuyến | Một mục chi tiết với nhiều dòng thuộc tính. Không bỏ mất thay đổi giờ/tàu khi đã nhận diện đổi ngày |
| Nhiều khả năng ghép hoặc lịch thiếu bằng chứng | Chỉ nêu ngày và thay đổi xác nhận được. Không gắn nhãn tăng/giảm tần suất, mở mới hoặc ngừng bay |

**Phân đoạn và kiểm chứng lịch tuần**

1. Không dùng nguyên `identity()` vì khóa hiện chứa cả giờ, tàu và chặng. Gom ứng viên theo `(hãng, số hiệu chuẩn, chiều)` rồi đối chiếu các chuỗi trong nhóm. Ghép khi có bằng chứng duy nhất; so sánh giờ, tàu, chặng sau khi ghép. Tách các đường bay song song, không biến mọi chênh lệch chặng thành đổi đường bay.
2. Đặt hai lịch lên cùng trục tuần T2–CN theo ngày tại DAD. Giữ số lượt từng ngày và phân biệt ngày ngoài hiệu lực với ngày không bay. Chia đoạn theo biên tuần đã chuẩn hóa khi lịch nền thay đổi, **không cắt theo ngày bay đầu/cuối riêng từng phía**. VU8603 thuộc một đoạn gồm hai tuần 04–10 và 11–17/01/2027, không tách riêng 04/01 và 16/01. Biên tuần chỉ dùng để so sánh: giữ nguyên ngày thực để tính lượt và hiển thị. Nếu hiệu lực đổi giữa tuần, giữ đúng mốc nguồn và kiểm tra phần tuần lẻ riêng, không ngoại suy ngày bay. Chỉ báo đoạn khác biệt.
3. Thay điều kiện `distance(start, end) >= 13` của `explain()` bằng bằng chứng lặp: với từng phía, mỗi thứ trong mẫu phải xuất hiện với đúng số lượt trong ít nhất hai tuần liên tiếp, cách nhau 7 ngày. Chỉ đi qua ranh giới hai tuần không đủ. VU8603 có T2/T4/T6 ngày 04, 06, 08, 11, 13, 15/01 và T3/T5/T7 ngày 05, 07, 09, 12, 14, 16/01/2027. Dù hai biên cách nhau 12 ngày, cả hai mẫu đều lặp đủ. Không thêm ngày 17/01 nếu nguồn không xác nhận.
4. Với ngoại lệ thêm/bỏ lượt, đề xuất tối đa 2 ngày sai khác trong cả đoạn ít nhất 4 tuần, nằm giữa các tuần ổn định và không tạo mẫu mới lặp lại. Ghi chính xác ngày và số lượt, không suy đoán nguyên nhân. Không gộp thay đổi ở biên vào ngoại lệ. Nếu vượt ngưỡng, tìm đoạn ổn định khác hoặc liệt kê ngày, không tự kết luận đổi tần suất.
   - **Ngoại lệ thuộc tính:** đối chiếu giờ và tàu riêng sau khi xác định lịch nền. Nếu lịch tuần ổn định trong 4 tuần và chỉ 1–2 ngày đổi giờ hoặc tàu, nêu từng ngày với giá trị trước → sau, không chia lại lịch tuần, không tính thêm/bỏ lượt. Khi thuộc tính đổi kéo dài, ghi đúng giai đoạn áp dụng, kể cả khi bắt đầu giữa tuần. Chỉ dùng nhãn “Chung cả hai giai đoạn” khi thay đổi đúng cho cả hai.
5. Mở rộng từng mẫu theo biên thực và cộng/trừ ngoại lệ phải khôi phục đúng số lượt **từng ngày** ở từng phía. Nếu không khớp hoặc có nhiều cách giải thích ngang nhau, chỉ nêu dữ kiện đã xác nhận. Không dùng ngưỡng ngoại lệ để bỏ qua lượt khi tính tổng.

**Ghép cặp sau khi phân tích từng chiều.** Mặc định gộp đến và đi thành một mục nếu liên kết qua lại là duy nhất và lịch khớp theo từng lượt tại DAD, kể cả chuyến đi ngày kế tiếp. Kiểm tra cả hai snapshot đối với cặp đang tồn tại; cặp thêm mới hoặc bỏ hẳn chỉ kiểm tra phía có lịch. Không suy ra cặp từ số hiệu liên tiếp, cùng hãng, chặng khứ hồi hay giờ gần nhau.

**Ngày neo của cặp là ngày đến tại DAD.** Trong từng snapshot, dựa vào liên kết đã xác nhận để quy từng lượt đi về ngày đến tương ứng trước khi so sánh thứ và tần suất chung. Không so trực tiếp hai tập thứ, không tự lùi mọi giờ đi sau nửa đêm một ngày. Nếu độ lệch ngày thay đổi, ghi riêng độ lệch trước → sau theo giai đoạn. Giữ ngày thực của mỗi chiều để tính sản lượng và mô tả thay đổi riêng.

Ví dụ VN123/124 đến 23:30, đi 00:30 hôm sau: **T2, T4, T6 → T3, T5, T7 (theo ngày đến; chiều đi +1 ngày)**. Thứ thực của chiều đi là T3, T5, T7 → T4, T6, CN.

| Tình huống | Cách trình bày |
|---|---|
| Cùng đổi ngày, tần suất hoặc tàu | Ghi thay đổi chung một lần. Chỉ tính cặp/tuần khi ghép đủ từng lượt trong giai đoạn. |
| Hai chiều đổi giờ khác nhau | Dùng chung tiêu đề, ghi riêng giờ đến và giờ đi trước → sau. Đánh dấu `(+1 ngày)` cho giờ thuộc ngày kế tiếp so với ngày đến. |
| Chỉ một chiều thay đổi | Giữ tên cặp nếu liên kết được xác nhận. Ghi rõ số hiệu và nội dung của chiều thay đổi; không gán thay đổi cho chiều còn lại. |
| Khác giai đoạn hoặc có ngày lẻ không ghép được | Dưới cùng tiêu đề, ghi giai đoạn của từng chiều còn liên kết. Tách các lượt không ghép được thành mục riêng, không lặp lại lượt đã gộp. |
| Đổi đối tác ghép cặp | Ghi một lần, ví dụ `VN123/124 → VN123/126`. Không lặp lại việc đổi cặp ở mục riêng của VN124 hoặc VN126. Không suy ra hủy hay thêm chuyến từ thay đổi liên kết. |
| Chuyến đơn, liên kết một chiều hoặc nhiều ứng viên | Trình bày từng chiều riêng, không đoán cặp. |

**Chống lặp khi đổi cặp:** trong từng lần khai thác, nối các lượt theo liên kết cũ và mới đã xác nhận, dùng đối chiếu trước/sau để nhận ra cùng một lượt. Mỗi nhóm liên thông là một mục chứa đủ các liên kết trước → sau và mọi thay đổi riêng của các lượt liên quan. Không nối các ngày chỉ vì trùng số hiệu. Sau đó mới gộp các ngày có cùng mẫu. Nếu không xác định được đối tác duy nhất, nêu dữ kiện từng chiều thay vì tạo liên kết giả.

### 3.3. Sản lượng theo tháng có thay đổi

- Với mỗi snapshot, đếm **toàn bộ lượt kế hoạch đang hoạt động của mùa trong từng tháng**, kể cả chuyến không đổi. Dùng tháng/năm của ngày bay tại DAD ở từng phía, không dùng ngày công bố hay ngày đầu của giai đoạn. Tính trong SQL trước khi lọc theo `changed_keys`; chỉ trả số tổng hợp theo tháng và chi tiết các chuyến liên quan.
- Ghép theo `YYYY-MM` trên tập tháng của cả hai bản. Khi đủ hai snapshot, tháng chỉ có ở một phía tính 0 ở phía kia. Chênh lệch = sau − trước. Chỉ hiện tháng có chênh lệch khác 0, theo thứ tự thời gian. Quy tắc này không loại bất kỳ mục chi tiết nào.
- Nếu chuyển một lượt từ 31/12/2026 sang 01/01/2027, phải hiện cả hai tháng dù tổng mùa không đổi. Nếu mọi tháng đều cân bằng, chỉ ghi “Sản lượng các tháng không đổi” và vẫn mô tả thay đổi lịch. Thiếu dữ liệu không đồng nghĩa với không đổi.
- Tổng các tháng từng phía phải khớp `total_flight_count`, tổng chênh lệch tháng phải khớp chênh lệch hai phiên bản. Chỉ bản đầu mùa hiển thị tổng kế hoạch mùa, kèm số liệu từng tháng và từng hãng; bản cập nhật chỉ dùng tổng mùa để đối soát nội bộ. Đây không phải số lượt thực bay.
- Chênh lệch từng chuyến = số lượt sau − số lượt trước trong cùng phạm vi so sánh. Giữ 3 chuyến/tuần vẫn có thể giảm 1 lượt vì biên giai đoạn. Không tự quy nguyên nhân cho biên nếu chưa kiểm chứng.
- Nếu một chuyến tăng 6 và chuyến khác giảm 6, tổng mùa không đổi nhưng vẫn nêu cả hai biến động. Không ghép thành đổi ngày.
- Đếm tổng chuyến bị ảnh hưởng theo danh tính duy nhất; nhóm loại thay đổi có thể giao nhau, không cộng các nhóm thành tổng. Tính số liệu trên toàn phiên bản trước khi chia phần.
- Đánh số mục sau khi gộp. Hai chiều cùng đổi là **1 mục, 1 cặp, 2 chuyến bị ảnh hưởng**; nếu chỉ chiều đi đổi thì vẫn 1 mục nhưng chỉ 1 chuyến bị ảnh hưởng. Tính sản lượng từng lượt theo tháng của chính chiều đó, không dồn cả cặp vào tháng đến. Ví dụ thêm một cặp đến 31/12 và đi 01/01: mỗi tháng tăng 1 lượt.

### 3.4. Nội dung báo cáo Teams

**Bố cục Adaptive Card 1.4**

- Tiêu đề là mùa và mã bản đích. Dòng phụ ghi bản so sánh thực tế, người công bố nếu có và giờ Việt Nam. Bản đầu ghi “Công bố đầu mùa” thay mốc so sánh.
- Dùng `FactSet` cho **Sản lượng thay đổi theo tháng**: mỗi dòng `MM/YYYY: trước → sau lượt (±chênh lệch)`. Bản đầu không so sánh với 0. Tổng quan giúp định hướng, không thay thế chi tiết. Đặt `skippedDays` ngay dưới tổng quan nếu khác 0.
- Dùng `TextBlock` có xuống dòng cho chi tiết. `Good` cho tăng, `Attention` cho giảm, `Accent` cho đổi lịch, `Warning` cho thiếu dữ liệu. Luôn kèm chữ hoặc dấu, không dựa vào màu. Kiểm tra màn hình hẹp, không cắt mất tên bản hay đơn vị.
- Mỗi cặp dùng **một dòng tiêu đề chung**, đến trước, đi sau: `VN123/124 · HAN–DAD–HAN`. Chỉ lược mã hãng thứ hai khi trùng hãng; giữ nguyên số hiệu và hậu tố. Ghép chặng từ hành trình thực, không mặc định sân bay đi tiếp là sân bay xuất phát. Chuyến đơn giữ dạng `số hiệu · chặng (chiều)`. Ghi giờ tại DAD nếu có một giờ tham chiếu rõ ràng. Nếu giờ thay đổi, chỉ nêu ở dòng so sánh. Thứ tự: giai đoạn → lịch tuần và tần suất → chênh lệch lượt → giờ, tàu, chặng thay đổi.
- Nếu cùng số hiệu và chiều có nhiều lượt trong ngày, ghi rõ số lượt: `T2, T4, T6 (2 lượt/ngày) · 6 chuyến/tuần`. Nếu số lượt khác nhau theo thứ, ghi riêng từng nhóm, ví dụ `T2, T4 (2 lượt/ngày) · T6 (1 lượt) · 5 chuyến/tuần`. Tách theo giờ khi các lượt có thay đổi khác nhau; không tính lặp dòng tổng và dòng theo giờ.
- **Chỉ các bản cập nhật từ phiên bản thứ hai mới liệt kê chi tiết, bắt buộc đủ 100% thay đổi.** Mỗi chuyến phải có đủ giai đoạn, ngày ngoại lệ và mọi thuộc tính thay đổi, kể cả khi sản lượng không đổi. Có thể viết chung các ngày lặp theo lịch tuần nếu khôi phục được chính xác từng lượt. Không thay danh sách bằng số lượng mục còn lại. Xếp theo độ lớn tuyệt đối của chênh lệch lượt, rồi theo số hiệu, chiều và chặng để giữ thứ tự ổn định.
- Nếu toàn bộ nội dung vừa một thẻ, gửi một thẻ. Nếu không, đo kích thước JSON theo byte UTF-8 gồm cả tiêu đề và phần bao webhook, chia theo giới hạn đã kiểm chứng trên Workflows. Ưu tiên ngắt giữa các mục, giữ hai chiều cùng thẻ. Nếu một mục quá dài, ngắt theo giai đoạn hoặc danh sách ngày, lặp lại số mục, tiêu đề đầy đủ và nhãn “tiếp theo”; không đếm lại mục.
- Phần đầu có tổng quan theo tháng. Mỗi phần ghi mã phiên bản, bản so sánh nếu có, **Phần i/N** và số thứ tự mục xuyên suốt báo cáo. Ví dụ cách đánh số khi 20 mục cần ba thẻ: `Phần 1/3 · Mục 01–08/20`, `Phần 2/3 · Mục 09–15/20`, `Phần 3/3 · Mục 16–20/20`. Số mục mỗi thẻ phụ thuộc dung lượng, không cố định.
- `publish_notes` chỉ xuất hiện một lần ở **Phần 1**, sau tổng quan và cảnh báo, trước chi tiết. Nếu trống thì bỏ dòng. Loại URL và tính cả ghi chú khi đo dung lượng trước khi chia thẻ. Nếu riêng phần đầu đã vượt giới hạn, báo lỗi trước POST để xử lý, không âm thầm cắt ghi chú hay bỏ chi tiết.
- Thẻ đọc độc lập, không có liên kết, nút mở ứng dụng hoặc lời mời xem thêm. Không gửi UUID, JSON, thông tin nội bộ hoặc webhook URL.

**Sáu mẫu duyệt nội dung** — dữ liệu minh họa, không phải bản trích production. B là bản đầu mùa rút gọn; A, C, D, E, F là các bản cập nhật.

#### A. Cặp chuyến đổi ngày, không đổi sản lượng

> **Cập nhật lịch bay mùa W26 · W26-12DEC26**  
> So với W26-10DEC26 · Nguyễn Văn A · 14:30 12/12/2026 (GMT+7)  
> **Sản lượng các tháng không đổi**  
> 1 cặp đổi ngày khai thác  
> **VU8604/8603 · SGN–DAD–SGN**  
> 04–16/01/2027 · T2, T4, T6 → **T3, T5, T7**  
> Giữ nguyên 3 cặp/tuần · 6 cặp, 12 lượt trong giai đoạn.

Đối chứng cho **một chiều riêng lẻ**: nếu có 36 lượt cũ và 35 lượt mới, chỉ khi lịch tuần hai phía đã được xác nhận mới viết: **“Đổi ngày khai thác, giữ nguyên 3 chuyến/tuần. Giảm 1 lượt trong giai đoạn điều chỉnh.”** Phần tổng quan vẫn tính theo tháng từ toàn bộ lịch, không lấy mức giảm của riêng chuyến này.

#### B. Công bố đầu mùa

> **Lịch bay mùa S27 · S27-04DEC26**  
> Công bố đầu mùa · 20:05 04/12/2026 (GMT+7)  
> **Hiệu lực:** 28/03–30/10/2027  
> **Tổng kế hoạch mùa: 39.060 lượt · 180 số hiệu (theo chiều) · 2 hãng**  
> **Sản lượng kế hoạch theo tháng (lượt)**  
> 03/2027: 720 · 04/2027: 5.400 · 05/2027: 5.580  
> 06/2027: 5.400 · 07/2027: 5.580 · 08/2027: 5.580  
> 09/2027: 5.400 · 10/2027: 5.400  
> **Theo hãng**  
> VN: 100 số hiệu · 21.700 lượt  
> VJ: 80 số hiệu · 17.360 lượt

#### C. Một cặp chuyến, hai giai đoạn và nhiều thay đổi

> **Cập nhật lịch bay mùa W26 · W26-20DEC26**  
> So với W26-18DEC26 · 09:00 20/12/2026 (GMT+7)  
> **01/2027: 5.120 → 5.136 lượt (+16)**  
> 1 cặp: tăng tần suất, đổi giờ và đổi tàu  
> **VU8604/8603 · SGN–DAD–SGN**  
> • **04–31/01/2027:** T2, T4, T6 → T2 đến T6 · 3 → 5 cặp/tuần · **+16 lượt** (8 đến, 8 đi). Chỉ VU8603 đổi giờ đi: 08:00 → 08:30.  
> • **01–28/02/2027:** Giữ 3 cặp/tuần, giờ đi 08:00 và số lượt không đổi.  
> **Chung cả hai giai đoạn:** Cả hai chiều đổi tàu A320 → A321.

#### D. Ngoại lệ ngày lẻ và trường hợp chưa đủ bằng chứng

> **Cập nhật lịch bay mùa W26 · W26-22DEC26**  
> So với W26-20DEC26 · 10:15 22/12/2026 (GMT+7)  
> **01/2027: 5.128 → 5.126 lượt (−2)**  
> 1 chuyến điều chỉnh ngày riêng lẻ  
> **VN123 · HAN–DAD (Đến) · 09:10**  
> Không khai thác ngày 01 và 02/01/2027 · Giảm 2 lượt. Lịch tuần còn lại vẫn bay hằng ngày.

Nếu chỉ xác nhận được hai ngày bỏ mà chưa đủ lịch nền, thay câu cuối bằng “Không khai thác ngày 01 và 02/01/2027 · Giảm 2 lượt.” Không ghi “hằng ngày” hay “giảm tần suất”.

#### E. Có ngày do lịch ngày quản lý

> **Cập nhật lịch bay mùa W26 · W26-24DEC26**  
> So với W26-22DEC26 · 16:30 24/12/2026 (GMT+7)  
> **Sản lượng các tháng không đổi**  
> 1 chuyến đổi giờ  
> **Lưu ý:** 3 ngày do lịch ngày quản lý không được ghi đè khi công bố. Số liệu trên là kế hoạch mùa.  
> **VN123 · HAN–DAD (Đến)**  
> 18/01/2027 · 09:10 → **09:25** · Muộn hơn 15 phút.

#### F. Chuyển ngày qua tháng, tổng số lượt không đổi

> **Cập nhật lịch bay mùa W26 · W26-26DEC26**  
> So với W26-24DEC26 · 11:00 26/12/2026 (GMT+7)  
> **Sản lượng thay đổi theo tháng**  
> 12/2026: 5.010 → 5.009 lượt **(−1)**  
> 01/2027: 5.126 → 5.127 lượt **(+1)**  
> 1 chuyến chuyển ngày bay  
> **VN123 · HAN–DAD (Đến) · 09:10**  
> Chuyển từ 31/12/2026 sang 01/01/2027.

### 3.5. Gửi tiếp báo cáo nhiều phần, không xen phiên bản

**Một kênh, một báo cáo đang xử lý.** Trong giao dịch claim ngắn, tuần tự hóa việc chọn đầu hàng theo kênh. Nếu có `sending` còn hạn hoặc `partial` chưa đến giờ, trả về không có việc; không dùng `SKIP LOCKED` để nhảy sang bản tiếp theo. Ưu tiên `partial` đến hạn trước `pending`. Khi không có báo cáo dở, chọn `pending` theo thứ tự xếp hàng, dùng `publish_sequence` để phân xử khi cùng thời điểm. Không giữ khóa SQL trong lúc đọc lịch hoặc gọi mạng.

Lưu nội dung đã chia theo `(version_id, part_index)` trước POST đầu tiên. Số phần bắt đầu từ 1. Lưu `next_part_index`, `next_attempt_at`, `lease_until` và mã lần nhận việc. Mọi cập nhật phải khớp mã lần nhận và phần hiện tại. Ngay trước POST, kiểm tra quyền xử lý còn hiệu lực và ghi dấu bắt đầu gửi trong cùng giao dịch. Worker cũ mất quyền không được POST hoặc cập nhật tiến độ.

| Tình huống | Quyết định |
|---|---|
| `pending` hoặc `partial` đến hạn | Cấp quyền xử lý có thời hạn, chuyển `sending`. Chỉ lấy phần chưa được xác nhận kế tiếp. |
| HTTP thành công | Ghi nhận phần được tiếp nhận và tăng chỉ số trong cùng giao dịch. Còn phần thì chuyển `partial`, nhả quyền; chỉ phần cuối mới chuyển báo cáo sang `accepted`. |
| Sắp hết ngân sách 45 giây trước POST | Lưu tiến độ, chuyển `partial`, giữ nguyên phần chưa gửi và nhả quyền. Không ghi lỗi. Lượt sau tiếp tục từ phần đó. |
| HTTP 429 | Giữ nguyên chỉ số, chuyển `partial`. Đặt thời điểm gửi lại không sớm hơn cả nhịp kênh và `Retry-After` (số giây hoặc ngày giờ HTTP). Nếu thiếu hoặc không hợp lệ, chờ lần lượt 30, 60, 120 giây. Sau 3 lần thử lại vẫn bị từ chối thì ghi `failed`, cảnh báo vận hành và vẫn tôn trọng thời gian chờ của kênh. |
| Hết quyền xử lý | Nếu chưa ghi dấu POST, thu hồi quyền và chuyển `partial`. Nếu đã bắt đầu POST nhưng chưa có kết quả lưu bền vững, chuyển `uncertain`; không tự gửi lại. |
| Lỗi đã xác nhận không gửi được | Ghi `failed` kèm bước và số phần, cho bản sau tiếp tục. Không tự chen phần lỗi vào bản mới. |
| Mất kết nối, phản hồi không rõ hoặc lỗi lưu sau POST | `uncertain` chặn gửi tiếp trên kênh đến khi đối soát Workflows. Xác nhận đã nhận thì tiến sang phần sau hoặc hoàn tất; xác nhận chưa nhận thì thử lại đúng phần đó. |

**Nhịp gửi đề xuất:** tối đa một POST mỗi lượt worker, cách nhau ít nhất 15 giây trên cùng kênh, kể cả khi chuyển phiên bản. Lưu mốc chờ ở cấp kênh để nhiều worker cùng tuân thủ, không ngủ trong giao dịch. Đây là lựa chọn vận hành, không phải hạn mức Microsoft công bố. Kiểm tra nhịp thực tế trên staging; thứ tự POST không tự bảo đảm thứ tự hiển thị nếu Workflows xử lý song song.

**Cảnh báo và giải tỏa kênh**

- Giám sát độc lập với worker gửi tin. Báo ngay cho trực vận hành qua kênh khác khi có `uncertain`, hoặc khi báo cáo đầu hàng chưa tiến thêm phần nào trong 15 phút kể từ lúc lên đầu hàng hoặc lần tiến gần nhất. Không đặt lại đồng hồ khi chỉ nhận việc hoặc thử lại. Gộp cảnh báo trùng theo kênh, phiên bản, phần và sự cố; ghi thời gian chờ và bước lỗi, không kèm webhook. Không tự giải tỏa theo thời gian.
- Sau khi đối soát Workflows, dùng RPC nội bộ `resolve_publish_teams_uncertain(version_id, part_index, attempt_id, decision, reason)` thay cho `UPDATE` thủ công. Chỉ cấp quyền cho vận hành được ủy quyền. Khóa và kiểm tra đúng hàng đầu kênh, trạng thái `uncertain`, phần hiện tại và lần POST chưa rõ kết quả. Từ chối yêu cầu cũ, lặp hoặc sai quyền. Ghi người xử lý, thời điểm, lý do và bằng chứng đối soát cùng chuyển trạng thái trong một giao dịch.
- `advance`: đã xác nhận tiếp nhận, đánh dấu phần này như khi HTTP thành công; sang `partial` hoặc `accepted` nếu là phần cuối. `retry`: đã xác nhận chưa tiếp nhận, trở về `partial` đúng phần đó, vẫn tuân thủ nhịp kênh. `fail`: vận hành quyết định ngừng báo cáo, đánh dấu `failed`, giữ lịch sử phần đã gửi và nhường kênh cho bản sau. Nếu chưa có kết luận, giữ `uncertain`. RPC không trực tiếp POST.

## 4. Các bước thực hiện sau khi duyệt

### Giai đoạn 1 — Chốt dữ liệu đối chiếu

- [x] Đọc production bằng giao dịch `READ ONLY`, không gọi worker. Không có `supabase_migrations.schema_migrations`; xác minh trạng thái triển khai theo thân hàm, dấu hiệu bản vá và bảng lưu định nghĩa trước migration, không khẳng định lịch sử đầy đủ. `seasonal_draft_planning_state_v1` khớp 20260928190000, `seasonal_planning_diff_v1` khớp 20261218090000 (chuẩn hóa CRLF). `commit_seasonal_publish_v1` có `changed_pairs_v1` và 5 nhánh `PT409`; `get_seasonal_schedule_changes_v1` có 1 nhánh `PT409`, phù hợp 20261220110000. Chưa thấy `get_publish_pattern_summary` hoặc `claim_publish_teams` trong schema public.
- [x] Đối chiếu hai cặp trước/sau và một bản đầu mùa. Cả năm snapshot có đủ `scheduledDate` cho các lượt active. Dùng ngày này tại DAD để tính tháng và thứ, không thay bằng `operationalDate`. Phân biệt khoảng phiên bản và ngày có chuyến thực tế.
- [x] Lưu [dữ liệu đối chiếu đã loại thông tin cá nhân](../../../app/supabase/tests/fixtures/publish_teams_phase1.json) từ [truy vấn chỉ đọc](../artifacts/2027-01-01-publish-teams-audit.sql). `calendars` nhóm ngày thực theo tháng, giờ và liên kết, không phải mẫu tuần suy diễn; `op_offset` và `mate_offset` là độ lệch ngày vận hành và ngày của chiều liên kết so với ngày bay. `WE202ChangesByOperationalDate` bổ sung từ `changed_fields` và trạng thái trước/sau của diff, chỉ lấy trường phân bổ thay đổi. `expected` là đáp án nghiệp vụ. Các mẫu A–F phía trên vẫn là minh họa, không phải kết quả production.

**Đáp án production — W26-12DEC26 so với W26-10DEC26.** 18.463 → 18.486 lượt (+23). Tháng 12/2026: 4.242 → 4.254; 02/2027: 4.459 → 4.472; 03/2027: 4.251 → 4.249. Tháng 11 và 01 không đổi. Có 52 ngày bỏ qua khi áp dụng vận hành, không trừ khỏi kế hoạch.

- VU8603 DAD–MNL 22:45: T2/T4/T6 (04/01–26/03) → T3/T5/T7 (05/01–25/03). VU8604 MNL–DAD 05:25: T3/T5/T7 (05/01–27/03) → T4/T6/CN (06/01–26/03). Mỗi chiều giữ 3 chuyến/tuần, 36 → 35 lượt, giảm 1 lượt tháng 3. **Hai mục riêng:** cả hai snapshot đều không có liên kết cặp cho hai số hiệu này.
- MR693/694 UBN–DAD–UBN: thêm 6 cặp tháng 12 (+12 lượt). T7 ngày 12, 19, 26 đến 13:30, đi 14:30; T3 ngày 15, 22, 29 đến 14:30, đi 00:20 hôm sau. VU640 DAD–KHH 09:20: thêm 13 lượt 03–20/02/2027, T2/T4/T6/T7/CN.
- WE201/202 ICN–DAD–ICN: 27 cặp theo ngày đến 01–27/03/2027, đến 21:15 → 23:45, đi 22:35 → 00:45 (+1 ngày); riêng 04 và 06/03 giờ đi cũ là 23:00. Hai ngày đó snapshot mới không còn BHS CT02, phân bổ nhóm, giờ check-in 19:35–21:45 và quầy 39–44 (04/03), 40–47 (06/03). Không suy ra đã xóa phân bổ thực tế. Số lượt không đổi.

**S27-29DEC26.4 so với S27-29DEC26.3.** 40.248 → 40.279 lượt. 9G364 DAD–AMD, 28/03–30/10/2027: 6 → 7 chuyến/tuần, thêm 31 lượt T6 lúc 19:30. Trong 186 lượt cũ lúc 19:20, 124 lượt T2/T4/T5/CN chuyển sang 19:30, 62 lượt T3/T7 chuyển sang 20:00. Tháng 04–10 lần lượt +5, +4, +4, +5, +4, +4, +5; tháng 03 không đổi.

**S27-04DEC26.** Không có bản trước cùng mùa dù `publish_sequence` là 9. Khoảng phiên bản 27/03–30/10/2027, lượt đầu ngày 28/03. Tổng 39.965 lượt · 221 số hiệu theo chiều · 42 hãng. Tháng 03–10 lần lượt 695, 5.488, 5.699, 5.483, 5.735, 5.665, 5.594, 5.606 lượt. Không tính chênh lệch so với 0.

**Điều kiện qua bước:** truy ngược được từng con số và từng thứ trong tuần về lịch nguồn.

### Giai đoạn 2 — Chuẩn hóa dữ liệu cho worker

- [x] Migration `20270101100000_publish_teams_queue` và `20270101101000_publish_teams_read`, rollback theo thứ tự ngược. Không thay trigger hoặc giao dịch công bố. Dừng timer trước khi chuyển hợp đồng. Migration từ chối khi có hàng `sending` hoặc `uncertain`. Rollback từ chối khi còn phần dở, thời gian chờ, lịch sử giải tỏa hoặc lô đã tạo nhưng thất bại; không xóa hàng để vượt kiểm tra.
- [x] `claim_publish_teams()` chốt cặp UUID. `read_publish_teams()` kiểm tra phiên bản, snapshot và quyền nhận việc, trả một JSON gồm tổng tháng, hãng cho bản đầu hoặc lịch liên quan và thay đổi cho bản cập nhật. Không phân trang. Trường `patterns` phục vụ cách diễn giải diff hiện có đến khi hoàn thành Giai đoạn 3.
- [x] Giám sát độc lập và giải tỏa theo mục 3.5. Khi triển khai staging, cài `deploy/publish-teams/monitor.py` tại `/opt/seasonal-publish-teams/monitor.py` cùng hai unit `seasonal-publish-teams-monitor.*`. Cấp hai file cấu hình curl chỉ chủ quản đọc trong `/etc/seasonal-publish-teams/`: `health.conf` trỏ tới `/rest/v1/rpc/publish_teams_alert` qua HTTPS với header `apikey` và `Authorization` của dịch vụ; `ops.conf` trỏ tới webhook trực vận hành riêng nhận JSON `text`. Không dùng webhook lịch bay. Bật timer giám sát trước timer gửi. Theo dõi lỗi unit giám sát; cảnh báo hàng `failed` trong 15 phút đầu.
- [x] Mỗi lượt xử lý có quyền 60 giây, ghi dấu trước POST, mỗi lần chỉ gửi một phần. Lô đã lưu chỉ đọc lại phần đang chờ. Đối soát Workflows bằng phiên bản và số phần; quản trị viên DB gọi `resolve_publish_teams_uncertain` với mã lần gửi hiện tại và lý do kèm bằng chứng. Không cấp quyền giải tỏa cho worker.
- [x] Kiểm thử cục bộ đo riêng thời gian claim, đọc, kích thước JSON và thời gian đến khi dựng thẻ trên mẫu nhỏ và mẫu thu gọn 4.000 lượt mỗi phía. Worker giới hạn claim 15 giây, dành 19 giây cho ghi dấu, POST và lưu kết quả trong ngân sách 43/45 giây. Chưa đo độ trễ mạng thực tế; cần xác nhận trên staging với hai kết nối DB độc lập, giới hạn payload và lịch toàn mùa trước phát hành.

**Điều kiện qua bước:** worker lấy đúng cặp lịch kể cả khi có phiên bản mới hơn; việc xử lý không cần quyền người dùng và không tiết lộ lịch qua RPC công khai.

### Giai đoạn 3 — Phân tích và dựng thẻ

- [ ] Tách phần phân tích lịch thuần có thể dùng chung từ quy tắc hiện có; xác minh đóng gói được trong Deno và không kéo phụ thuộc giao diện vào Edge Function. Giữ kết quả màn hình cũ ổn định.
- [ ] Trả kết quả có cấu trúc: danh tính, giai đoạn, thứ và tần suất trước/sau, chênh lệch lượt, các thuộc tính đổi cùng lúc, ngoại lệ và mức đủ bằng chứng. Renderer chỉ trình bày, không tự suy luận lại.
- [ ] Trả nhóm cặp đã xác nhận, các thay đổi chung và riêng từng chiều. Kiểm tra mỗi lượt thay đổi xuất hiện đúng một lần sau khi gộp và chia thẻ; đối chiếu số chuyến bị ảnh hưởng và sản lượng từng tháng với kết quả trước khi gộp.
- [ ] Bỏ giới hạn sáu mục trong renderer. Kiểm tra danh sách dài, một mục vượt dung lượng, dấu tiếng Việt, tên trống và ngày qua năm. Ghép các phần và đối chiếu từng chuyến, giai đoạn, ngày, thuộc tính với đầu vào; không chỉ kiểm tra tổng số mục hoặc sản lượng.

**Điều kiện qua bước:** người đọc phân biệt được đổi ngày, đổi tần suất và thay đổi sản lượng ngay ở phần tổng quan.

### Giai đoạn 4 — Nghiệm thu và phát hành có kiểm soát

- [ ] Chạy ma trận bên dưới bằng PGlite và kiểm thử renderer. Từ `app/`, dùng `node --experimental-strip-types supabase/tests/publish_teams_pglite.mjs` và `deno check --no-config supabase/functions/publish-teams-notify/index.ts`; chạy thêm kiểm thử bộ phân tích dùng chung và các nơi gọi bị ảnh hưởng.
- [ ] Render ngoại tuyến các phiên bản tham chiếu; không tạo lại sự kiện công bố và không phát lại hàng đợi production. Duyệt nội dung với người dùng nghiệp vụ.
- [ ] Trên staging, thử báo cáo một thẻ và nhiều phần trên Teams máy tính và điện thoại. Kiểm tra đủ từng phần trên kênh theo mã phiên bản, không chỉ dựa vào HTTP 202.
- [ ] Chỉ triển khai production sau khi được duyệt. Tạm dừng timer khi đổi hợp đồng RPC/Edge, kiểm kê các hàng chưa xử lý, áp dụng migration và Edge tương thích, sau đó mới bật timer. Không tự gửi các phiên bản lịch sử.
- [ ] Theo dõi `pending`, `sending`, `partial`, `failed`, `uncertain`, tuổi hàng đầu kênh và số phần đã tiếp nhận. Với lỗi không rõ kết quả, đối soát theo UUID và số phần trên Workflows. Khi cần rollback, dừng timer, xử lý các báo cáo dở trước khi khôi phục Edge và RPC tương thích; giữ nguyên hàng đợi và lịch công bố.

## 5. Ma trận nghiệm thu tối thiểu

| Tình huống | Kết quả bắt buộc |
|---|---|
| Cùng chuyến, 6 lượt cũ → 6 lượt mới, đổi T2/T4/T6 sang T3/T5/T7 | Một mục đổi ngày, 3 → 3 chuyến/tuần, sản lượng không đổi; không tách thành thêm và bỏ |
| 36 lượt cũ → 35 lượt mới, hai lịch đều 3 chuyến/tuần | Giữ tần suất, giảm 1 lượt; không ghi giảm tần suất |
| T2/T4/T6 → T2 đến T6, diff chỉ có T3/T5 | Tăng 3 → 5 chuyến/tuần; giữ đủ ba ngày không đổi |
| Hàng ngày → T2 đến T7 | Giảm 7 → 6 chuyến/tuần, bỏ CN |
| Hai chuyến tăng/giảm bằng nhau trong cùng tháng | Không liệt kê tháng cân bằng, vẫn có hai nội dung riêng |
| Chuyển lượt qua tháng hoặc năm; tháng mới có hoặc hết khai thác | Hiện cả tháng giảm và tháng tăng, kể cả khi một phía bằng 0; sắp theo tháng/năm |
| Cùng thứ, chỉ thay đổi ngày kết thúc | Kéo dài hoặc rút ngắn giai đoạn, không đổi tần suất |
| Nhiều giai đoạn, kỳ nghỉ, một ngày lẻ hoặc nhiều lượt cùng ngày | Không tạo lịch tuần giả, không làm mất ngoại lệ hoặc lượt trùng ngày |
| Đổi chặng, giờ và tàu; cặp qua đêm; liên kết một chiều | Hiển thị đủ thuộc tính, đúng ngày và lệch phút; không ghép cặp thiếu căn cứ |
| Cặp tăng 3 → 5 cặp/tuần trong 4 tuần | Một mục, +8 cặp = +16 lượt (8 đến, 8 đi) |
| VN123/124, chỉ VN124 đổi giờ đi 08:45 → 09:15 ngày 15/01 | Một tiêu đề cặp, chỉ ghi VN124 đổi giờ, tính 1 chuyến bị ảnh hưởng, không đổi sản lượng |
| Cặp thêm mới đến 31/12 lúc 23:00, đi 01/01 lúc 00:20 | Một mục, giờ đi ghi `00:20 (+1 ngày)`; tháng 12 và tháng 1 mỗi tháng +1 lượt |
| Đổi đối tác ghép cặp, một ngày không đủ hai chiều, cặp dài hơn một thẻ | Nêu liên kết trước/sau nếu đủ căn cứ; tách lượt lẻ; giữ số mục khi sang thẻ, không mất hoặc đếm trùng lượt |
| VN123/124 đổi thứ, chiều đi 00:30 hôm sau | Một lịch tuần theo ngày đến, ghi chiều đi +1 ngày; không dịch tháng sản lượng |
| VN123/124 → VN123/126, VN124 còn đổi giờ | Một mục đổi cặp, giữ giờ cũ/mới của VN124 đúng một lần, không tự báo hủy |
| Nhiều lượt cùng số hiệu trên T2/T4/T6 | 2/2/2 lượt ghi 6 chuyến/tuần; 2/2/1 ghi 5, chỉ rõ thứ và số lượt |
| Mẫu B và bản cập nhật ba phần có ghi chú | Tổng mùa khớp cả tháng lẫn hãng ở B, không hiện tổng mùa ở bản cập nhật; ghi chú chỉ ở phần 1 |
| `uncertain` hoặc đầu kênh không tiến triển 15 phút | Có cảnh báo độc lập, không tự gửi lại. `advance` phần cuối mới hoàn tất; `retry` giữ số phần; `fail` nhường kênh. Hai lệnh đồng thời chỉ một lệnh có hiệu lực; yêu cầu sai quyền hoặc sai lần POST không đổi trạng thái |
| Bản đầu, thiếu snapshot, `noop`, rollback | Phân biệt bản đầu với thiếu dữ liệu; hai trường hợp cuối không gửi |
| VU8603 ngày 04–16/01/2027; đối chứng chỉ có CN và T2 liền kề | Nhận đúng hai chu kỳ ở ca đầu, không gắn nhãn lịch tuần ở ca đối chứng |
| Đổi ngày cùng giờ/tàu; chỉ tăng tháng 1; cách ghi số hiệu khác nhau | Một mục, đủ thuộc tính, đúng giai đoạn; không lọt ngày không đổi hoặc nhập nhầm hậu tố |
| Lịch hằng ngày nghỉ 2 ngày giữa 4 tuần; đối chứng 3 ngày hoặc lặp cùng thứ | Chỉ gộp ngoại lệ khi đủ điều kiện; kiểm tra lại từng ngày và số lượt |
| Đọc snapshot lỗi sau claim; bản khác đang chờ | Không POST, ghi lỗi bước đọc, không giữ khóa hoặc chặn bản sau |
| Sáu mẫu A–F trên Teams mobile | B chỉ có tổng quan; các mẫu cập nhật đủ chi tiết, mốc so sánh, tháng thay đổi và cảnh báo nếu có. Không có URL, nút hoặc lời nhắc mở ứng dụng |
| Bản đầu hàng trăm số hiệu và bản thứ hai là lần đầu bật Teams | Bản đầu không liệt kê số hiệu; tổng lượt theo tháng khớp theo hãng. Bản thứ hai vẫn hiển thị đủ thay đổi |
| 7 mục và 20 mục, kể cả chuyến không đổi sản lượng | Đủ 7/7 và 20/20 mục, không thiếu hoặc trùng chi tiết. Nếu vừa dung lượng thì chỉ một thẻ |
| 20 mục chia ba phần, phần 2 lỗi; hai worker và nhiều phiên bản sát nhau | Không báo hoàn tất sau phần 1. Sau khi xác minh, tiếp tục từ phần 2 đúng phiên bản, không gửi lại phần 1. Đủ 20/20 mục sau khôi phục |
| Một chuyến có nhiều giai đoạn và danh sách ngoại lệ dài hơn một thẻ | Các phần tiếp nối đủ ngày và thuộc tính, vẫn tính một chuyến. Tổng tác động chi tiết khớp từng tháng |
| VU8603 có biên thực 04–15 và 05–16/01/2027 | Một đoạn đổi thứ phủ hai tuần, hiển thị 04–16/01, không sinh hai ngày lẻ giả |
| Bốn tuần giữ lịch, ngày 18/01 đổi giờ và 21/01 đổi tàu | Chỉ ghi từng thuộc tính đúng ngày, không tách lịch nền, chênh lệch lượt bằng 0 |
| V1 tạm dừng sau phần 1/3; V2 đến khi có hai worker | Chờ đúng hạn, gửi V1 phần 2 rồi 3 trước V2; không nhận trùng hoặc ghi `failed` vì tạm dừng |
| Bản cập nhật dài; 429 có `Retry-After` dạng giây, ngày HTTP hoặc thiếu | Không POST dồn; tuân thủ mốc chờ, thử lại đúng phần, dừng khi hết số lần cho phép |
| Hết hạn xử lý trước và sau dấu POST | Chỉ tự nhận lại trường hợp chưa bắt đầu POST; trường hợp chưa rõ phải đối soát. Worker cũ không ghi đè tiến độ |
| Webhook thành công, 429, mất kết nối, lỗi lưu trạng thái sau gửi | Phân biệt tiếp nhận với hiển thị; không tự gửi trùng hoặc ảnh hưởng giao dịch công bố |

**Điểm cần duyệt trước khi viết mã:** dùng ngày bay tại DAD để diễn giải thứ, dùng lượt kế hoạch theo từng chiều để tính sản lượng, và chỉ khẳng định tần suất khi tái tạo được lịch hai phía. Nếu thiếu bằng chứng, ưu tiên nêu ngày cụ thể thay vì đoán.
