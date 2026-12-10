import { uiText } from "../lib/i18n";
import { BrandMark } from "./BrandMark";
import { LanguageSelect } from "./LanguageSelect";
import { checkAuthSession } from "../lib/api";
import { useEffect, useState } from "preact/hooks";

interface AuthGateProps {
  initialError?: string;
  onExchange: (code: string) => Promise<void>;
}

export function AuthGate({ initialError, onExchange }: AuthGateProps) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError || "");

  const [copyState, setCopyState] = useState("");
  useEffect(() => {
    let mounted = true;
    let checking = false;
    async function resume() {
      if (checking || document.hidden) return;
      checking = true;
      try {
        if ((await checkAuthSession()).authenticated && mounted) window.location.reload();
      } catch { /* The terminal command can start a stopped service. */ }
      finally { checking = false; }
    }
    window.addEventListener("focus", resume);
    document.addEventListener("visibilitychange", resume);
    return () => {
      mounted = false;
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, []);

  const submit = async (e: Event) => {
    e.preventDefault();
    if (!code.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      await onExchange(code.trim());
    } catch (err) {
      setError(err instanceof Error ? err.message : uiText("验证失败"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main class="auth-gate">
      <section class="auth-card" aria-labelledby="auth-heading">
        <div class="brand-title auth-brand"><BrandMark size={26} />Pi Studio</div>
        <h1 id="auth-heading">{uiText("连接本机工作台")}</h1>
        <p>{uiText("在项目目录运行下面的命令，工作台会在默认浏览器中自动连接。")}</p>
        <div class="auth-launch"><code>piw</code><button type="button" class="btn-secondary" onClick={async () => {
          try { await navigator.clipboard.writeText("piw"); setCopyState("已复制"); }
          catch { setCopyState("请手动复制"); }
        }}>{uiText("复制命令")}</button></div>
        {copyState && <span role="status">{uiText(copyState)}</span>}
        {error && <div class="turn-error-box" id="pair-error" role="alert">{error}</div>}
        <details class="auth-manual"><summary>{uiText("使用其他浏览器或配对码")}</summary>
        <p>{uiText("运行 piw --no-open，在目标浏览器打开终端显示的一次性链接，也可以输入备用码。")}</p>
        <form onSubmit={submit} class="pair-form">
          <label for="pair-code">{uiText("一次性配对码")}</label>
          <input
            class="ext-dialog-input pair-input"
            id="pair-code"
            type="text"
            placeholder="XXXX-XXXX"
            autocomplete="one-time-code"
            spellcheck={false}
            autocapitalize="off"
            aria-describedby={error ? "pair-error pair-hint" : "pair-hint"}
            aria-invalid={error ? true : undefined}
            value={code}
            onInput={(e) => {
              setCode(e.currentTarget.value);
              if (error) setError("");
            }}
          />
          <p class="pair-hint" id="pair-hint">{uiText("配对码 60 秒内有效。过期后，重新运行命令即可获取。")}</p>
          <button class="btn-primary" type="submit" disabled={busy || !code.trim()}>
            {busy ? uiText("正在连接…") : uiText("连接工作台")}
          </button>
        </form>
        </details>
        <LanguageSelect />
      </section>
    </main>
  );
}
