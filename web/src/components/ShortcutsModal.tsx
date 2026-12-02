import { uiText } from "../lib/i18n";
import { useEffect, useRef } from "preact/hooks";
import { isMacPlatform, SHORTCUT_ITEMS } from "../lib/shortcuts";
import { CloseIcon, KeyboardIcon } from "./Icons";

interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

const GROUP_ORDER: Array<"布局导航" | "会话与编辑" | "终端与界面"> = [
  "布局导航",
  "会话与编辑",
  "终端与界面"
];

export function ShortcutsModal({ open, onClose }: ShortcutsModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pressedOutsideRef = useRef(false);
  const isMac = isMacPlatform();

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open) {
      if (!dlg.open && typeof dlg.showModal === "function") {
        dlg.showModal();
      }
    } else if (dlg.open) {
      dlg.close();
    }
  }, [open]);

  const isOutsideDialog = (e: PointerEvent, dlg: HTMLDialogElement) => {
    const r = dlg.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };

  return (
    <dialog
      ref={dialogRef}
      class="modal-dialog shortcuts-dialog"
      aria-labelledby="shortcuts-dialog-title"
      {...({ closedby: "any" } as Record<string, string>)}
      onClose={() => {
        if (dialogRef.current) dialogRef.current.returnValue = "";
        onClose();
      }}
      onPointerDown={(e) => {
        const dlg = dialogRef.current;
        if (dlg && isOutsideDialog(e, dlg)) {
          pressedOutsideRef.current = true;
        } else {
          pressedOutsideRef.current = false;
        }
      }}
      onPointerUp={(e) => {
        const dlg = dialogRef.current;
        if (dlg && pressedOutsideRef.current && isOutsideDialog(e, dlg)) {
          dlg.close();
        }
        pressedOutsideRef.current = false;
      }}
    >
      <div class="shortcuts-shell">
        <div class="shortcuts-head">
          <h1 id="shortcuts-dialog-title" class="shortcuts-title">
            <KeyboardIcon size={16} />
            <span>{uiText("键盘快捷键")}</span>
          </h1>
          <button
            type="button"
            class="btn-ghost btn-icon-xs"
            onClick={onClose}
            aria-label={uiText("关闭快捷键面板")}
          >
            <CloseIcon size={14} />
          </button>
        </div>

        <div class="shortcuts-groups">
          {GROUP_ORDER.map((group) => {
            const list = SHORTCUT_ITEMS.filter((item) => item.group === group);
            return (
              <section key={group} class="shortcuts-group">
                <h2 class="shortcuts-group-title">{uiText(group)}</h2>
                <div class="shortcuts-rows">
                  {list.map((item, idx) => {
                    const keys = isMac ? item.macKeys : item.otherKeys;
                    return (
                      <div key={`${item.action}-${idx}`} class="shortcut-row">
                        <span class="shortcut-label">{uiText(item.label)}</span>
                        <span class="shortcut-keys">
                          {keys.map((k, ki) => (
                            <kbd key={ki} class="shortcut-kbd">
                              {k}
                            </kbd>
                          ))}
                        </span>
                      </div>
                    );
                  })}
                  {group === "终端与界面" ? (
                    <div class="shortcut-row">
                      <span class="shortcut-label">{uiText("终端快速切出/切回（通用）")}</span>
                      <span class="shortcut-keys">
                        <kbd class="shortcut-kbd">Ctrl</kbd>
                        <kbd class="shortcut-kbd">`</kbd>
                      </span>
                    </div>
                  ) : null}
                </div>
              </section>
            );
          })}
        </div>

        <p class="shortcuts-foot-note">{uiText("在「交互 Shell」光标激活时，仅全局系统组合键生效，不拦截 ")}<code>Ctrl+C</code> / <code>Ctrl+B</code> / <code>Ctrl+K</code>{uiText(" 等终端原生按键；对话内输入始终不触发页面快捷键。")}</p>
      </div>
    </dialog>
  );
}
