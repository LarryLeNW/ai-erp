import React from "react";
import { scanQRCode } from "zmp-sdk/apis";
import { QrCode } from "lucide-react";

interface QrScannerBtnProps {
  onScanned: (code: string) => void;
  disabled?: boolean;
}

export const QrScannerBtn: React.FC<QrScannerBtnProps> = ({ onScanned, disabled = false }) => {
  const handleScan = async () => {
    try {
      const res = await scanQRCode({});
      if (res?.content) {
        onScanned(res.content);
        return;
      }
    } catch {
      // Simulator / Desktop browser fallback
    }
    const manual = window.prompt("Nhập mã QR / Barcode mô phỏng (VD: SKU-004|LOT-2611-05):");
    if (manual && manual.trim()) {
      onScanned(manual.trim());
    }
  };

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => void handleScan()}
      title="Quét mã QR / Barcode"
      className="p-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-sky-400 disabled:opacity-50 transition"
    >
      <QrCode className="w-5 h-5" />
    </button>
  );
};
