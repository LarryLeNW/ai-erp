# Kế hoạch Deploy VPS Production — ERP 3D Voice Assistant

> **Phạm vi cấu hình đã chốt:**
> - **Hạ tầng:** VPS Ubuntu (Docker + Docker Compose + Nginx Reverse Proxy HTTPS/WSS)
> - **Frontend kép (Web độc lập + Zalo Mini App):** Docker service `web` (`127.0.0.1:3000`) chạy bản Web tại `/` không phụ thuộc Zalo (`POST /api/auth/login`); đồng thời giữ nguyên luồng Zalo Mini App (`POST /api/auth/link-erp`, `AUTH_VERIFY_ZALO_TOKEN=true`) nếu deploy lên Zalo Studio.
> - **Dữ liệu & Máy in:** Tiếp tục dùng dữ liệu mock ([seed_mock_erp.sql](file:///C:/dev/ai-chat/backend/app/db/seed_mock_erp.sql)) & `PRINT_SERVER_MODE=MOCK`

---

## 1. Các việc cần chỉnh trong Source trước khi Deploy (Pre-Deploy Code Checklist)

1. **Bổ sung `getAccessToken()` ở Frontend ([auth.tsx](file:///C:/dev/ai-chat/zalo-mini-app/src/pages/auth.tsx)):**
   - Hiện tại `auth.tsx` mới gọi `getUserID({})` và chỉ gửi `zalo_user_id`. Khi bật `AUTH_VERIFY_ZALO_TOKEN=true`, backend ([security.py](file:///C:/dev/ai-chat/backend/app/core/security.py#L44-L68)) yêu cầu bắt buộc phải có `zalo_access_token` (nếu thiếu sẽ trả `HTTP 400`).
   - Cần gọi thêm `getAccessToken({})` từ `zmp-sdk/apis` trong `auth.tsx` và gửi `zalo_access_token` lên `POST /api/auth/link-erp`.
2. **Siết `CORS` trên Backend ([main.py](file:///C:/dev/ai-chat/backend/app/main.py#L55-L61)):**
   - Thay `allow_origins=["*"]` bằng danh sách domain hợp lệ: domain Zalo Mini App (`https://h5.zdn.vn`) và domain API/preview của bạn (nên cấu hình qua biến môi trường `CORS_ORIGINS`).
3. **Không expose port DB/Redis/Qdrant ra ngoài Internet ([docker-compose.yml](file:///C:/dev/ai-chat/docker-compose.yml)):**
   - Đóng hoặc bind `127.0.0.1:` cho các port `5432`, `6379`, `6333`, `8000` (chỉ cho phép Nginx trên chính VPS gọi vào `127.0.0.1:8000`).
   - Trên VPS **không** copy/chạy [docker-compose.override.yml](file:///C:/dev/ai-chat/docker-compose.override.yml) (chỉ dùng cho dev `--reload`).
4. **Kiểm tra `appsecret_proof` trên Zalo Developer Console:**
   - [security.py](file:///C:/dev/ai-chat/backend/app/core/security.py#L51-L55) đang gọi `GET https://graph.zalo.me/v2.0/me` với header `access_token`. Nếu ứng dụng Zalo bật yêu cầu `appsecret_proof`, cần bổ sung `hmac_sha256(zalo_access_token, ZALO_APP_SECRET)` vào `params` trước khi build.

---

## 2. Chuẩn bị VPS & Tên miền

### 2.1. Thông số VPS đề xuất (CPU-only)
- **OS:** Ubuntu 22.04 LTS hoặc 24.04 LTS
- **Tài nguyên:** 4 vCPU, 8 GB RAM, 30 GB SSD *(chứa `faster-whisper-base`, `piper-tts`, `fastembed`, Postgres, Redis, Qdrant)*
- **Phần mềm cài sẵn trên VPS:**
  ```bash
  sudo apt update && sudo apt install -y docker.io docker-compose-v2 nginx certbot python3-certbot-nginx ufw curl git
  ```
- **Firewall (UFW):**
  ```bash
  sudo ufw allow OpenSSH
  sudo ufw allow 'Nginx Full'   # mở 80 & 443
  sudo ufw enable
  ```
- **DNS:** Trỏ bản ghi `A` của subdomain (ví dụ `erp-api.yourdomain.com`) về IP public của VPS.

---

## 3. Triển khai Backend trên VPS

### 3.1. Clone source & tạo `.env` Production
```bash
git clone <repo-url> /opt/ai-chat
cd /opt/ai-chat
cp .env.example .env
```

Cập nhật các giá trị quan trọng trong `/opt/ai-chat/.env`:
```env
# === OpenRouter LLM ===
OPENROUTER_API_KEY=<key-openrouter-co-credit>
OPENROUTER_PRIMARY_MODEL=openai/gpt-4o-mini
OPENROUTER_FALLBACK_MODELS=deepseek/deepseek-chat,meta-llama/llama-3.3-70b-instruct,google/gemini-2.5-flash-lite

# === PostgreSQL (Dữ liệu mock trong seed_mock_erp.sql) ===
POSTGRES_DB=erp_assistant
POSTGRES_USER=erp_admin
POSTGRES_PASSWORD=<mat-khau-manh>
DATABASE_READONLY_URL=postgresql://erp_readonly:<mat-khau-ro>@postgres_erp:5432/erp_assistant
DATABASE_RW_URL=postgresql://app_rw:<mat-khau-rw>@postgres_erp:5432/erp_assistant

# === Security & Auth Zalo Thật ===
JWT_SECRET=<chuoi-ngau-nhien-it-nhat-48-ky-tu>
JWT_ALGORITHM=HS256
JWT_EXPIRE_MINUTES=720
AUTH_VERIFY_ZALO_TOKEN=true
ZALO_APP_SECRET=<zalo-app-secret-tu-zalo-mini-app-console>
CORS_ORIGINS=https://h5.zdn.vn,https://erp-api.yourdomain.com

# === Speech & Mock Print Server ===
WHISPER_MODEL_SIZE=Systran/faster-whisper-base
WHISPER_COMPUTE_TYPE=int8
TTS_ENGINE=piper
TTS_VOICE=vi-VN-HoaiMyNeural
PIPER_MODEL_PATH=/root/.cache/piper/vi_VN-vais1000-medium.onnx
PRINT_SERVER_MODE=MOCK
```

> [!NOTE]
> Vì giữ nguyên [seed_mock_erp.sql](file:///C:/dev/ai-chat/backend/app/db/seed_mock_erp.sql), nếu đổi mật khẩu `erp_readonly` và `app_rw` trong `.env` thì sau khi container Postgres khởi tạo xong, cần `ALTER ROLE erp_readonly WITH PASSWORD '...'; ALTER ROLE app_rw WITH PASSWORD '...';` khớp với `.env`.

### 3.2. Khởi chạy Docker Production (bỏ qua file dev override)
```bash
cd /opt/ai-chat
docker compose -f docker-compose.yml up -d --build
docker compose -f docker-compose.yml ps
```

### 3.3. Tải model Piper TTS tiếng Việt & Warm-up AI models
```bash
# 1. Tải giọng tiếng Việt Piper (~61 MB) vào volume model_cache
docker exec erp_backend sh -c "mkdir -p /root/.cache/piper && \
  curl -fsSL -o /root/.cache/piper/vi_VN-vais1000-medium.onnx https://huggingface.co/rhasspy/piper-voices/resolve/main/vi/vi_VN/vais1000/medium/vi_VN-vais1000-medium.onnx && \
  curl -fsSL -o /root/.cache/piper/vi_VN-vais1000-medium.onnx.json https://huggingface.co/rhasspy/piper-voices/resolve/main/vi/vi_VN/vais1000/medium/vi_VN-vais1000-medium.onnx.json"

# 2. Nạp SOP vào Qdrant & warm-up faster-whisper-base
docker exec erp_backend python -c "from app.db.vector_store import ingest_sop_directory; from app.speech.stt_service import get_whisper_model; print('SOP chunks:', ingest_sop_directory()); get_whisper_model(); print('Ready!')"

# 3. Kiểm tra health & test suite
curl -fsS http://127.0.0.1:8000/health
docker exec erp_backend pytest -v
```

---

## 4. Cấu hình Nginx HTTPS & WebSocket (`/etc/nginx/sites-available/erp-ai`)

```nginx
server {
    listen 80;
    server_name erp-api.yourdomain.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name erp-api.yourdomain.com;

    client_max_body_size 25M;

    location /ws/ {
        proxy_pass http://127.0.0.1:8000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_read_timeout 3600s;
    }

    location /api/ {
        proxy_pass http://127.0.0.1:8000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 120s;
    }

    location /health {
        proxy_pass http://127.0.0.1:8000/health;
    }

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Kích hoạt Nginx & cấp chứng chỉ SSL Let's Encrypt:
```bash
sudo ln -s /etc/nginx/sites-available/erp-ai /etc/nginx/sites-enabled/
sudo nginx -t
sudo certbot --nginx -d erp-api.yourdomain.com
sudo systemctl reload nginx
```

Kiểm tra từ ngoài Internet: `https://erp-api.yourdomain.com/health` phải trả `200 OK`.

---

## 5. Build & Deploy Zalo Mini App (Xác thực Zalo thật)

1. **Cấu hình Zalo Mini App Console:**
   - Lấy **App ID** và **App Secret** (`ZALO_APP_SECRET`).
   - Thêm domain `erp-api.yourdomain.com` vào danh sách **Tên miền hợp lệ (Request Domain / WebSocket Domain)** trong trang quản trị Zalo Mini App.
2. **Tạo `zalo-mini-app/.env.production`:**
   ```env
   VITE_API_BASE_URL=https://erp-api.yourdomain.com
   ```
   *(Frontend sẽ tự gọi REST qua `https://erp-api.yourdomain.com/api/...` và WebSocket qua `wss://erp-api.yourdomain.com/ws/...`.)*
3. **Build & Deploy bằng Zalo Mini App Studio / `zmp-cli`:**
   ```bash
   cd zalo-mini-app
   npm ci
   npm run build
   # Sau đó deploy thư mục zalo-mini-app lên Zalo Mini App Studio (Testing -> Publish)
   ```
4. **Kiểm tra trên điện thoại Zalo thật (bản Testing QR):**
   - Mở Mini App trong app Zalo trên điện thoại -> màn hình Auth tự lấy `zalo_user_id` + `zalo_access_token` thật và xác thực với tài khoản mock (`EMP001 / Admin@123`, `EMP002 / Warehouse@123`, `EMP003 / Operator@123`).
   - Kiểm tra micro, Robot 3D nói tiếng Việt (Piper TTS), hiển thị bảng tồn kho bên phải, chỉ tay thuyết trình, và nút Like/Dislike.
   - Đạt yêu cầu -> bấm **Gửi duyệt / Publish** trên Zalo Mini App Studio.

---

## 6. Vận hành & Sao lưu trên VPS

- **Backup PostgreSQL mock & trace hàng ngày (Cron):**
  ```bash
  0 2 * * * docker exec erp_postgres pg_dump -U erp_admin erp_assistant | gzip > /opt/backups/erp_$(date +\%F).sql.gz
  ```
- **Giám sát chi phí OpenRouter & lỗi:**
  - Kiểm tra bảng `llm_traces` (`error_flag`, `user_feedback`, `llm_ms`, `tts_ms`).
  - Theo dõi số dư OpenRouter tại `https://openrouter.ai/api/v1/credits`.
- **Cập nhật phiên bản mới không mất dữ liệu:**
  ```bash
  cd /opt/ai-chat
  git pull
  docker compose -f docker-compose.yml up -d --build backend
  ```
  *(Dữ liệu Postgres, Qdrant, Redis và model Piper/Whisper nằm trong Docker volumes nên được giữ nguyên.)*
