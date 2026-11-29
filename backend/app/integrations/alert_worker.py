"""Layer 6: Background Alert Worker & WebSocket Hub (replaces paid Zalo OA / ZNS)."""

import asyncio
from datetime import date
import logging
from typing import Any

from fastapi import WebSocket

from app.core.security import UserContext
from app.db.erp_replica import get_rw_connection
from app.db.redis_client import get_redis_client

logger = logging.getLogger(__name__)
ALERT_DEDUP_TTL_SECONDS = 1800
SCAN_INTERVAL_SECONDS = 300


def scan_operational_alerts() -> list[dict[str, Any]]:
    """Query low-stock inventory and overdue production orders using internal app_rw role."""
    alerts: list[dict[str, Any]] = []
    with get_rw_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT p.sku, p.name AS product_name, w.code AS warehouse_code,
                       i.lot_number, i.quantity, i.min_stock_level
                FROM inventory i
                JOIN products p ON p.id = i.product_id
                JOIN warehouses w ON w.id = i.warehouse_id
                WHERE i.quantity < i.min_stock_level
                ORDER BY (i.min_stock_level - i.quantity) DESC
                LIMIT 20
                """
            )
            for row in cur.fetchall():
                alerts.append({
                    "alert_key": f"low_stock:{row['sku']}:{row['warehouse_code']}:{row['lot_number']}",
                    "severity": "WARNING",
                    "type": "LOW_STOCK",
                    "warehouse_code": row["warehouse_code"],
                    "department": "WAREHOUSE",
                    "title": f"Tồn kho thấp: {row['sku']} ({row['warehouse_code']})",
                    "message": (
                        f"{row['product_name']} (lô {row['lot_number']}) chỉ còn {row['quantity']}, "
                        f"dưới định mức {row['min_stock_level']}."
                    ),
                })

            cur.execute(
                """
                SELECT po.order_code, p.sku, p.name AS product_name, w.code AS warehouse_code,
                       po.department, po.planned_qty, po.completed_qty, po.status, po.due_date
                FROM production_orders po
                JOIN products p ON p.id = po.product_id
                JOIN warehouses w ON w.id = po.warehouse_id
                WHERE po.status != 'COMPLETED' AND (po.due_date < CURRENT_DATE OR po.status = 'DELAYED')
                ORDER BY po.due_date ASC
                LIMIT 20
                """
            )
            for row in cur.fetchall():
                due_val = row["due_date"]
                due_str = due_val.isoformat() if isinstance(due_val, date) else str(due_val)
                alerts.append({
                    "alert_key": f"delayed_po:{row['order_code']}",
                    "severity": "CRITICAL",
                    "type": "PRODUCTION_DELAY",
                    "warehouse_code": row["warehouse_code"],
                    "department": row["department"],
                    "title": f"Trễ tiến độ: {row['order_code']} ({row['sku']})",
                    "message": (
                        f"Đơn {row['order_code']} ({row['department']}, {row['warehouse_code']}) "
                        f"hạn {due_str}, mới đạt {row['completed_qty']}/{row['planned_qty']}."
                    ),
                })
    return alerts


def filter_alerts_for_user(alerts: list[dict[str, Any]], user: UserContext, deduplicate: bool = True) -> list[dict[str, Any]]:
    """Filter alerts by user's allowed_warehouses/department and optionally deduplicate via Redis."""
    allowed_wh = set(user.allowed_warehouses)
    role_upper = user.role.upper()
    dept_upper = user.department.upper()
    redis_cli = get_redis_client() if deduplicate else None

    matched: list[dict[str, Any]] = []
    for alert in alerts:
        wh_ok = alert["warehouse_code"] in allowed_wh
        dept_ok = role_upper == "ADMIN" or alert["department"].upper() == dept_upper or role_upper == "WAREHOUSE"
        if not (wh_ok and dept_ok):
            continue

        if deduplicate and redis_cli is not None:
            dedup_key = f"alert_dedup:{user.erp_user_id}:{alert['alert_key']}"
            was_set = redis_cli.set(dedup_key, "1", ex=ALERT_DEDUP_TTL_SECONDS, nx=True)
            if not was_set:
                continue

        matched.append(alert)
    return matched


class AlertConnectionManager:
    """Manages active /ws/alerts WebSocket clients partitioned by user permissions."""

    def __init__(self) -> None:
        self._clients: dict[WebSocket, UserContext] = {}

    async def connect(self, websocket: WebSocket, user: UserContext) -> None:
        await websocket.accept()
        self._clients[websocket] = user

    def disconnect(self, websocket: WebSocket) -> None:
        self._clients.pop(websocket, None)

    async def broadcast_new_alerts(self) -> int:
        if not self._clients:
            return 0
        alerts = scan_operational_alerts()
        sent_count = 0
        for ws, user in list(self._clients.items()):
            user_alerts = filter_alerts_for_user(alerts, user, deduplicate=True)
            if not user_alerts:
                continue
            try:
                await ws.send_json({"type": "ALERTS_BATCH", "alerts": user_alerts})
                sent_count += len(user_alerts)
            except Exception:
                self.disconnect(ws)
        return sent_count


alert_manager = AlertConnectionManager()


async def alert_worker_loop() -> None:
    """Periodic 5-minute background scanner pushing alerts over WebSocket."""
    while True:
        try:
            await alert_manager.broadcast_new_alerts()
        except Exception as exc:
            logger.warning("Alert worker scan error: %s", exc)
        await asyncio.sleep(SCAN_INTERVAL_SECONDS)
