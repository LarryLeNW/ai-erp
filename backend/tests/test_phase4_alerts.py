"""Phase 4 Gate Tests: Alert Worker Scoping, Redis Deduplication, and /ws/alerts."""

from fastapi.testclient import TestClient

from app.core.security import UserContext, create_access_token
from app.db.redis_client import get_redis_client
from app.integrations.alert_worker import filter_alerts_for_user, scan_operational_alerts
from app.main import app


def test_alert_worker_scoping_and_redis_dedup() -> None:
    alerts = scan_operational_alerts()
    assert len(alerts) > 0
    assert any(a["type"] == "LOW_STOCK" for a in alerts)
    assert any(a["type"] == "PRODUCTION_DELAY" for a in alerts)

    op_bd = UserContext(
        erp_user_id=3,
        employee_code="EMP003",
        full_name="Lê Vận Hành",
        role="OPERATOR",
        department="PRODUCTION",
        allowed_warehouses=["WH-BD"],
    )

    # Clear dedup keys for EMP003 before test
    redis_cli = get_redis_client()
    for a in alerts:
        redis_cli.delete(f"alert_dedup:{op_bd.erp_user_id}:{a['alert_key']}")

    first_batch = filter_alerts_for_user(alerts, op_bd, deduplicate=True)
    assert len(first_batch) > 0
    assert all(a["warehouse_code"] == "WH-BD" for a in first_batch)
    assert all(a["department"] == "PRODUCTION" for a in first_batch)

    # Second scan within TTL must be deduplicated to empty
    second_batch = filter_alerts_for_user(alerts, op_bd, deduplicate=True)
    assert second_batch == []


def test_websocket_alerts_and_rest_endpoint() -> None:
    wh_user = UserContext(
        erp_user_id=2,
        employee_code="EMP002",
        full_name="Trần Thủ Kho",
        role="WAREHOUSE",
        department="WAREHOUSE",
        allowed_warehouses=["WH-HCM", "WH-BD"],
    )
    token = create_access_token(wh_user)

    # Clear dedup keys for EMP002
    redis_cli = get_redis_client()
    for a in scan_operational_alerts():
        redis_cli.delete(f"alert_dedup:{wh_user.erp_user_id}:{a['alert_key']}")

    client = TestClient(app)

    # REST /api/alerts works with JWT and excludes WH-DN
    rest_resp = client.get("/api/alerts", headers={"Authorization": f"Bearer {token}"})
    assert rest_resp.status_code == 200
    rest_alerts = rest_resp.json()["alerts"]
    assert len(rest_alerts) > 0
    assert all(a["warehouse_code"] in {"WH-HCM", "WH-BD"} for a in rest_alerts)

    # WebSocket /ws/alerts delivers initial batch on connect
    with client.websocket_connect(f"/ws/alerts?token={token}") as ws:
        msg = ws.receive_json()
        assert msg["type"] == "ALERTS_BATCH"
        assert len(msg["alerts"]) > 0
        assert all(a["warehouse_code"] in {"WH-HCM", "WH-BD"} for a in msg["alerts"])
