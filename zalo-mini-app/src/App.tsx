import React, { useState } from "react";
import { AuthPage } from "./pages/auth";
import { HomePage } from "./pages/index";
import type { AuthResponse } from "./types";

export const App: React.FC = () => {
  const [auth, setAuth] = useState<AuthResponse | null>(null);

  if (!auth) {
    return <AuthPage onSuccess={(res) => setAuth(res)} />;
  }

  return (
    <HomePage
      token={auth.access_token}
      user={auth.user}
      onLogout={() => setAuth(null)}
    />
  );
};

export default App;
