import React, { useState } from "react";
import { CheckCircle2, Printer, XCircle } from "lucide-react";

interface HitlConfirmCardProps {
  hitlActionId: string;
  cardData: Record<string, unknown> | null;
  status: "PENDING_CONFIRM" | "PRINTED" | "CANCELLED";
  onConfirm: (id: string) => Promise<void>;
  onCancel: (id: string) => Promise<void>;
}

export const HitlConfirmCard: React.FC<HitlConfirmCardProps> = ({
  hitlActionId,
  cardData,
  status,
  onConfirm,
  onCancel,
}) => {
  const [busy, setBusy] = useState(false);

  const sku = String(cardData?.sku || "");
  const productName = String(cardData?.product_name || "");
  const lot = String(cardData?.lot_number || "");
  const qty = Number(cardData?.quantity || 1);
  const printerId = String(cardData?.printer_id || "PRINTER-ZPL-01");

  const runAction = async (fn: (id: string) => Promise<void>) => {
    setBusy(true);
    try {
      await fn(hitlActionId);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-2.5 rounded-xl bg-slate-950/90 border border-sky-500/40 p-3.5 text-xs space-y-2.5">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-1.5 font-semibold text-sky-300">
          <Printer className="w-4 h-4" />
          <span>Xác nhận In Tem Mã vạch (HITL)</span>
        </div>
        <span className="text-[10px] px-2 py-0.5 rounded-full bg-slate-800 text-slate-300">
          {status}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-1.5 text-slate-300 bg-slate-900/70 rounded-lg p-2.5">
        <div>
          <span className="text-slate-400">Mã SKU:</span> <strong>{sku}</strong>
        </div>
        <div>
          <span className="text-slate-400">Số lượng:</span> <strong>{qty} tem</strong>
        </div>
        <div className="col-span-2 truncate">
          <span className="text-slate-400">Sản phẩm:</span> {productName}
        </div>
        <div>
          <span className="text-slate-400">Số lô:</span> {lot}
        </div>
        <div>
          <span className="text-slate-400">Máy in:</span> {printerId}
        </div>
      </div>

      {status === "PENDING_CONFIRM" ? (
        <div className="flex items-center gap-2 pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={() => void runAction(onConfirm)}
            className="flex-1 py-2 px-3 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50"
          >
            <CheckCircle2 className="w-4 h-4" />
            <span>{busy ? "Đang gửi..." : "Xác nhận In"}</span>
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void runAction(onCancel)}
            className="py-2 px-3 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-medium flex items-center justify-center gap-1 disabled:opacity-50"
          >
            <XCircle className="w-4 h-4" />
            <span>Hủy</span>
          </button>
        </div>
      ) : (
        <div
          className={`text-xs font-medium px-2.5 py-1.5 rounded-lg ${
            status === "PRINTED"
              ? "bg-emerald-950/70 text-emerald-300 border border-emerald-700/40"
              : "bg-slate-900 text-slate-400 border border-slate-800"
          }`}
        >
          {status === "PRINTED" ? "Đã gửi lệnh in thành công." : "Lệnh in đã được hủy."}
        </div>
      )}
    </div>
  );
};
