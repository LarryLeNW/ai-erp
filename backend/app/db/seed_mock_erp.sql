-- ============================================================================
-- MOCK ERP SCHEMA, SEED DATA, LEAST-PRIVILEGE ROLES & ROW-LEVEL SECURITY (RLS)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Create least-privilege application roles
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_readonly') THEN
        CREATE ROLE erp_readonly LOGIN PASSWORD 'erp_readonly_pass' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_rw') THEN
        CREATE ROLE app_rw LOGIN PASSWORD 'app_rw_pass' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
    END IF;
END $$;

-- 2. ERP Core Tables
CREATE TABLE IF NOT EXISTS warehouses (
    id SERIAL PRIMARY KEY,
    code VARCHAR(32) UNIQUE NOT NULL,
    name VARCHAR(128) NOT NULL,
    location VARCHAR(255) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS products (
    id SERIAL PRIMARY KEY,
    sku VARCHAR(64) UNIQUE NOT NULL,
    name VARCHAR(200) NOT NULL,
    category VARCHAR(64) NOT NULL,
    unit VARCHAR(32) NOT NULL,
    cost_price NUMERIC(14, 2) NOT NULL,
    selling_price NUMERIC(14, 2) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS inventory (
    id SERIAL PRIMARY KEY,
    product_id INT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    warehouse_id INT NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
    lot_number VARCHAR(64) NOT NULL,
    quantity INT NOT NULL CHECK (quantity >= 0),
    min_stock_level INT NOT NULL DEFAULT 50,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (product_id, warehouse_id, lot_number)
);

CREATE TABLE IF NOT EXISTS suppliers (
    id SERIAL PRIMARY KEY,
    code VARCHAR(32) UNIQUE NOT NULL,
    name VARCHAR(200) NOT NULL,
    contact_name VARCHAR(128) NOT NULL,
    phone VARCHAR(32) NOT NULL,
    email VARCHAR(128) NOT NULL,
    address VARCHAR(255) NOT NULL,
    rating NUMERIC(3, 2) NOT NULL DEFAULT 4.5,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS production_orders (
    id SERIAL PRIMARY KEY,
    order_code VARCHAR(64) UNIQUE NOT NULL,
    product_id INT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    warehouse_id INT NOT NULL REFERENCES warehouses(id) ON DELETE CASCADE,
    department VARCHAR(64) NOT NULL,
    planned_qty INT NOT NULL CHECK (planned_qty > 0),
    completed_qty INT NOT NULL DEFAULT 0 CHECK (completed_qty >= 0),
    status VARCHAR(32) NOT NULL CHECK (status IN ('PLANNED', 'IN_PROGRESS', 'DELAYED', 'COMPLETED')),
    due_date DATE NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Auth, HITL & Observability Tables (Layer 5 & Layer 7)
CREATE TABLE IF NOT EXISTS erp_employees (
    id SERIAL PRIMARY KEY,
    employee_code VARCHAR(32) UNIQUE NOT NULL,
    full_name VARCHAR(128) NOT NULL,
    password_hash TEXT NOT NULL,
    role VARCHAR(32) NOT NULL CHECK (role IN ('ADMIN', 'WAREHOUSE', 'OPERATOR')),
    department VARCHAR(64) NOT NULL,
    allowed_warehouses TEXT[] NOT NULL DEFAULT '{}',
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS users_mapping (
    id SERIAL PRIMARY KEY,
    zalo_user_id VARCHAR(128) UNIQUE NOT NULL,
    erp_user_id INT NOT NULL REFERENCES erp_employees(id) ON DELETE CASCADE,
    linked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_login_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS print_jobs (
    id SERIAL PRIMARY KEY,
    hitl_action_id VARCHAR(64) UNIQUE NOT NULL,
    sku VARCHAR(64) NOT NULL,
    lot_number VARCHAR(64) NOT NULL,
    quantity INT NOT NULL CHECK (quantity > 0),
    printer_id VARCHAR(64) NOT NULL,
    requested_by INT NOT NULL REFERENCES erp_employees(id),
    status VARCHAR(32) NOT NULL CHECK (status IN ('PENDING_CONFIRM', 'CONFIRMED', 'PRINTED', 'CANCELLED', 'FAILED')),
    zpl_payload TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    confirmed_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS llm_traces (
    id VARCHAR(64) PRIMARY KEY,
    session_id VARCHAR(128) NOT NULL,
    erp_user_id INT REFERENCES erp_employees(id),
    user_role VARCHAR(32),
    intent VARCHAR(32),
    openrouter_model_used VARCHAR(128),
    is_fallback BOOLEAN NOT NULL DEFAULT FALSE,
    cache_hit BOOLEAN NOT NULL DEFAULT FALSE,
    stt_ms INT DEFAULT 0,
    llm_ms INT DEFAULT 0,
    sql_ms INT DEFAULT 0,
    tts_ms INT DEFAULT 0,
    sql_generated TEXT,
    error_flag BOOLEAN NOT NULL DEFAULT FALSE,
    error_detail TEXT,
    user_feedback VARCHAR(16) CHECK (user_feedback IN ('thumbs_up', 'thumbs_down')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Seed Data: 3 Warehouses
INSERT INTO warehouses (code, name, location) VALUES
    ('WH-HCM', 'Kho Trung Tâm TP.HCM', 'KCN Tân Bình, TP.HCM'),
    ('WH-BD', 'Kho Nhà Máy Bình Dương', 'KCN VSIP I, Bình Dương'),
    ('WH-DN', 'Kho Thành Phẩm Đồng Nai', 'KCN Amata, Đồng Nai')
ON CONFLICT (code) DO NOTHING;

-- 5. Seed Data: 20 Products
INSERT INTO products (sku, name, category, unit, cost_price, selling_price) VALUES
    ('SKU-001', 'Hộp Carton 5 Lớp 40x30x25', 'Bao bì', 'Cái', 12500, 18000),
    ('SKU-002', 'Băng Keo Trong 48mm x 100y', 'Vật tư đóng gói', 'Cuộn', 8200, 12500),
    ('SKU-003', 'Màng Co PE Quấn Pallet 50cm', 'Vật tư đóng gói', 'Cuộn', 95000, 135000),
    ('SKU-004', 'Tem Nhiệt Mã Vạch 50x30mm', 'Tem nhãn', 'Cuộn', 42000, 65000),
    ('SKU-005', 'Nhựa Hạt PP Nguyên Sinh T3034', 'Nguyên liệu', 'Kg', 28500, 36000),
    ('SKU-006', 'Nhựa Hạt HDPE Thổi Chai', 'Nguyên liệu', 'Kg', 31000, 39500),
    ('SKU-007', 'Nắp Chai Nhựa Phi 28mm Trắng', 'Bán thành phẩm', 'Cái', 320, 550),
    ('SKU-008', 'Thân Chai PET 500ml Trong', 'Thành phẩm', 'Cái', 1450, 2200),
    ('SKU-009', 'Thân Chai PET 1000ml Vuông', 'Thành phẩm', 'Cái', 2100, 3200),
    ('SKU-010', 'Can Nhựa HDPE 5 Lít Trắng Sữa', 'Thành phẩm', 'Cái', 11800, 17500),
    ('SKU-011', 'Phụ Gia Chống UV Masterbatch', 'Phụ gia', 'Kg', 115000, 148000),
    ('SKU-012', 'Hạt Màu Xanh Dương MB-BL02', 'Phụ gia', 'Kg', 89000, 118000),
    ('SKU-013', 'Túi Zip Bạc 15x22cm', 'Bao bì', 'Cái', 650, 1100),
    ('SKU-014', 'Pallet Nhựa 1200x1000x150mm', 'Thiết bị kho', 'Cái', 420000, 580000),
    ('SKU-015', 'Mực In Ribbon Wax Resin 110x300m', 'Tem nhãn', 'Cuộn', 78000, 112000),
    ('SKU-016', 'Khay Nhựa Định Hình 12 Ngăn', 'Thành phẩm', 'Cái', 4500, 6900),
    ('SKU-017', 'Ống Nhựa PVC Phi 27mm Dài 4m', 'Thành phẩm', 'Cây', 38000, 52000),
    ('SKU-018', 'Gioăng Cao Su Chịu Nhiệt 28mm', 'Linh kiện', 'Cái', 450, 800),
    ('SKU-019', 'Thùng Nhựa Đặc B1 Có Nắp', 'Thiết bị kho', 'Cái', 135000, 185000),
    ('SKU-020', 'Màng Seal Nhôm Cảm Ứng 28mm', 'Vật tư đóng gói', 'Miếng', 180, 320)
ON CONFLICT (sku) DO NOTHING;

-- 6. Seed Data: Inventory (includes low-stock rows for Alert Worker)
INSERT INTO inventory (product_id, warehouse_id, lot_number, quantity, min_stock_level)
SELECT p.id, w.id, v.lot_number, v.quantity, v.min_stock_level
FROM (VALUES
    ('SKU-001', 'WH-HCM', 'LOT-2611-01', 1200, 300),
    ('SKU-001', 'WH-BD',  'LOT-2611-02', 85,   200),  -- Low stock
    ('SKU-002', 'WH-HCM', 'LOT-2611-03', 450,  150),
    ('SKU-003', 'WH-BD',  'LOT-2611-04', 28,   50),   -- Low stock
    ('SKU-004', 'WH-HCM', 'LOT-2611-05', 320,  100),
    ('SKU-004', 'WH-BD',  'LOT-2611-06', 190,  100),
    ('SKU-005', 'WH-BD',  'LOT-2611-07', 4200, 1500),
    ('SKU-006', 'WH-BD',  'LOT-2611-08', 900,  1200), -- Low stock
    ('SKU-007', 'WH-BD',  'LOT-2611-09', 25000, 5000),
    ('SKU-008', 'WH-DN',  'LOT-2611-10', 18500, 4000),
    ('SKU-009', 'WH-DN',  'LOT-2611-11', 6400, 2000),
    ('SKU-010', 'WH-DN',  'LOT-2611-12', 410,  500),  -- Low stock
    ('SKU-011', 'WH-BD',  'LOT-2611-13', 140,  80),
    ('SKU-012', 'WH-BD',  'LOT-2611-14', 210,  100),
    ('SKU-013', 'WH-HCM', 'LOT-2611-15', 8500, 3000),
    ('SKU-014', 'WH-HCM', 'LOT-2611-16', 65,   20),
    ('SKU-015', 'WH-HCM', 'LOT-2611-17', 45,   60),   -- Low stock
    ('SKU-016', 'WH-DN',  'LOT-2611-18', 3200, 1000),
    ('SKU-017', 'WH-DN',  'LOT-2611-19', 540,  200),
    ('SKU-018', 'WH-BD',  'LOT-2611-20', 14000, 5000),
    ('SKU-019', 'WH-HCM', 'LOT-2611-21', 110,  40),
    ('SKU-020', 'WH-HCM', 'LOT-2611-22', 32000, 10000)
) AS v(sku, wh_code, lot_number, quantity, min_stock_level)
JOIN products p ON p.sku = v.sku
JOIN warehouses w ON w.code = v.wh_code
ON CONFLICT (product_id, warehouse_id, lot_number) DO NOTHING;

-- 7. Seed Data: 5 Suppliers (with PII for Phase 1 Masking tests)
INSERT INTO suppliers (code, name, contact_name, phone, email, address, rating) VALUES
    ('SUP-01', 'Công ty Bao Bì Hoàng Gia', 'Nguyễn Minh Tuấn', '0903123456', 'tuan.nguyen@hoanggiapack.vn', '128 Quốc Lộ 1A, Q.12, TP.HCM', 4.80),
    ('SUP-02', 'Nhựa Kỹ Thuật Đông Á', 'Trần Thị Lan', '0918456789', 'lan.tran@donga-plastic.vn', 'Lô C4 KCN Sóng Thần, Bình Dương', 4.65),
    ('SUP-03', 'Vật Tư In Tem Việt Nhật', 'Lê Văn Hùng', '0987654321', 'hung.le@vietnhatlabel.com', '45 Đường số 7, KCN Tân Tạo, TP.HCM', 4.90),
    ('SUP-04', 'Hóa Chất & Phụ Gia Sài Gòn', 'Phạm Quốc Bảo', '0939112233', 'bao.pham@sgchem.vn', '210 Nguyễn Văn Linh, Q.7, TP.HCM', 4.40),
    ('SUP-05', 'Thiết Bị Kho Vận An Phát', 'Võ Thị Mai', '0977889900', 'mai.vo@anphatlog.vn', '89 Xa Lộ Hà Nội, Biên Hòa, Đồng Nai', 4.55)
ON CONFLICT (code) DO NOTHING;

-- 8. Seed Data: 10 Production Orders (includes overdue orders for Alert Worker)
INSERT INTO production_orders (order_code, product_id, warehouse_id, department, planned_qty, completed_qty, status, due_date)
SELECT v.order_code, p.id, w.id, v.department, v.planned_qty, v.completed_qty, v.status, v.due_date
FROM (VALUES
    ('PO-2026-001', 'SKU-008', 'WH-BD',  'PRODUCTION', 10000, 10000, 'COMPLETED',   CURRENT_DATE - INTERVAL '3 days'),
    ('PO-2026-002', 'SKU-009', 'WH-BD',  'PRODUCTION', 8000,  5200,  'DELAYED',     CURRENT_DATE - INTERVAL '1 day'),
    ('PO-2026-003', 'SKU-007', 'WH-BD',  'PRODUCTION', 30000, 18500, 'IN_PROGRESS', CURRENT_DATE + INTERVAL '2 days'),
    ('PO-2026-004', 'SKU-010', 'WH-BD',  'PRODUCTION', 1500,  400,   'DELAYED',     CURRENT_DATE - INTERVAL '2 days'),
    ('PO-2026-005', 'SKU-016', 'WH-DN',  'PACKAGING',  5000,  3100,  'IN_PROGRESS', CURRENT_DATE + INTERVAL '3 days'),
    ('PO-2026-006', 'SKU-001', 'WH-HCM', 'WAREHOUSE',  2000,  2000,  'COMPLETED',   CURRENT_DATE - INTERVAL '5 days'),
    ('PO-2026-007', 'SKU-017', 'WH-DN',  'PRODUCTION', 1200,  0,     'PLANNED',     CURRENT_DATE + INTERVAL '5 days'),
    ('PO-2026-008', 'SKU-004', 'WH-HCM', 'PACKAGING',  600,   450,   'IN_PROGRESS', CURRENT_DATE + INTERVAL '1 day'),
    ('PO-2026-009', 'SKU-019', 'WH-HCM', 'WAREHOUSE',  300,   120,   'DELAYED',     CURRENT_DATE - INTERVAL '1 day'),
    ('PO-2026-010', 'SKU-008', 'WH-DN',  'PRODUCTION', 15000, 6000,  'IN_PROGRESS', CURRENT_DATE + INTERVAL '4 days')
) AS v(order_code, sku, wh_code, department, planned_qty, completed_qty, status, due_date)
JOIN products p ON p.sku = v.sku
JOIN warehouses w ON w.code = v.wh_code
ON CONFLICT (order_code) DO NOTHING;

-- 9. Seed Data: 3 Sample ERP Employees (bcrypt hashes via pgcrypto)
INSERT INTO erp_employees (employee_code, full_name, password_hash, role, department, allowed_warehouses) VALUES
    ('EMP001', 'Nguyễn Quản Trị', crypt('Admin@123', gen_salt('bf', 10)), 'ADMIN', 'MANAGEMENT', ARRAY['WH-HCM', 'WH-BD', 'WH-DN']),
    ('EMP002', 'Trần Thủ Kho',   crypt('Warehouse@123', gen_salt('bf', 10)), 'WAREHOUSE', 'WAREHOUSE', ARRAY['WH-HCM', 'WH-BD']),
    ('EMP003', 'Lê Vận Hành',    crypt('Operator@123', gen_salt('bf', 10)), 'OPERATOR', 'PRODUCTION', ARRAY['WH-BD'])
ON CONFLICT (employee_code) DO NOTHING;

-- 10. Least-Privilege Permissions
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO erp_readonly, app_rw;

-- erp_readonly can ONLY SELECT from ERP business tables (never erp_employees/users_mapping/print_jobs/llm_traces)
GRANT SELECT ON warehouses, products, inventory, production_orders, suppliers TO erp_readonly;

-- app_rw can read ERP tables (e.g. alert_worker) and read/write operational app tables
GRANT SELECT ON warehouses, products, inventory, production_orders, suppliers, erp_employees TO app_rw;
GRANT SELECT, INSERT, UPDATE ON users_mapping, print_jobs, llm_traces TO app_rw;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_rw;

-- 11. Row-Level Security (RLS) on warehouse-scoped tables (fail-closed for erp_readonly)
ALTER TABLE warehouses ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory ENABLE ROW LEVEL SECURITY;
ALTER TABLE production_orders ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS warehouses_rls_ro ON warehouses;
CREATE POLICY warehouses_rls_ro ON warehouses
    FOR SELECT TO erp_readonly
    USING (
        code = ANY(string_to_array(COALESCE(current_setting('app.allowed_warehouses', true), ''), ','))
    );

DROP POLICY IF EXISTS inventory_rls_ro ON inventory;
CREATE POLICY inventory_rls_ro ON inventory
    FOR SELECT TO erp_readonly
    USING (
        warehouse_id IN (
            SELECT id FROM warehouses
            WHERE code = ANY(string_to_array(COALESCE(current_setting('app.allowed_warehouses', true), ''), ','))
        )
    );

DROP POLICY IF EXISTS production_orders_rls_ro ON production_orders;
CREATE POLICY production_orders_rls_ro ON production_orders
    FOR SELECT TO erp_readonly
    USING (
        warehouse_id IN (
            SELECT id FROM warehouses
            WHERE code = ANY(string_to_array(COALESCE(current_setting('app.allowed_warehouses', true), ''), ','))
        )
    );

-- app_rw internal workers (e.g. alert_worker) can read across all warehouses
DROP POLICY IF EXISTS warehouses_rls_rw ON warehouses;
CREATE POLICY warehouses_rls_rw ON warehouses FOR SELECT TO app_rw USING (true);

DROP POLICY IF EXISTS inventory_rls_rw ON inventory;
CREATE POLICY inventory_rls_rw ON inventory FOR SELECT TO app_rw USING (true);

DROP POLICY IF EXISTS production_orders_rls_rw ON production_orders;
CREATE POLICY production_orders_rls_rw ON production_orders FOR SELECT TO app_rw USING (true);
