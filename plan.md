# IMPLEMENTATION PLAN: ZALO MINI APP AI ASSISTANT FOR ERP (7-LAYER ARCHITECTURE - OPENROUTER & 0Đ STACK)

> **Mục tiêu cho AI Coding Agent:** Xây dựng hệ thống trợ lý ảo tương tác giọng nói & văn bản (mô hình Siri) chạy trên **Zalo Mini App** (**KHÔNG dùng Zalo OA**, **KHÔNG dùng ZNS trả phí**), kết nối dữ liệu thời gian thực với hệ thống **ERP** (tồn kho, sản xuất, sản phẩm, nhà cung cấp, in tem).
> **Nguyên tắc chi phí (0đ API/SaaS & Không cần GPU):**
> - **LLM:** Sử dụng **OpenRouter.ai** qua chuẩn OpenAI-compatible API, ưu tiên các model **Free Tier (`:free`)** có hỗ trợ tiếng Việt & Function Calling, tích hợp sẵn danh sách model dự phòng (Fallback Routing) khi chạm rate limit.
> - **Các tầng còn lại:** 100% Open-Source Self-hosted chạy nhẹ trên CPU (VPS hoặc server nội bộ sẵn có của doanh nghiệp).
> **Nguyên tắc triển khai:** Thực hiện tuần tự từng Phase. Bắt buộc vượt qua kiểm tra bảo mật (Layer 5) và Acceptance Criteria của từng Phase trước khi đi tiếp.

---

## 1. Tech Stack 0đ & Mapping 7 Layers

| Layer | Thành phần | Công nghệ (OpenRouter + Open-Source Self-Hosted) |
| :--- | :--- | :--- |
| **Layer 1: Infrastructure** | Compute, Cache, Proxy, Realtime | Docker Compose (CPU-only VPS/On-Premise), Redis (Open-source), Nginx + Let's Encrypt SSL, FastAPI WebSocket |
| **Layer 2: Data & ERP** | Structured DB, Vector DB, Embedding | PostgreSQL (ERP Read-Replica), Qdrant (Self-hosted Docker), `fastembed` (`intfloat/multilingual-e5-small` chạy CPU), ERP REST API & Local Print Server |
| **Layer 3: Models & Speech** | LLM, STT, TTS | **OpenRouter.ai** (Free models `:free` với Fallback), **`faster-whisper`** (`PhoWhisper-small` / `whisper-small` int8 trên CPU), **`edge-tts`** (`vi-VN-HoaiMyNeural`, fallback `Piper TTS`) |
| **Layer 4: Orchestration** | Multi-Agent & Routing | Python (FastAPI) + **LangGraph** + `langchain-openai` (trỏ `base_url` về OpenRouter) |
| **Layer 5: Security & Gov** | Auth, RBAC, Guardrails, HITL | Zalo Mini App `getUserID` + ERP Auth (JWT), Row-Level Security (RLS), `sqlglot` Read-Only AST Validator, **PII Masking trước khi gửi OpenRouter**, Human-in-the-Loop (HITL) |
| **Layer 6: Application** | Frontend & In-App Alerts | **Zalo Mini App ONLY** (React + Vite + TypeScript + ZMP SDK + TailwindCSS). Cảnh báo vận hành qua **WebSocket In-App Alert Banner** (thay thế Zalo OA) |
| **Layer 7: Eval & LLMOps** | Observability & Feedback | PostgreSQL Audit & Metrics Log (hoặc Langfuse Community Self-hosted), Feedback API (`thumbs_up`/`thumbs_down`), Golden Eval Suite |

---

## 2. Cấu trúc Thư mục (Monorepo Structure)

AI Agent khởi tạo cấu trúc thư mục theo đúng sơ đồ sau:

```text
erp-zalo-assistant/
├── docker-compose.yml              # Layer 1: Redis, Qdrant, Postgres (Mock ERP + Audit Log), Backend
├── .env.example                    # Biến môi trường chuẩn (OPENROUTER_API_KEY, models, DB URI...)
├── backend/                        # Python FastAPI (Layers 2, 3, 4, 5, 7)
│   ├── app/
│   │   ├── main.py                 # Entry point, REST & WebSocket endpoints (/ws/chat, /ws/alerts)
│   │   ├── core/
│   │   │   ├── config.py           # Quản lý env vars, danh sách OpenRouter primary & fallback models
│   │   │   ├── security.py         # Layer 5: Zalo Mini App Auth, ERP Identity Mapping, RBAC, JWT
│   │   │   └── guardrails.py       # Layer 5: SQL Read-Only AST parser (sqlglot), PII Masking
│   │   ├── db/
│   │   │   ├── erp_replica.py      # Layer 2: Kết nối Read-Replica DB (chỉ quyền SELECT)
│   │   │   ├── vector_store.py     # Layer 2: Qdrant client & CPU Embedding pipeline (SOP/PDF)
│   │   │   ├── redis_client.py     # Layer 1: Session memory, Semantic Cache & HITL Drafts
│   │   │   └── seed_mock_erp.sql   # Dữ liệu ERP giả lập để test local
│   │   ├── llm/
│   │   │   └── openrouter_client.py # Layer 3: Wrapper ChatOpenAI trỏ OpenRouter + Auto-Fallback
│   │   ├── speech/
│   │   │   ├── stt_service.py      # Layer 3: faster-whisper (int8 CPU) nhận diện tiếng Việt
│   │   │   └── tts_service.py      # Layer 3: edge-tts (vi-VN) streaming audio
│   │   ├── agents/                 # Layer 4: LangGraph Orchestration
│   │   │   ├── graph.py            # StateGraph định tuyến chính
│   │   │   ├── router.py           # Phân loại ý định (DATA_QUERY / SOP_GUIDE / ACTION / GENERAL)
│   │   │   ├── sql_agent.py        # Text-to-SQL + tự động chèn RBAC filter
│   │   │   ├── rag_agent.py        # Truy xuất quy trình SOP từ Qdrant
│   │   │   └── action_agent.py     # Tool calling (In tem, tạo phiếu) kèm HITL
│   │   ├── integrations/
│   │   │   ├── erp_api.py          # Layer 2: Gọi API ghi/thực thi ERP (chỉ sau khi xác nhận HITL)
│   │   │   ├── print_server.py     # Layer 2: Gửi lệnh ZPL/ESC-POS tới máy in tem nội bộ
│   │   │   └── alert_worker.py     # Layer 6: Background worker quét tồn kho/tiến độ đẩy qua WebSocket
│   │   └── evals/                  # Layer 7: Self-hosted Logging & Automated test cases
│   │       ├── logger.py           # Ghi nhận latency, model đã dùng, SQL, lỗi vào bảng llm_traces
│   │       └── golden_dataset.json # Bộ 20 câu hỏi kiểm thử chuẩn
│   ├── requirements.txt
│   └── Dockerfile
└── zalo-mini-app/                  # Layer 6: Frontend Zalo Mini App (React + ZMP SDK - NO Zalo OA)
    ├── app-config.json
    ├── package.json
    └── src/
        ├── pages/
        │   ├── index.tsx           # Màn hình chính (Siri-like Voice Orb + Chat stream + AlertBanner)
        │   └── auth.tsx            # Màn hình liên kết tài khoản Zalo <-> ERP
        ├── components/
        │   ├── VoiceOrb.tsx        # Nút micro Push-to-Talk & hiệu ứng sóng âm
        │   ├── AlertBanner.tsx     # Thanh cảnh báo vận hành realtime (thay thế Zalo OA)
        │   ├── RichCard.tsx        # Thẻ hiển thị tồn kho, tiến độ SX, nhà cung cấp
        │   ├── HitlConfirmCard.tsx # Thẻ xác nhận hành động (VD: Xác nhận in 200 tem)
        │   └── QrScannerBtn.tsx    # Nút quét mã vạch/QR qua ZMP Camera API
        └── services/
            └── api.ts              # Giao tiếp REST & WebSocket với Backend
```

---

## 3. Luồng xử lý cốt lõi (Core Data Flow)

```text
[Zalo Mini App (Mic / Text / QR)]
       │ (WebSocket Audio / REST + JWT)
       ▼
[Layer 5: Auth & RBAC Middleware] ──> Map Zalo_User_ID -> ERP_User_ID + Role + Allowed_Warehouses
       │
       ▼
[Layer 3: Local STT (faster-whisper CPU)] ──> Chuyển giọng nói tiếng Việt thành Text
       │
       ▼
[Layer 5: PII Masking] ──> Ẩn SĐT, email, giá vốn nhạy cảm trước khi gọi ra OpenRouter
       │
       ▼
[Layer 4: LangGraph Router (via OpenRouter.ai Free LLM + Fallback)]
       ├── Intent: "DATA_QUERY" ──> [Text-to-SQL Agent] ──> [Layer 5: sqlglot AST + RBAC Inject] ──> [Layer 2: ERP Read-Replica]
       ├── Intent: "SOP_GUIDE"  ──> [RAG Agent] ──> [Layer 2: Qdrant Vector DB + CPU Embedding]
       └── Intent: "ACTION"     ──> [Action Agent] ──> Lưu bản nháp Redis (HITL Payload) ──> Chờ user bấm "Xác nhận" trên Zalo
       │
       ▼
[Layer 3: LLM Response Formatter (OpenRouter.ai)] ──> Sinh 2 đầu ra song song:
       1. `voice_summary` (Ngắn gọn 1-2 câu) ──> [edge-tts] ──> Phát loa trên Zalo Mini App
       2. `ui_card` (JSON bảng biểu/thẻ) ──> Hiển thị trực quan trên màn hình
       │
       ▼
[Layer 7: PostgreSQL Trace Logger] ──> Lưu Latency, OpenRouter Model, SQL, Token & User Feedback
```

---

## 4. Kế hoạch Triển khai Chi tiết (Step-by-Step Phases)

### Phase 0: Khởi tạo Hạ tầng CPU-Only & Môi trường (Layer 1)
- [ ] Tạo `docker-compose.yml` chạy hoàn toàn trên CPU (không yêu cầu GPU), gồm:
  - `postgres_erp`: Database mô phỏng ERP Read-Replica (`products`, `inventory`, `production_orders`, `suppliers`, `print_jobs`, `users_mapping`) và bảng `llm_traces` cho Layer 7.
  - `qdrant`: Vector DB lưu tài liệu quy trình sản xuất (SOP).
  - `redis`: Lưu lịch sử hội thoại (Short-term memory), Semantic Cache và trạng thái HITL.
- [ ] Tạo file `backend/app/db/seed_mock_erp.sql` chứa dữ liệu mẫu (20 sản phẩm, 5 nhà cung cấp, 10 lệnh sản xuất, 3 kho hàng, 3 tài khoản mẫu với các role: `ADMIN`, `WAREHOUSE`, `OPERATOR`).
- [ ] Thiết lập `.env.example` với cấu hình OpenRouter:
  ```env
  OPENROUTER_API_KEY=sk-or-v1-...
  OPENROUTER_BASE_URL=https://openrouter.ai/api/v1
  OPENROUTER_PRIMARY_MODEL=meta-llama/llama-3.3-70b-instruct:free
  OPENROUTER_FALLBACK_MODELS=qwen/qwen-2.5-72b-instruct:free,google/gemini-2.0-flash-exp:free
  OPENROUTER_SITE_URL=https://erp-assistant.local
  OPENROUTER_APP_NAME=ERP-Zalo-Assistant
  ```
- **Acceptance Criteria:** Chạy `docker-compose up -d` thành công trên máy không có GPU, các container ở trạng thái `healthy` và dữ liệu mẫu đã được nạp đầy đủ.

### Phase 1: Bảo mật, Định danh & Dữ liệu (Layer 2 & Layer 5)
- [ ] **Identity Mapping (`core/security.py`):** Xây dựng API `POST /api/auth/link-erp` nhận `zalo_user_id` (từ `zmp-sdk` `getUserID()`) và `erp_employee_code` + mật khẩu ERP nội bộ. Xác thực thành công thì lưu ánh xạ vào `users_mapping` và cấp JWT chứa `{erp_user_id, role, department, allowed_warehouses}`.
- [ ] **SQL Guardrails (`core/guardrails.py`):**
  - Sử dụng `sqlglot` phân tích cú pháp AST mọi câu SQL do LLM sinh ra.
  - Chặn tuyệt đối lệnh không phải `SELECT` (`INSERT`, `UPDATE`, `DELETE`, `DROP`, `ALTER`, `TRUNCATE`).
  - Tự động kiểm tra quyền truy cập cột/bảng: chặn truy vấn `cost_price`, `unit_cost`, `payroll` nếu `role != "ADMIN"`.
- [ ] **PII Masking (`core/guardrails.py`):** Viết bộ lọc regex che giấu SĐT, CMND/CCCD, địa chỉ cá nhân thành placeholder (`[PHONE_1]`, `[ID_1]`) trước khi gửi context lên OpenRouter, sau đó khôi phục lại ở tầng response nếu cần.
- [ ] **SOP Ingestion Pipeline (`db/vector_store.py`):** Dùng `fastembed` (`intfloat/multilingual-e5-small`, chạy nhanh trên CPU, không tốn phí API) để nhúng tài liệu `.pdf`/`.md` quy trình sản xuất vào Qdrant kèm metadata `department`.
- **Acceptance Criteria:** Unit test chứng minh câu lệnh `DROP TABLE`, truy vấn vượt quyền `cost_price` đều bị chặn; SĐT bị mask trước khi đi qua client OpenRouter.

### Phase 2: Tầng OpenRouter LLM & Giọng nói 0đ (Layer 3)
- [ ] **OpenRouter Client (`llm/openrouter_client.py`):**
  - Khởi tạo `ChatOpenAI` (từ `langchain-openai`) trỏ `base_url=https://openrouter.ai/api/v1` kèm header `HTTP-Referer` và `X-Title`.
  - Cài đặt cơ chế **Auto-Fallback**: nếu `OPENROUTER_PRIMARY_MODEL` trả về lỗi `429 Rate Limit` hoặc `503`, tự động chuyển sang lần lượt các model trong `OPENROUTER_FALLBACK_MODELS` (hoặc dùng tính năng `models` routing của OpenRouter).
  - Tích hợp **Semantic Cache (Redis)** cho các câu hỏi phổ biến để tiết kiệm request limit của gói Free trên OpenRouter.
- [ ] **Local STT Service (`speech/stt_service.py`):** Tích hợp `faster-whisper` chạy `compute_type="int8"` trên CPU. Nhận file audio `.webm`/`.wav` từ Zalo Mini App và truyền `initial_prompt` chứa từ điển mã SKU, tên kho để tăng độ chính xác tiếng Việt.
- [ ] **Free TTS Service (`speech/tts_service.py`):** Dùng thư viện `edge-tts` (giọng `vi-VN-HoaiMyNeural` hoặc `vi-VN-NamMinhNeural`) chuyển `voice_summary` thành audio MP3 stream siêu tốc; kèm fallback sang `Piper TTS` nếu mất kết nối mạng ngoài.
- [ ] **Structured Output Schema:** Định nghĩa Pydantic model chuẩn:
  ```python
  class AssistantResponse(BaseModel):
      voice_summary: str          # Tối đa 2 câu ngắn gọn để đọc thành tiếng
      text_detail: str            # Chi tiết dạng Markdown
      ui_card_type: Literal["NONE", "INVENTORY_TABLE", "PRODUCTION_STATUS", "SUPPLIER_LIST", "HITL_PRINT_CONFIRM"]
      ui_card_data: dict | None   # Dữ liệu JSON render Card trên Zalo Mini App
      hitl_action_id: str | None  # ID hành động chờ xác nhận (nếu có)
  ```
- **Acceptance Criteria:** Test gửi 1 file audio tiếng Việt -> STT ra text chuẩn -> OpenRouter trả về JSON đúng schema `AssistantResponse` (kể cả khi giả lập lỗi 429 ở model chính để kích hoạt fallback) -> `edge-tts` xuất audio phản hồi mượt mà.

### Phase 3: Bộ não Điều phối & AI Agents (Layer 4)
- [ ] **LangGraph State (`agents/graph.py`):** Định nghĩa trạng thái hội thoại lưu trong Redis (`session_id`, `user_context`, `messages`, `intent`, `sql_query`, `tool_payload`).
- [ ] **Intent Router (`agents/router.py`):** Phân loại yêu cầu vào 4 nhánh: `DATA_QUERY`, `SOP_GUIDE`, `ACTION_TOOL`, `GENERAL`.
- [ ] **Text-to-SQL Agent (`agents/sql_agent.py`):**
  - Chỉ cung cấp schema các bảng user được phép đọc.
  - Tự động retry tối đa 2 lần nếu SQL lỗi cú pháp.
  - Bắt buộc đi qua `core/guardrails.py` trước khi thực thi trên `erp_replica.py`.
- [ ] **RAG Agent (`agents/rag_agent.py`):** Truy vấn Qdrant bằng `fastembed`, tổng hợp câu trả lời trích dẫn đúng tên SOP và các bước thực hiện.
- [ ] **Action Agent + Human-in-the-Loop (`agents/action_agent.py`):**
  - Xây dựng tool `prepare_print_label(sku, lot_number, quantity, printer_id)`.
  - Tool **KHÔNG** in ngay mà lưu bản nháp vào Redis (`status="PENDING_CONFIRM"`) và trả về `ui_card_type="HITL_PRINT_CONFIRM"`.
  - Tạo endpoint `POST /api/actions/{hitl_action_id}/confirm` xác thực lại JWT và gọi `integrations/print_server.py` (gửi lệnh ZPL/ESC-POS qua TCP Socket tới máy in tem nội bộ).
- **Acceptance Criteria:**
  1. Hỏi tồn kho theo mã SP -> Sinh SQL hợp lệ, trả về `INVENTORY_TABLE`.
  2. Hỏi nối tiếp *"In 50 tem cho mã đó"* -> Nhớ mã SKU từ hội thoại trước, trả về `HITL_PRINT_CONFIRM`, chỉ kích hoạt in khi nhận API confirm.

### Phase 4: Ứng dụng Zalo Mini App (Layer 6 - Không dùng Zalo OA)
- [ ] Khởi tạo dự án trong `zalo-mini-app/` bằng `zmp-cli` (React + TypeScript + TailwindCSS).
- [ ] **Màn hình xác thực (`pages/auth.tsx`):** Gọi `getUserID` từ `zmp-sdk` (không cần xin quyền Zalo OA) kết hợp form nhập mã nhân viên + mật khẩu ERP để lấy JWT.
- [ ] **Giao diện Siri-like (`pages/index.tsx` & `VoiceOrb.tsx`):**
  - Nút Micro lớn ở trung tâm đáy màn hình (Push-to-Talk / chạm để nói).
  - Hiệu ứng sóng âm khi thu âm và khi phát audio `voice_summary`.
  - Tích hợp nút **Quét mã QR/Barcode (`QrScannerBtn.tsx`)** bằng `scanQRCode` của ZMP SDK để đính kèm mã lô hàng vào câu hỏi.
- [ ] **In-App Alert Banner (`AlertBanner.tsx` + `integrations/alert_worker.py`):**
  - Thay thế hoàn toàn Zalo OA/ZNS trả phí bằng kết nối WebSocket `/ws/alerts`.
  - Worker định kỳ 5 phút quét database phát hiện tồn kho dưới định mức hoặc lệnh sản xuất trễ tiến độ -> Đẩy thông báo trực tiếp lên thanh banner đỏ/vàng trong Zalo Mini App theo đúng phòng ban của user.
- [ ] **Rich UI Cards (`RichCard.tsx` & `HitlConfirmCard.tsx`):** Hiển thị bảng tồn kho, tiến độ sản xuất, thông tin nhà cung cấp và thẻ xác nhận in tem có nút **[Xác nhận In]** / **[Hủy]**.
- **Acceptance Criteria:** Chạy mượt trên Zalo Mini App Simulator, thực hiện trọn vẹn: Đăng nhập -> Nhận AlertBanner -> Bấm Mic hỏi -> Nghe trả lời & xem bảng -> Bấm xác nhận in tem.

### Phase 5: Giám sát, Đánh giá & LLMOps 0đ (Layer 7)
- [ ] **Self-Hosted Observability (`evals/logger.py`):** Ghi toàn bộ trace vào bảng `llm_traces` trong PostgreSQL (gồm `session_id`, `user_role`, `openrouter_model_used`, `is_fallback`, `stt_ms`, `llm_ms`, `sql_ms`, `tts_ms`, `sql_generated`, `error_flag`, `user_feedback`).
- [ ] **Feedback Loop:** Gắn nút 👍 / 👎 dưới mỗi câu trả lời trên Zalo Mini App gọi `POST /api/feedback` cập nhật trực tiếp vào `llm_traces`.
- [ ] **Golden Evaluation Suite (`evals/golden_dataset.json`):** Tạo bộ 20 câu hỏi chuẩn (tồn kho, sản xuất, nhà cung cấp, quy trình SOP, lệnh in tem, câu hỏi vi phạm phân quyền) và script Python chạy kiểm thử tự động.
- **Acceptance Criteria:** Đạt độ chính xác $\ge 90\%$ trên Golden Dataset và $100\%$ vượt qua các test case bảo mật RBAC & SQL Guardrails.

---

## 5. Quy tắc Bắt buộc cho AI Coding Agent (Strict Rules)

1. **Không bao giờ dùng Zalo OA / ZNS / Dịch vụ thu phí:** Mọi thông báo đẩy phải đi qua WebSocket nội bộ trên Zalo Mini App; mọi model STT/TTS/Embedding phải dùng thư viện open-source miễn phí; LLM gọi qua OpenRouter cấu hình model `:free` kèm fallback.
2. **Bảo vệ dữ liệu khi gọi OpenRouter:** Bắt buộc chạy qua `PII Masking` trước khi gửi prompt ra API ngoài và tuyệt đối không gửi toàn bộ bảng dữ liệu thô lên LLM (chỉ gửi schema + tối đa 20 dòng kết quả tổng hợp).
3. **Không bao giờ ghi trực tiếp vào ERP Database qua LLM:** Kết nối DB của `sql_agent.py` chỉ được cấp quyền `READ-ONLY` và bắt buộc qua bộ lọc `sqlglot`.
4. **Bắt buộc Human-in-the-Loop (HITL):** Mọi tác vụ in tem, tạo phiếu, cập nhật ERP chỉ được tạo bản nháp và yêu cầu người dùng bấm nút xác nhận trên Zalo Mini App.
5. **Tối ưu cho giọng nói & Chống Hallucination:** Luôn tách `voice_summary` (tự nhiên, ngắn gọn, không chứa ký tự markdown) khỏi `ui_card_data`. Nếu SQL không có kết quả hoặc lỗi sau 2 lần retry, trả lời trung thực là không tìm thấy dữ liệu, tuyệt đối không bịa số liệu.