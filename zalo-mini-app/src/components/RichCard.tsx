import React from "react";
import { BookOpen, Building2, Factory, Package } from "lucide-react";
import type { UiCardType } from "../types";

interface RichCardProps {
  cardType: UiCardType;
  cardData: Record<string, unknown> | null;
}

export const RichCard: React.FC<RichCardProps> = ({ cardType, cardData }) => {
  if (!cardData || cardType === "NONE" || cardType === "HITL_PRINT_CONFIRM") {
    return null;
  }

  if (cardType === "SOP_GUIDE") {
    const sources = (cardData.sources as Array<{ doc_name: string; section: string }>) || [];
    const steps = (cardData.steps as string[]) || [];
    return (
      <div className="mt-2.5 rounded-xl bg-slate-950/80 border border-indigo-500/30 p-3 text-xs space-y-2">
        <div className="flex items-center gap-1.5 font-semibold text-indigo-300">
          <BookOpen className="w-4 h-4" />
          <span>Quy trình SOP tham chiếu</span>
        </div>
        {steps.length > 0 && (
          <ol className="list-decimal list-inside space-y-1 text-slate-200">
            {steps.map((s, idx) => (
              <li key={idx}>{s}</li>
            ))}
          </ol>
        )}
        {sources.length > 0 && (
          <div className="pt-1.5 border-t border-slate-800 text-[11px] text-slate-400">
            Nguồn: {sources.map((s) => s.doc_name).join(", ")}
          </div>
        )}
      </div>
    );
  }

  const rows = (cardData.rows as Array<Record<string, unknown>>) || [];
  if (rows.length === 0) return null;
  const columns = (cardData.columns as string[]) || Object.keys(rows[0]);

  const titleMap: Record<string, { label: string; icon: React.ReactNode }> = {
    INVENTORY_TABLE: { label: "Dữ liệu Tồn kho", icon: <Package className="w-4 h-4 text-sky-400" /> },
    PRODUCTION_STATUS: { label: "Tiến độ Sản xuất", icon: <Factory className="w-4 h-4 text-emerald-400" /> },
    SUPPLIER_LIST: { label: "Thông tin Nhà cung cấp", icon: <Building2 className="w-4 h-4 text-amber-400" /> },
  };
  const header = titleMap[cardType] || { label: "Dữ liệu ERP", icon: null };

  const columnLabelMap: Record<string, string> = {
    code: "Mã",
    name: "Tên",
    contact_name: "Người liên hệ",
    phone: "Điện thoại",
    email: "Email",
    address: "Địa chỉ",
    rating: "Đánh giá",
    sku: "Mã SP",
    product_name: "Sản phẩm",
    warehouse_code: "Mã kho",
    warehouse_name: "Tên kho",
    lot_number: "Số lô",
    quantity: "Tồn kho",
    min_stock_level: "Định mức",
    order_code: "Lệnh SX",
    department: "Phòng ban",
    planned_qty: "Kế hoạch",
    completed_qty: "Hoàn thành",
    status: "Trạng thái",
    due_date: "Hạn giao",
    selling_price: "Giá bán",
    cost_price: "Giá vốn",
    unit: "ĐVT",
    category: "Nhóm",
    updated_at: "Cập nhật",
  };

  return (
    <div className="rounded-xl bg-slate-950/80 border border-slate-700/80 overflow-hidden text-xs">
      <div className="px-3 py-2 bg-slate-900/90 border-b border-slate-800 flex items-center gap-1.5 font-semibold text-slate-200">
        {header.icon}
        <span>{header.label}</span>
        <span className="ml-auto text-[10px] text-slate-400">{rows.length} dòng</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-slate-900/50 text-slate-400 border-b border-slate-800">
              {columns.map((col) => (
                <th key={col} className="px-2.5 py-2 font-medium whitespace-nowrap">
                  {columnLabelMap[col] || col}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/70">
            {rows.map((row, rIdx) => (
              <tr key={rIdx} className="hover:bg-slate-900/40">
                {columns.map((col) => (
                  <td key={col} className="px-2.5 py-1.5 text-slate-200 whitespace-nowrap">
                    {row[col] === null || row[col] === undefined ? "-" : String(row[col])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
