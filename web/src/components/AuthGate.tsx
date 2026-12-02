import { useState } from "preact/hooks";

interface AuthGateProps {
  initialError?: string;
  onExchange: (code: string) => Promise<void>;
}

export function AuthGate({ initialError, onExchange }: AuthGateProps) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError || "");

  const submit = async (e: Event) => {
    e.preventDefault();
    if (!code.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      await onExchange(code.trim());
    } catch (err) {
      setError(err instanceof Error ? err.message : "验证失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main class="auth-gate">
      <section class="auth-card" aria-labelledby="auth-heading">
        <h1 id="auth-heading">连接本机 pi-web 服务</h1>
        <p style={{ margin: 0, color: "var(--text-muted)", fontSize: "14px" }}>
          为了保护本机文件与 Pi 会话安全，此页面需要来自终端的一次性授权码。
        </p>
        <p style={{ margin: 0, fontSize: "13.5px" }}>
          请在目标项目目录运行 <code>pi-web</code> 自动打开页面，或将终端输出的一次性配对码（例如 <code>ABCD-EFGH</code>）粘贴到下方：
        </p>
        <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
          <input
            class="ext-dialog-input"
            type="text"
            placeholder="输入一次性配对码"
            value={code}
            onInput={(e) => setCode((e.target as HTMLInputElement).value)}
            autofocus
          />
          {error ? <div class="turn-error-box">{error}</div> : null}
          <button class="btn-primary" type="submit" disabled={busy || !code.trim()}>
            {busy ? "正在验证..." : "验证并进入"}
          </button>
        </form>
      </section>
    </main>
  );
}
