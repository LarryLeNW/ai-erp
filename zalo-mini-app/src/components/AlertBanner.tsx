import React, { useState } from "react";
import { AlertTriangle, ChevronDown, ChevronUp, X } from "lucide-react";
import type { AlertItem } from "../types";

interface AlertBannerProps {
  alerts: AlertItem[];
  onDismiss: (alertKey: string) => void;
}

export const AlertBanner: React.FC<AlertBannerProps> = ({ alerts, onDismiss }) => {
  const [expanded, setExpanded] = useState(false);

  if (alerts.length === 0) return null;

  const topAlert = alerts[0];
  const hasCritical = alerts.some((a) => a.severity === "CRITICAL");

  return (
    <div
      className={`mx-3 mt-2 rounded-xl border px-3 py-2.5 text-xs shadow-md transition ${
        hasCritical
          ? "bg-rose-950/90 border-rose-500/50 text-rose-100"
          : "bg-amber-950/90 border-amber-500/50 text-amber-100"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-start gap-2 min-w-0">
          <AlertTriangle
            className={`w-4 h-4 mt-0.5 shrink-0 ${hasCritical ? "text-rose-400" : "text-amber-400"}`}
          />
          <div className="min-w-0">
            <div className="font-semibold truncate">
              {topAlert.title}
              {alerts.length > 1 && (
                <span className="ml-1.5 px-1.5 py-0.5 rounded bg-black/30 text-[10px]">
                  +{alerts.length - 1} cảnh báo
                </span>
              )}
            </div>
            <div className="text-[11px] opacity-90 mt-0.5">{topAlert.message}</div>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {alerts.length > 1 && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="p-1 rounded hover:bg-black/20"
              aria-label="Xem tất cả cảnh báo"
            >
              {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
          )}
          <button
            type="button"
            onClick={() => onDismiss(topAlert.alert_key)}
            className="p-1 rounded hover:bg-black/20"
            aria-label="Đóng cảnh báo"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {expanded && alerts.length > 1 && (
        <div className="mt-2 pt-2 border-t border-white/15 space-y-1.5 max-h-36 overflow-y-auto">
          {alerts.slice(1).map((a) => (
            <div key={a.alert_key} className="flex items-start justify-between gap-2 text-[11px]">
              <div>
                <span className="font-medium">{a.title}:</span> {a.message}
              </div>
              <button
                type="button"
                onClick={() => onDismiss(a.alert_key)}
                className="p-0.5 rounded hover:bg-black/20 shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
