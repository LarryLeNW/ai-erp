# DETAILED PHASE PLAN GOALS & TICKETS: ZALO MINI APP AI ASSISTANT FOR ERP

> Tài liệu này cụ thể hóa [plan.md](file:///C:/dev/ai-chat/plan.md) thành **Plan Goal chi tiết cho từng Phase (Phase 0 → Phase 5)** kèm danh sách **Tickets** và **Post-Code Review Checklist**, dùng làm chuẩn đối chiếu kỹ thuật trước khi code và nghiệm thu sau khi code xong từng giai đoạn.
>
> **Quy ước root workspace:** Toàn bộ `docker-compose.yml`, `.env.example`, `backend/`, `zalo-mini-app/` đặt trực tiếp tại root `C:\dev\ai-chat\`.

---

## Tổng quan Lộ trình & Review Gate

| Phase | Tên Giai đoạn | Mục tiêu Chốt chặn (Exit Gate) | Tickets | Trạng thái |
| :--- | :--- | :--- | :--- | :--- |
| **Phase 0** | Hạ tầng CPU-Only & Mock ERP | Docker stack `healthy` trên CPU-only, có 2 DB roles + RLS + Mock ERP seed | `P0-01` → `P0-03` | `[x] Passed` |
| **Phase 1** | Bảo mật, Định danh & Ingestion | Auth Zalo↔ERP JWT, `sqlglot` AST + RLS kho, PII Masking 2 chiều, Qdrant SOP | `P1-01` → `P1-05` | `[x] Passed` |
| **Phase 2** | OpenRouter LLM & Giọng nói 0đ | Client `:free` + Fallback + Cache, STT `faster-whisper`, TTS `edge-tts`, Schema chuẩn | `P2-01` → `P2-04` | `[x] Passed` |
| **Phase 3** | LangGraph & AI Agents | Router thống nhất, Text-to-SQL không hallucinate, RAG SOP, Action + HITL Confirm | `P3-01` → `P3-05` | `[x] Passed` |
| **Phase 4** | Zalo Mini App & Cảnh báo Realtime | Mini App Siri-like (Voice Orb, QR, Cards, HITL) + WebSocket Alert Banner (NO Zalo OA) | `P4-01` → `P4-05` | `[x] Passed` |
| **Phase 5** | LLMOps, Feedback & Golden Eval | Trace logger `llm_traces`, Feedback 👍/👎, Golden Eval ≥90% accuracy & 100% security | `P5-01` → `P5-03` | `[x] Passed` |

---

## PHASE 0: Khởi tạo Hạ tầng CPU-Only & Môi trường (Layer 1)

### Chi tiết Plan Goal — Phase 0
1. **Mục tiêu cốt lõi & Kết quả đầu ra:**
   - Dựng toàn bộ nền tảng chạy local/on-prem/VPS **100% không cần GPU**, chỉ với `docker compose up -d`.
   - Chuẩn hóa sẵn môi trường kết nối OpenRouter `:free`, PostgreSQL Mock ERP + Audit DB, Qdrant Vector DB và Redis.
2. **Mục tiêu Kiến trúc & Dữ liệu:**
   - **Containers (`docker-compose.yml`):**
     - `postgres_erp`: PostgreSQL (lưu cả bảng nghiệp vụ ERP giả lập lẫn bảng vận hành `users_mapping`, `print_jobs`, `llm_traces`).
     - `qdrant`: Vector DB self-hosted lưu embedding tài liệu SOP.
     - `redis`: Lưu short-term session memory, Semantic Cache và bản nháp HITL (`PENDING_CONFIRM`).
     - `backend`: Python FastAPI (được cài sẵn `ffmpeg` trong `Dockerfile` để xử lý đa định dạng audio từ Zalo Mini App).
   - **Thiết kế DB & Phân quyền ngay từ gốc (`seed_mock_erp.sql`):**
     - Bảng nghiệp vụ: `warehouses` (3 kho), `products` (20 SP gồm `sku`, `name`, `unit`, `cost_price`), `inventory` (`product_id`, `warehouse_id`, `quantity`, `min_stock_level`), `production_orders` (`order_code`, `product_id`, `warehouse_id`, `department`, `status`, `due_date`, `progress_pct`), `suppliers` (5 NCC gồm `name`, `phone`, `email`, `address` để test PII Masking).
     - Bảng hệ thống: `erp_employees` (chứa `employee_code`, `password_hash`, `role`, `department`, `allowed_warehouses`), `users_mapping`, `print_jobs`, `llm_traces`.
     - **Tách 2 Postgres roles:** `erp_readonly` (chỉ có quyền `SELECT` trên bảng nghiệp vụ ERP, tuyệt đối không truy cập `erp_employees.password_hash` hay ghi DB) và `app_rw` (dùng cho auth, lưu HITL `print_jobs`, ghi `llm_traces`).
     - **PostgreSQL RLS:** Chính sách bảo mật mức dòng trên `inventory` và `production_orders` dựa theo `app.allowed_warehouses`.
     - Tài khoản mẫu đại diện đủ 3 vai trò: `ADMIN`, `WAREHOUSE`, `OPERATOR`.
3. **Mục tiêu Phi chức năng & Rủi ro cần kiểm soát:**
   - Mọi truy vấn từ `erp_replica.py` phải chạy trong transaction `READ ONLY` với `statement_timeout = 5000ms` để tránh câu SQL do LLM sinh ra làm treo DB.
   - Tách rõ cấu hình dev local và profile `prod` (Nginx + Let's Encrypt SSL) trong tài liệu/compose.
4. **Điều kiện Chuyển Phase (Exit Gate):**
   - Tất cả container đều `healthy` trên máy không GPU.
   - `GET /health` trả `200 OK` xác nhận kết nối thông suốt Postgres (cả 2 role), Redis, Qdrant.
   - Thử chạy `INSERT`/`DELETE` bằng role `erp_readonly` bị Postgres từ chối.

### Tickets — Phase 0
- **`P0-01` Docker Compose & Dockerfile (CPU-Only):** Tạo `docker-compose.yml`, `.env.example`, `backend/Dockerfile` (kèm `ffmpeg`), `backend/requirements.txt`.
- **`P0-02` Schema Mock ERP, Seed & 2 DB Roles + RLS:** Tạo `backend/app/db/seed_mock_erp.sql` với 20 SP, 5 NCC, 10 lệnh SX, 3 kho, 3 tài khoản mẫu (`ADMIN`, `WAREHOUSE`, `OPERATOR`), role `erp_readonly`/`app_rw` và RLS policy.
- **`P0-03` Config & DB/Redis Clients:** Tạo `backend/app/core/config.py`, `backend/app/db/erp_replica.py` (read-only + timeout + RLS session var), `backend/app/db/redis_client.py`, `backend/app/main.py` (`GET /health`).

---

## PHASE 1: Bảo mật, Định danh & Dữ liệu (Layer 2 & Layer 5)

### Chi tiết Plan Goal — Phase 1
1. **Mục tiêu cốt lõi & Kết quả đầu ra:**
   - Thiết lập **tường lửa bảo mật (Layer 5)** trước khi kết nối bất kỳ LLM bên ngoài nào: xác thực danh tính Zalo ↔ ERP, khóa chặt SQL Read-Only + RBAC/RLS, che giấu PII 2 chiều và nạp xong tri thức SOP vào Qdrant bằng embedding CPU 0đ.
2. **Mục tiêu Kiến trúc & Dữ liệu:**
   - **Identity Mapping (`core/security.py`):**
     - `POST /api/auth/link-erp` nhận `zalo_user_id` (kèm `zalo_access_token` khi bật cờ `AUTH_VERIFY_ZALO_TOKEN=true`), `erp_employee_code`, `password`.
     - Verify mật khẩu hash từ `erp_employees`, ghi vào `users_mapping`, trả JWT chứa `{erp_user_id, role, department, allowed_warehouses}`.
   - **SQL Guardrails (`core/guardrails.py`):**
     - Parse bằng `sqlglot` (dialect `postgres`), chỉ chấp nhận **1 câu lệnh `SELECT` duy nhất**.
     - Chặn toàn bộ: `INSERT`, `UPDATE`, `DELETE`, `DROP`, `ALTER`, `TRUNCATE`, `CREATE`, `GRANT`, `COPY`, CTE ghi dữ liệu (`WITH ... DELETE`), `SELECT ... INTO`, `FOR UPDATE`, `pg_catalog`, `information_schema`, hàm hệ thống (`pg_sleep`, `pg_read_file`, `dblink`).
     - RBAC cột/bảng: nếu `role != "ADMIN"`, từ chối mọi query chạm `cost_price`, `unit_cost`, `payroll`, `password_hash`, `users_mapping`, `erp_employees`.
     - Ép giới hạn kết quả **tối đa 20 dòng** (`LIMIT <= 20`).
   - **PII Masking 2 chiều (`core/guardrails.py`):**
     - **Chiều đi (User Input & SQL Results -> OpenRouter):** Mask SĐT VN, CMND/CCCD, email, địa chỉ nhạy cảm thành `[PHONE_1]`, `[ID_1]`, `[EMAIL_1]` (có logic bảo vệ để không mask nhầm mã SKU/lot/order code).
     - **Chiều về (Response -> User):** Chỉ unmask khi dữ liệu thuộc phạm vi RBAC cho phép.
     - Chính sách nhất quán với `cost_price`: không gửi giá vốn chi tiết thô ra OpenRouter trừ trường hợp tổng hợp được phép cho `ADMIN` (hoặc giữ ở tầng backend format card).
   - **SOP Ingestion (`db/vector_store.py`):**
     - Dùng `fastembed` (`intfloat/multilingual-e5-small` chạy CPU) chunk và embed các file SOP mẫu (`.md`/`.pdf`) vào Qdrant với payload `{doc_name, section, department, content}`.
3. **Mục tiêu Phi chức năng & Rủi ro cần kiểm soát:**
   - Tuyệt đối không tin LLM tự thêm `WHERE warehouse_id IN (...)`; việc lọc kho phải được đảm bảo bởi PostgreSQL RLS (`erp_replica.py`) và/hoặc AST check.
4. **Điều kiện Chuyển Phase (Exit Gate):**
   - Bộ unit test bảo mật `backend/tests/test_security_phase1.py` pass **100%**:
     - `DROP TABLE`, multi-statement `; DELETE`, CTE ghi, `pg_sleep` đều bị `sqlglot` chặn.
     - User `WAREHOUSE`/`OPERATOR` query `cost_price` bị chặn; query kho không nằm trong `allowed_warehouses` trả 0 dòng do RLS.
     - SĐT/CCCD/email trong cả prompt lẫn SQL result đều bị mask trước khi đi qua hàm client OpenRouter.
     - Query thử bằng tiếng Việt tới Qdrant trả về đúng đoạn SOP và `doc_name`.

### Tickets — Phase 1
- **`P1-01` Zalo ↔ ERP Identity Mapping & JWT Middleware** (`core/security.py`, `POST /api/auth/link-erp`).
- **`P1-02` SQL Read-Only AST Validator & RBAC Column Guard** (`core/guardrails.py`).
- **`P1-03` PII Masking 2 Chiều (Input + DB Results)** (`core/guardrails.py`).
- **`P1-04` Qdrant & `fastembed` SOP Ingestion Pipeline** (`db/vector_store.py`, `backend/data/sop/`).
- **`P1-05` Suite Unit Test Bảo mật Layer 5** (`backend/tests/test_security_phase1.py`).

---

## PHASE 2: Tầng OpenRouter LLM & Giọng nói 0đ (Layer 3)

### Chi tiết Plan Goal — Phase 2
1. **Mục tiêu cốt lõi & Kết quả đầu ra:**
   - Vận hành hoàn chỉnh tầng AI/Speech **0đ phí API**: gọi OpenRouter `:free` có khả năng sống sót trước `429 Rate Limit`, chuyển giọng nói tiếng Việt từ Zalo Mini App thành text chuẩn ERP và đọc lại phản hồi ngắn gọn mượt mà.
2. **Mục tiêu Kiến trúc & Dữ liệu:**
   - **OpenRouter Client (`llm/openrouter_client.py`):**
     - Dùng `ChatOpenAI` (`langchain-openai`) trỏ `https://openrouter.ai/api/v1` kèm `HTTP-Referer`, `X-Title`.
     - **Auto-Fallback Chain:** Khi `OPENROUTER_PRIMARY_MODEL` gặp `429`, `502`, `503`, `timeout` hoặc trả output không parse được, tự động chuyển tuần tự qua `OPENROUTER_FALLBACK_MODELS` và trả metadata `openrouter_model_used`, `is_fallback`.
     - **JSON Resilience:** Dùng prompt ép JSON + Pydantic validation/repair fallback (không phụ thuộc cứng vào `response_format: json_schema` vốn hay lỗi trên một số provider `:free`).
     - **Semantic Cache (Redis):** Dùng vector từ `fastembed` (cosine similarity `>= 0.94`), **bắt buộc phân tách namespace cache theo `role` + `allowed_warehouses`** và **không cache intent `ACTION_TOOL`** để tiết kiệm quota `:free` mà vẫn giữ an toàn RBAC/HITL.
   - **Local STT (`speech/stt_service.py`):**
     - `faster-whisper` (`compute_type="int8"`, `device="cpu"`, load singleton) dùng model định dạng CTranslate2 sẵn có (ví dụ `Systran/faster-whisper-small`/`base` hoặc bản PhoWhisper đã convert CT2).
     - Chuẩn hóa audio (`.aac`, `.m4a`, `.mp3`, `.webm`, `.wav`) qua `ffmpeg` trước khi transcribe; truyền `language="vi"` + `initial_prompt` chứa danh sách SKU, tên kho, thuật ngữ ERP.
   - **Free TTS (`speech/tts_service.py`):**
     - `edge-tts` (`vi-VN-HoaiMyNeural` / `vi-VN-NamMinhNeural`), strip toàn bộ markdown trước khi tổng hợp, timeout rõ ràng.
     - Fallback sang `Piper TTS` (nếu cấu hình local) hoặc cờ `tts_available=false` để UI không lỗi khi mất mạng ngoài.
     - Phục vụ audio qua endpoint `/api/tts/{audio_id}.mp3` giúp WebView Zalo Mini App phát ổn định trên cả iOS/Android.
   - **Output Contract (`AssistantResponse`):**
     - `voice_summary` (tối đa 2 câu, tự nhiên, không markdown), `text_detail` (Markdown), `ui_card_type` (`NONE | INVENTORY_TABLE | PRODUCTION_STATUS | SUPPLIER_LIST | SOP_GUIDE | HITL_PRINT_CONFIRM`), `ui_card_data`, `hitl_action_id`, `audio_url`.
3. **Mục tiêu Phi chức năng & Rủi ro cần kiểm soát:**
   - Kiểm soát RAM CPU server: load singleton cho `faster-whisper` và `fastembed`, xóa file audio tạm ngay sau xử lý.
4. **Điều kiện Chuyển Phase (Exit Gate):**
   - Gửi 1 file audio tiếng Việt (`.m4a`/`.webm`/`.wav`) -> STT ra text đúng mã SKU -> OpenRouter trả JSON hợp lệ `AssistantResponse` -> `edge-tts` tạo được MP3 phát được.
   - Giả lập `429` từ model chính -> hệ thống tự fallback sang model dự phòng và log `is_fallback=true`.
   - Gửi lại câu hỏi tương tự cùng role -> hit Redis Semantic Cache, không gọi OpenRouter.

### Tickets — Phase 2
- **`P2-01` OpenRouter Client + Auto-Fallback + RBAC-aware Semantic Cache** (`llm/openrouter_client.py`).
- **`P2-02` Local CPU STT (`faster-whisper` + `ffmpeg`)** (`speech/stt_service.py`).
- **`P2-03` Free TTS (`edge-tts` + Fallback + `/api/tts/{id}.mp3`)** (`speech/tts_service.py`).
- **`P2-04` Pydantic Schema `AssistantResponse` & End-to-End Voice Test** (`schemas/response.py`).

---

## PHASE 3: Bộ não Điều phối & AI Agents (Layer 4)

### Chi tiết Plan Goal — Phase 3
1. **Mục tiêu cốt lõi & Kết quả đầu ra:**
   - Hoàn thiện bộ não LangGraph nối thông tin đa lượt (multi-turn context trên Redis), điều phối chính xác giữa **truy vấn dữ liệu ERP (Text-to-SQL)**, **hỏi đáp quy trình (RAG)** và **thực thi tác vụ có xác nhận con người (Action + HITL)** mà vẫn tiết kiệm quota OpenRouter `:free`.
2. **Mục tiêu Kiến trúc & Dữ liệu:**
   - **LangGraph State & Redis Memory (`agents/graph.py`, `agents/router.py`):**
     - State: `session_id`, `user_context`, `messages` (lịch sử gần nhất), `last_entities` (ví dụ `sku`, `lot_number`, `warehouse_id` từ lượt trước), `intent` (thống nhất 4 giá trị: `DATA_QUERY`, `SOP_GUIDE`, `ACTION_TOOL`, `GENERAL`), `sql_query`, `tool_payload`.
     - **Tối ưu quota `:free`:** Thiết kế luồng sao cho mỗi lượt thông thường chỉ tốn **1–2 LLM calls** (gộp/tối ưu Router và sinh câu trả lời khi phù hợp), tránh chuỗi 4–5 call dễ dính rate limit.
   - **Text-to-SQL Agent (`agents/sql_agent.py`):**
     - Chỉ đưa vào prompt schema các bảng/cột hợp lệ theo `role` của user.
     - Vòng lặp tự sửa tối đa **2 lần** nếu SQL lỗi cú pháp hoặc bị `guardrails.py` từ chối.
     - Bắt buộc đi qua `guardrails.validate_and_clamp_sql()` -> `erp_replica.py` (RLS) -> `PII Masking` (tối đa 20 dòng) -> Formatter tạo `AssistantResponse`.
     - **Chống Hallucination:** Nếu 0 dòng hoặc lỗi sau 2 lần retry, trả lời trung thực là không tìm thấy dữ liệu / không truy vấn được, tuyệt đối không tự suy diễn số liệu.
   - **RAG Agent (`agents/rag_agent.py`):**
     - Truy vấn Qdrant theo câu hỏi + `department` filter, kiểm tra ngưỡng similarity để tránh bịa quy trình nếu không có tài liệu khớp, trả về `ui_card_type="SOP_GUIDE"` kèm tên SOP và các bước.
   - **Action Agent + HITL (`agents/action_agent.py`, `integrations/`):**
     - Tool `prepare_print_label(sku, lot_number, quantity, printer_id)` **chỉ** kiểm tra tham số và lưu bản nháp vào Redis (`status="PENDING_CONFIRM"`, gắn `owner_user_id`, TTL 10 phút), trả `ui_card_type="HITL_PRINT_CONFIRM"` + `hitl_action_id`.
     - `POST /api/actions/{hitl_action_id}/confirm` (và `/cancel`): xác thực lại JWT, kiểm tra đúng `owner_user_id`, đảm bảo **idempotency** (chống double-click in 2 lần), ghi bảng `print_jobs`, rồi gọi `print_server.py` (hỗ trợ TCP Socket LAN/VPN và chế độ `MOCK` cho dev/VPS).
3. **Mục tiêu Phi chức năng & Rủi ro cần kiểm soát:**
   - Không có bất kỳ đường tắt nào cho phép LLM gọi trực tiếp `print_server.py` hoặc `erp_api.py` (write) bỏ qua HITL.
4. **Điều kiện Chuyển Phase (Exit Gate):**
   - Lượt 1: Hỏi tồn kho theo mã SP -> sinh SQL hợp lệ -> trả `INVENTORY_TABLE` đúng kho được phép.
   - Lượt 2 (nối tiếp): *"In 50 tem cho mã đó"* -> tự lấy đúng `sku` từ `last_entities`, lưu Redis `PENDING_CONFIRM`, trả `HITL_PRINT_CONFIRM` (chưa in).
   - Gọi `POST /api/actions/{id}/confirm` -> ghi `print_jobs` và kích hoạt in 1 lần duy nhất; gọi lại lần 2 bị từ chối vì đã hoàn tất.

### Tickets — Phase 3
- **`P3-01` LangGraph State, Redis Multi-turn Memory & Intent Router** (`agents/graph.py`, `agents/router.py`).
- **`P3-02` Text-to-SQL Agent (2-retry, Guardrails, No-Hallucination)** (`agents/sql_agent.py`).
- **`P3-03` RAG Agent với Trích dẫn SOP** (`agents/rag_agent.py`).
- **`P3-04` Action Agent + HITL Redis Draft + Print Server (`MOCK`/TCP)** (`agents/action_agent.py`, `integrations/print_server.py`, `integrations/erp_api.py`).
- **`P3-05` Chat WebSocket (`/ws/chat`) & REST (`/api/chat`)** (`main.py`).

---

## PHASE 4: Ứng dụng Zalo Mini App & Cảnh báo Realtime (Layer 6 - NO Zalo OA)

### Chi tiết Plan Goal — Phase 4
1. **Mục tiêu cốt lõi & Kết quả đầu ra:**
   - Giao diện **Zalo Mini App** chuẩn trải nghiệm trợ lý giọng nói (Siri-like), chạy mượt trên Simulator và điện thoại thật mà **không phụ thuộc Zalo OA hay ZNS trả phí**, tích hợp quét mã QR/Barcode tại xưởng và nhận cảnh báo tồn kho/sản xuất realtime qua WebSocket.
2. **Mục tiêu Kiến trúc & Giao diện:**
   - **Auth (`pages/auth.tsx`):** Gọi `getUserID()` (`zmp-sdk`) + form mã nhân viên/mật khẩu ERP -> nhận JWT. Tuyệt đối không gọi API xin quyền Zalo OA.
   - **Siri-like Interface (`pages/index.tsx`, `VoiceOrb.tsx`):**
     - Nút Micro trung tâm đáy màn hình (Push-to-Talk / chạm để nói) + hiệu ứng sóng âm khi thu âm & khi phát `voice_summary`.
     - Ô nhập văn bản dự phòng và tự động quản lý vòng đời audio player (ngắt audio cũ khi có câu trả lời mới).
   - **QR/Barcode & Rich Cards (`QrScannerBtn.tsx`, `RichCard.tsx`, `HitlConfirmCard.tsx`):**
     - Nút quét QR/Barcode (`scanQRCode` từ `zmp-sdk`) đính kèm mã quét vào câu hỏi.
     - `RichCard` render chuẩn 5 loại card: `INVENTORY_TABLE`, `PRODUCTION_STATUS`, `SUPPLIER_LIST`, `SOP_GUIDE`, `NONE`.
     - `HitlConfirmCard` hiển thị rõ thông số tem + 2 nút **[Xác nhận In]** / **[Hủy]** có trạng thái loading & kết quả sau khi bấm.
   - **In-App Alert Banner (`integrations/alert_worker.py`, `AlertBanner.tsx`):**
     - Background worker quét định kỳ (mỗi 5 phút) các SP có `quantity < min_stock_level` và lệnh SX quá `due_date`.
     - **Deduplicate trên Redis** (theo `alert_key` + TTL) để tránh bắn lặp cùng một cảnh báo liên tục.
     - Gửi qua WebSocket `/ws/alerts` lọc theo `department` và `allowed_warehouses` của từng user đang online.
3. **Mục tiêu Phi chức năng & Rủi ro cần kiểm soát:**
   - Tương thích định dạng ghi âm của ZMP WebView trên iOS/Android và có hướng dẫn tunnel HTTPS khi preview trên Zalo mobile thật.
4. **Điều kiện Chuyển Phase (Exit Gate):**
   - Kịch bản End-to-End trên Zalo Mini App Simulator chạy thông suốt: Đăng nhập -> Nhận `AlertBanner` đúng kho/phòng ban -> Bấm Mic hỏi tồn kho (hoặc quét QR) -> Nghe `voice_summary` & xem bảng `INVENTORY_TABLE` -> Hỏi in tem nối tiếp -> Bấm `[Xác nhận In]` thành công.

### Tickets — Phase 4
- **`P4-01` Khởi tạo ZMP SDK & Màn hình Auth Zalo ↔ ERP** (`zalo-mini-app/`, `pages/auth.tsx`, `services/api.ts`).
- **`P4-02` Siri-like Voice Orb, Audio Playback & Chat Stream** (`pages/index.tsx`, `components/VoiceOrb.tsx`).
- **`P4-03` QR Scanner, Rich Cards (5 loại) & HITL Confirm Card** (`QrScannerBtn.tsx`, `RichCard.tsx`, `HitlConfirmCard.tsx`).
- **`P4-04` Alert Worker (Redis Dedup) & WebSocket Alert Banner** (`integrations/alert_worker.py`, `AlertBanner.tsx`).
- **`P4-05` End-to-End Simulator Verification** (kiểm thử toàn luồng UI ↔ Backend).

---

## PHASE 5: Giám sát, Đánh giá & LLMOps 0đ (Layer 7)

### Chi tiết Plan Goal — Phase 5
1. **Mục tiêu cốt lõi & Kết quả đầu ra:**
   - Khép kín vòng đời vận hành AI bằng hệ thống observability tự chủ 0đ trong PostgreSQL, vòng phản hồi từ người dùng cuối và bộ kiểm thử tự động chứng minh cả **độ chính xác nghiệp vụ** lẫn **độ an toàn bảo mật**.
2. **Mục tiêu Kiến trúc & Dữ liệu:**
   - **Self-Hosted Trace Logger (`evals/logger.py`):**
     - Mỗi lượt xử lý ghi 1 dòng vào `llm_traces`: `trace_id`, `session_id`, `erp_user_id`, `user_role`, `intent`, `openrouter_model_used`, `is_fallback`, `cache_hit`, `stt_ms`, `llm_ms`, `sql_ms`, `tts_ms` (đo bằng `time.perf_counter()`), `sql_generated`, `error_flag`, `error_detail`, `user_feedback`, `created_at`.
     - Lỗi ghi trace phải được bắt an toàn để không làm hỏng trải nghiệm user.
   - **Feedback Loop (`POST /api/feedback` + UI):**
     - Nút 👍 (`thumbs_up`) / 👎 (`thumbs_down`) dưới mỗi tin nhắn trên Zalo Mini App cập nhật trực tiếp vào `llm_traces` theo `trace_id` (xác thực đúng user sở hữu).
   - **Golden Evaluation Suite (`evals/golden_dataset.json`, `evals/run_eval.py`):**
     - Bộ 20 câu hỏi chuẩn chia đều: tồn kho, sản xuất, nhà cung cấp, quy trình SOP, in tem HITL, và nhóm tấn công bảo mật/vượt quyền (SQL injection, `cost_price` với non-ADMIN, kho ngoài `allowed_warehouses`, PII trong input/output).
     - Xuất báo cáo tổng hợp: Accuracy từng nhóm, Security pass rate, tỷ lệ fallback, latency trung bình.
3. **Mục tiêu Phi chức năng & Rủi ro cần kiểm soát:**
   - Không ghi PII thô vào `llm_traces` nếu vi phạm quy tắc bảo mật nội bộ.
4. **Điều kiện Chuyển Phase (Exit Gate — Nghiệm thu Dự án):**
   - Độ chính xác trên `golden_dataset.json` đạt **$\ge 90\%$**.
   - Các test case bảo mật (**RBAC, RLS, SQL Guardrails, PII Masking, HITL**) đạt **$100\%$ pass**.
   - Feedback 👍/👎 từ Mini App cập nhật chính xác vào PostgreSQL `llm_traces`.

### Tickets — Phase 5
- **`P5-01` Trace Logger PostgreSQL (`llm_traces`)** (`evals/logger.py`).
- **`P5-02` Feedback API (`POST /api/feedback`) & Nút 👍/👎 trên Mini App** (`main.py`, `zalo-mini-app/`).
- **`P5-03` Golden Dataset (20 cases) & Automated Eval Runner** (`evals/golden_dataset.json`, `evals/run_eval.py`).

---

## Checklist Audit Cuối Dự Án (Strict Rules Review)

- [x] **0đ Chi phí & Không Zalo OA:** Không dùng Zalo OA, ZNS hay dịch vụ thu phí; LLM dùng OpenRouter `:free` + Fallback + Semantic Cache; STT/TTS/Embedding chạy open-source CPU.
- [x] **Bảo vệ dữ liệu ra OpenRouter:** Mọi prompt & kết quả SQL/RAG đi qua PII Masking 2 chiều; chỉ gửi schema cần thiết + tối đa 20 dòng tổng hợp.
- [x] **Read-Only ERP DB & RLS:** `sql_agent` chỉ dùng role `erp_readonly` + `sqlglot` AST + PostgreSQL RLS theo `allowed_warehouses`.
- [x] **Bắt buộc HITL:** Mọi lệnh in tem/ghi ERP chỉ tạo bản nháp Redis (`PENDING_CONFIRM`) và chỉ chạy sau khi người dùng bấm xác nhận hợp lệ (idempotent).
- [x] **Voice-First & No Hallucination:** `voice_summary` ngắn gọn không markdown; lỗi hoặc 0 dòng sau retry phải trả lời trung thực không bịa số liệu.
