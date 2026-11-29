export type UiCardType =
  | "NONE"
  | "INVENTORY_TABLE"
  | "PRODUCTION_STATUS"
  | "SUPPLIER_LIST"
  | "SOP_GUIDE"
  | "HITL_PRINT_CONFIRM";

export interface UserContext {
  erp_user_id: number;
  employee_code: string;
  full_name: string;
  role: "ADMIN" | "WAREHOUSE" | "OPERATOR" | string;
  department: string;
  allowed_warehouses: string[];
}

export interface AuthResponse {
  access_token: string;
  token_type: string;
  user: UserContext;
}

export interface AssistantResponse {
  voice_summary: string;
  text_detail: string;
  ui_card_type: UiCardType;
  ui_card_data: Record<string, unknown> | null;
  hitl_action_id: string | null;
  audio_url: string | null;
  tts_available: boolean;
  trace_id?: string | null;
}

export interface AlertItem {
  alert_key: string;
  severity: "CRITICAL" | "WARNING" | string;
  type: string;
  warehouse_code: string;
  department: string;
  title: string;
  message: string;
}

export interface ChatMessage {
  id: string;
  sender: "user" | "assistant";
  text: string;
  response?: AssistantResponse;
  feedback?: "thumbs_up" | "thumbs_down" | null;
  hitlStatus?: "PENDING_CONFIRM" | "PRINTED" | "CANCELLED";
}
