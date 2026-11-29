import React, { useEffect, useState } from "react";
import { getAccessToken, getUserID } from "zmp-sdk/apis";
import { Globe, Lock, ShieldCheck, UserCheck } from "lucide-react";
import { linkErpAccount, loginWebErp } from "../services/api";
import { unlockSharedAudio } from "../services/audio";
import type { AuthResponse } from "../types";

interface AuthPageProps {
  onSuccess: (auth: AuthResponse) => void;
}

export const AuthPage: React.FC<AuthPageProps> = ({ onSuccess }) => {
  const [zaloUserId, setZaloUserId] = useState<string>("");
  const [zaloAccessToken, setZaloAccessToken] = useState<string>("");
  const [employeeCode, setEmployeeCode] = useState<string>("EMP002");
  const [password, setPassword] = useState<string>("Warehouse@123");
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const isZaloRuntime = Boolean(zaloUserId || zaloAccessToken);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const [uid, accessToken] = await Promise.all([
          getUserID({}).catch(() => ""),
          getAccessToken({}).catch(() => ""),
        ]);
        if (mounted && uid) {
          setZaloUserId(uid);
        }
        if (mounted && accessToken) {
          setZaloAccessToken(accessToken);
        }
      } catch {
        // Standalone Web browser fallback when outside Zalo runtime
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    unlockSharedAudio();
    setError(null);
    setLoading(true);
    try {
      let tokenToVerify = zaloAccessToken;
      if (!tokenToVerify) {
        tokenToVerify = await getAccessToken({}).catch(() => "");
        if (tokenToVerify) {
          setZaloAccessToken(tokenToVerify);
        }
      }
      const auth =
        zaloUserId || tokenToVerify
          ? await linkErpAccount({
              zalo_user_id: zaloUserId || undefined,
              zalo_access_token: tokenToVerify || undefined,
              erp_employee_code: employeeCode.trim(),
              password,
            })
          : await loginWebErp({
              erp_employee_code: employeeCode.trim(),
              password,
            });
      onSuccess(auth);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Đăng nhập thất bại");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col justify-center px-5 py-8 bg-gradient-to-b from-slate-950 via-slate-900 to-indigo-950">
      <div className="max-w-md w-full mx-auto bg-slate-900/80 border border-slate-800 rounded-2xl p-6 shadow-2xl">
        <div className="flex items-center gap-3 mb-4">
          <div className="w-11 h-11 rounded-xl bg-sky-500/20 border border-sky-400/30 flex items-center justify-center text-sky-400">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-lg font-semibold text-white">Đăng nhập ERP Nội bộ</h1>
            <p className="text-xs text-slate-400">
              {isZaloRuntime ? "Zalo Mini App • Liên kết tài khoản" : "Web App ERP • Trợ lý AI Giọng nói"}
            </p>
          </div>
        </div>

        <div className="text-xs bg-slate-950/70 border border-slate-800 rounded-lg px-3 py-2 mb-4 text-slate-300 flex items-center gap-2">
          {isZaloRuntime ? (
            <>
              <UserCheck className="w-4 h-4 text-emerald-400 shrink-0" />
              <span className="truncate">Zalo ID: {zaloUserId || "Đã xác thực"}</span>
            </>
          ) : (
            <>
              <Globe className="w-4 h-4 text-sky-400 shrink-0" />
              <span className="truncate">Chế độ Web độc lập (không phụ thuộc Zalo)</span>
            </>
          )}
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">Mã nhân viên ERP</label>
            <input
              type="text"
              value={employeeCode}
              onChange={(e) => setEmployeeCode(e.target.value)}
              placeholder="VD: EMP001, EMP002, EMP003"
              required
              className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-sky-500"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1">Mật khẩu ERP</label>
            <div className="relative">
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                className="w-full rounded-xl bg-slate-950 border border-slate-700 px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-sky-500"
              />
              <Lock className="w-4 h-4 text-slate-500 absolute right-3 top-3" />
            </div>
          </div>

          {error && (
            <div className="text-xs text-rose-300 bg-rose-950/60 border border-rose-800 rounded-lg px-3 py-2">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full py-3 rounded-xl bg-sky-500 hover:bg-sky-400 disabled:opacity-60 text-slate-950 font-semibold text-sm transition"
          >
            {loading ? "Đang xác thực..." : "Đăng nhập & Cấp quyền ERP"}
          </button>
        </form>

        <div className="mt-4 pt-3 border-t border-slate-800 text-[11px] text-slate-400 space-y-1">
          <div>Tài khoản test:</div>
          <div>• EMP001 / Admin@123 (ADMIN)</div>
          <div>• EMP002 / Warehouse@123 (WAREHOUSE)</div>
          <div>• EMP003 / Operator@123 (OPERATOR)</div>
        </div>
      </div>
    </div>
  );
};
