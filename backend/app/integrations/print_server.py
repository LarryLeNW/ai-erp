"""Layer 2: Internal Label Print Server (ZPL/ESC-POS via TCP Socket or MOCK)."""

import logging
import socket
from typing import Any

from app.core.config import get_settings

logger = logging.getLogger(__name__)


def build_zpl_label(sku: str, lot_number: str, quantity: int) -> str:
    """Generate ZPL II label payload for thermal label printers."""
    return (
        "^XA\n"
        "^FO40,30^A0N,35,35^FDSKU: " + sku + "^FS\n"
        "^FO40,80^A0N,28,28^FDLOT: " + lot_number + "^FS\n"
        "^FO40,120^BY2,2,60^BCN,60,Y,N,N^FD" + f"{sku}|{lot_number}" + "^FS\n"
        f"^PQ{quantity}\n"
        "^XZ"
    )


def send_print_job(zpl_payload: str, printer_id: str) -> dict[str, Any]:
    """Send ZPL label payload via TCP socket (LAN/VPN) or MOCK adapter."""
    settings = get_settings()
    mode = settings.print_server_mode.upper()

    if mode == "TCP":
        with socket.create_connection(
            (settings.print_server_host, settings.print_server_port),
            timeout=5.0,
        ) as sock:
            sock.sendall(zpl_payload.encode("utf-8"))
        return {
            "mode": "TCP",
            "printer_id": printer_id,
            "host": settings.print_server_host,
            "port": settings.print_server_port,
            "status": "PRINTED",
        }

    logger.info("[MOCK PRINT] printer=%s bytes=%d", printer_id, len(zpl_payload))
    return {
        "mode": "MOCK",
        "printer_id": printer_id,
        "status": "PRINTED",
        "bytes": len(zpl_payload),
    }
