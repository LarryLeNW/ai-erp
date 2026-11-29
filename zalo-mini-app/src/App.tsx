import React, { useState } from "react";
import { AuthPage } from "./pages/auth";
import { HomePage } from "./pages/index";
import type { AuthResponse } from "./types";

const AUTH_STORAGE_KEY = "erp_assistant_auth";

function loadStoredAuth(): AuthResponse | null {
  try {
    const raw = window.sessionStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AuthResponse;
    return parsed?.access_token && parsed?.user ? parsed : null;
  } catch {
    return null;
  }
}

export const App: React.FC = () => {
  const [auth, setAuth] = useState<AuthResponse | null>(() => loadStoredAuth());

  const handleLoginSuccess = (res: AuthResponse) => {
    try {
      window.sessionStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(res));
    } catch {
      // Ignore storage failures in restricted WebViews
    }
    setAuth(res);
  };

  const handleLogout = () => {
    try {
      window.sessionStorage.removeItem(AUTH_STORAGE_KEY);
    } catch {
      // Ignore storage failures
    }
    setAuth(null);
  };

  if (!auth) {
    return <AuthPage onSuccess={handleLoginSuccess} />;
  }

  return (
    <HomePage
      token={auth.access_token}
      user={auth.user}
      onLogout={handleLogout}
    />
  );
};

export default App;
