import { uiText } from "../lib/i18n";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import type { FsBrowseResponse, RegisteredProject } from "@shared/types";
import { browseFs, pickNativeDirectory } from "../lib/api";
import { chooseFolderLabel, useFileManagerKind, usePlatformCapabilities } from "../lib/platform";
import {
  CheckIcon,
  CloseIcon,
  FolderIcon,
  FolderPlusIcon,
  GitBranchIcon,
  PlusIcon,
  StarIcon,
  TrashIcon
} from "./Icons";

interface ProjectModalProps {
  open: boolean;
  mode: "create" | "manage";
  project: RegisteredProject | null;
  onClose: () => void;
  onCreateProject: (payload: {
    name?: string;
    folders: string[];
    defaultFolderPath?: string;
  }) => Promise<void>;
  onUpdateProject: (
    projectId: string,
    patch: { name?: string; defaultFolderId?: string }
  ) => Promise<void>;
  onAddFolder: (projectId: string, path: string, makeDefault?: boolean) => Promise<void>;
  onAddFolders?: (projectId: string, paths: string[], makeDefault?: boolean) => Promise<void>;
  onRemoveFolder: (projectId: string, folderId: string) => Promise<void>;
  onDeleteProject: (projectId: string) => Promise<void>;
}

export function ProjectModal({
  open,
  mode,
  project,
  onClose,
  onCreateProject,
  onUpdateProject,
  onAddFolder,
  onAddFolders,
  onRemoveFolder,
  onDeleteProject
}: ProjectModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pressedOutsideRef = useRef(false);

  const [projectName, setProjectName] = useState("");
  const [draftFolders, setDraftFolders] = useState<Array<{ path: string; name: string }>>([]);
  const [draftDefaultPath, setDraftDefaultPath] = useState("");

  const [browserOpen, setBrowserOpen] = useState(false);
  const [browserData, setBrowserData] = useState<FsBrowseResponse | null>(null);
  const [pathInput, setPathInput] = useState("");
  const [browserLoading, setBrowserLoading] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [nativeSupported, setNativeSupported] = useState(true);
  const platform = usePlatformCapabilities();
  const fileManager = useFileManagerKind();
  // The daemon reports whether this host has a native folder picker (e.g. zenity/kdialog on Linux).
  const nativePickerAvailable = nativeSupported && platform?.nativeDirectoryPicker !== false;
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      setError("");
      setConfirmDelete(false);
      setBusy(false);
      if (mode === "create") {
        setProjectName("");
        setDraftFolders([]);
        setDraftDefaultPath("");
        setBrowserOpen(true);
        void loadDirectory(undefined);
      } else if (project) {
        setProjectName(project.name);
        setBrowserOpen(false);
      }
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open, mode, project?.projectId]);

  const loadDirectory = async (targetPath?: string) => {
    setBrowserLoading(true);
    setError("");
    try {
      const res = await browseFs(targetPath);
      setBrowserData(res);
      setPathInput(res.currentPath);
    } catch (err) {
      setError(err instanceof Error ? err.message : uiText("读取目录失败"));
    } finally {
      setBrowserLoading(false);
    }
  };

  const handleSetDraftDefault = (targetPath: string) => {
    setDraftDefaultPath(targetPath);
    setDraftFolders((prev) => {
      const target = prev.find((f) => f.path === targetPath);
      if (!target) return prev;
      return [target, ...prev.filter((f) => f.path !== targetPath)];
    });
  };

  const handleAddFolderPaths = async (folderPaths: string[], makeDefault = false) => {
    const cleaned = Array.from(new Set(folderPaths.map((p) => p.trim()).filter(Boolean)));
    if (cleaned.length === 0) return;
    setError("");
    if (mode === "create") {
      try {
        const resolved: Array<{ path: string; name: string }> = [];
        for (const p of cleaned) {
          const info = await browseFs(p);
          const canonical = info.currentPath;
          const folderName = canonical.split("/").filter(Boolean).pop() || canonical;
          if (!resolved.some((r) => r.path === canonical)) {
            resolved.push({ path: canonical, name: folderName });
          }
        }
        if (resolved.length === 0) return;
        const firstNew = resolved[0]!;
        if (!projectName.trim()) {
          setProjectName(firstNew.name);
        }
        const preferredDefault = makeDefault ? firstNew.path : draftDefaultPath || firstNew.path;
        if (!draftDefaultPath || makeDefault) {
          setDraftDefaultPath(preferredDefault);
        }
        setDraftFolders((prev) => {
          const additions = resolved.filter((r) => !prev.some((f) => f.path === r.path));
          const combined = [...prev, ...additions];
          const primary = combined.find((f) => f.path === preferredDefault);
          return primary ? [primary, ...combined.filter((f) => f.path !== primary.path)] : combined;
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : uiText("无法添加该目录"));
      }
      return;
    }

    if (!project) return;
    setBusy(true);
    try {
      if (onAddFolders) {
        await onAddFolders(project.projectId, cleaned, makeDefault);
      } else {
        for (let i = 0; i < cleaned.length; i++) {
          await onAddFolder(project.projectId, cleaned[i]!, i === 0 && makeDefault);
        }
      }
      setBrowserOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : uiText("添加目录失败"));
    } finally {
      setBusy(false);
    }
  };

  const handleAddFolderPath = (folderPath: string, makeDefault = false) =>
    handleAddFolderPaths([folderPath], makeDefault);

  const handleSetManageDefault = async (folderId: string) => {
    if (!project || busy) return;
    setBusy(true);
    setError("");
    try {
      await onUpdateProject(project.projectId, { defaultFolderId: folderId });
    } catch (err) {
      setError(err instanceof Error ? err.message : uiText("设置默认主目录失败"));
    } finally {
      setBusy(false);
    }
  };

  const orderedProjectFolders = useMemo(() => {
    if (!project) return [];
    const primary = project.folders.find((f) => f.folderId === project.defaultFolderId);
    return primary ? [primary, ...project.folders.filter((f) => f.folderId !== primary.folderId)] : project.folders;
  }, [project]);

  const handleNativePick = async () => {
    setError("");
    setBusy(true);
    try {
      const res = await pickNativeDirectory();
      if (!res.supported) {
        setNativeSupported(false);
        setBrowserOpen(true);
        if (!browserData) {
          void loadDirectory(undefined);
        }
        return;
      }
      const picked = res.paths?.length ? res.paths : res.path ? [res.path] : [];
      if (!res.cancelled && picked.length > 0) {
        await handleAddFolderPaths(picked);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : uiText("调用系统目录选择框失败"));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveCreate = async () => {
    if (draftFolders.length === 0) {
      setError(uiText("请至少添加一个本地目录。"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      await onCreateProject({
        name: projectName.trim() || undefined,
        folders: draftFolders.map((f) => f.path),
        defaultFolderPath: draftDefaultPath || draftFolders[0]!.path
      });
      dialogRef.current?.close();
    } catch (err) {
      setError(err instanceof Error ? err.message : uiText("创建项目失败"));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveRename = async () => {
    if (!project) return;
    const trimmed = projectName.trim();
    if (!trimmed) {
      setError(uiText("项目名称不能为空。"));
      return;
    }
    if (trimmed === project.name) return;
    setBusy(true);
    setError("");
    try {
      await onUpdateProject(project.projectId, { name: trimmed });
    } catch (err) {
      setError(err instanceof Error ? err.message : uiText("保存项目名称失败"));
    } finally {
      setBusy(false);
    }
  };

  const isOutsideDialog = (e: PointerEvent): boolean => {
    const dialog = dialogRef.current;
    if (!dialog) return false;
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };

  const handleClose = () => {
    if (dialogRef.current) {
      dialogRef.current.returnValue = "";
    }
    onClose();
  };

  return (
    <dialog
      ref={dialogRef}
      class="modal-dialog project-modal"
      aria-labelledby="project-modal-title"
      {...({ closedby: "any" } as Record<string, string>)}
      onPointerDown={(e) => {
        pressedOutsideRef.current = isOutsideDialog(e);
      }}
      onPointerUp={(e) => {
        if (pressedOutsideRef.current && isOutsideDialog(e)) {
          dialogRef.current?.close();
        }
        pressedOutsideRef.current = false;
      }}
      onClose={handleClose}
    >
      <div class="modal-inner">
        <div class="modal-header">
          <div>
            <h1 id="project-modal-title" class="modal-title">
              {mode === "create" ? uiText("新增项目") : uiText("管理项目 · {0}", project?.name || "")}
            </h1>
            <p class="modal-subtitle">{uiText("一个项目可包含多个本地目录；默认主目录用作 Pi 启动的 ")}<code>cwd</code>{uiText("，其余目录会作为协同上下文提供给 Pi 并在工作台预览。")}</p>
          </div>
          <button
            type="button"
            class="btn-ghost btn-icon-xs"
            onClick={() => dialogRef.current?.close()}
            aria-label={uiText("关闭弹窗")}
          >
            <CloseIcon />
          </button>
        </div>

        <div class="modal-section">
          <label class="field-label" for="project-name-input">{uiText("项目名称")}</label>
          <div class="modal-input-row">
            <div class="modal-field-box">
              <input
                id="project-name-input"
                type="text"
                class="clean-input modal-text-input"
                placeholder={uiText("例如：my-fullstack-app（默认取主目录名称）")}
                value={projectName}
                onInput={(e) => setProjectName((e.target as HTMLInputElement).value)}
              />
            </div>
            {mode === "manage" && project && projectName.trim() !== project.name ? (
              <button
                type="button"
                class="btn-secondary"
                disabled={busy}
                onClick={() => void handleSaveRename()}
              >{uiText("保存名称")}</button>
            ) : null}
          </div>
        </div>

        <div class="modal-section">
          <div class="modal-section-head">
            <span class="field-label">{uiText("关联目录 (")}{mode === "create" ? draftFolders.length : project?.folders.length ?? 0})
            </span>
            <div class="modal-picker-actions">
              {nativePickerAvailable ? (
                <button
                  type="button"
                  class="btn-secondary"
                  disabled={busy}
                  onClick={() => void handleNativePick()}
                  data-tooltip={
                    fileManager === "finder"
                      ? uiText("支持按住 ⌘ 或 Shift 一次选择多个目录")
                      : fileManager === "file-manager"
                        ? uiText("支持一次选择多个目录")
                        : undefined
                  }
                >
                  <FolderPlusIcon size={14} />
                  <span>{chooseFolderLabel(fileManager)}</span>
                </button>
              ) : null}
              <button
                type="button"
                class="btn-secondary"
                onClick={() => {
                  const next = !browserOpen;
                  setBrowserOpen(next);
                  if (next && !browserData) {
                    void loadDirectory(undefined);
                  }
                }}
              >
                <FolderIcon size={14} />
                <span>{browserOpen ? uiText("收起目录浏览器") : uiText("浏览 / 输入路径")}</span>
              </button>
            </div>
          </div>

          {mode === "create" ? (
            <div class="modal-folder-list">
              {draftFolders.length === 0 ? (
                <div class="modal-empty-box">{uiText("尚未选择目录，请在下方目录浏览器中点击「加入项目」或粘贴路径。")}</div>
              ) : (
                draftFolders.map((f) => {
                  const isDefault = (draftDefaultPath || draftFolders[0]?.path) === f.path;
                  return (
                    <div key={f.path} class={`modal-folder-item ${isDefault ? "is-default" : ""}`}>
                      <div class="modal-folder-info">
                        <div class="modal-folder-title-line">
                          <span class="modal-folder-name">{f.name}</span>
                          {isDefault ? <span class="primary-badge">{uiText("默认主目录")}</span> : null}
                        </div>
                        <div class="modal-folder-path">{f.path}</div>
                      </div>
                      <div class="modal-folder-btns">
                        {!isDefault ? (
                          <button
                            type="button"
                            class="btn-ghost-sm"
                            onClick={() => handleSetDraftDefault(f.path)}
                          >
                            <StarIcon size={12} />{uiText(" 设为默认")}</button>
                        ) : null}
                        <button
                          type="button"
                          class="btn-ghost-sm danger"
                          onClick={() => {
                            setDraftFolders((prev) => {
                              const next = prev.filter((x) => x.path !== f.path);
                              if (draftDefaultPath === f.path) {
                                setDraftDefaultPath(next[0]?.path || "");
                              }
                              return next;
                            });
                          }}
                          aria-label={uiText("移除 {0}", f.name)}
                        >
                          <TrashIcon size={13} />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          ) : project ? (
            <div class="modal-folder-list">
              {orderedProjectFolders.map((f) => {
                const isDefault = project.defaultFolderId === f.folderId;
                return (
                  <div key={f.folderId} class={`modal-folder-item ${isDefault ? "is-default" : ""}`}>
                    <div class="modal-folder-info">
                      <div class="modal-folder-title-line">
                        <span class="modal-folder-name">{f.name}</span>
                        {isDefault ? <span class="primary-badge">{uiText("默认主目录")}</span> : null}
                        {f.trustNotice?.hasProtectedResources && f.trustNotice.status === "untrusted_skipped" ? (
                          <span class="warn-mini-badge">{uiText("未保存项目信任")}</span>
                        ) : null}
                      </div>
                      <div class="modal-folder-path">{f.path}</div>
                    </div>
                    <div class="modal-folder-btns">
                      {!isDefault ? (
                        <button
                          type="button"
                          class="btn-ghost-sm"
                          disabled={busy}
                          onClick={() => void handleSetManageDefault(f.folderId)}
                        >
                          <StarIcon size={12} />{uiText(" 设为默认")}</button>
                      ) : null}
                      <button
                        type="button"
                        class="btn-ghost-sm danger"
                        disabled={busy || project.folders.length <= 1}
                        aria-label={uiText("移除 {0}", f.name)}
                        data-tooltip={project.folders.length <= 1 ? uiText("至少保留一个目录") : uiText("从项目中移除 {0}", f.name)}
                        onClick={async () => {
                          setBusy(true);
                          setError("");
                          try {
                            await onRemoveFolder(project.projectId, f.folderId);
                          } catch (err) {
                            setError(err instanceof Error ? err.message : uiText("移除目录失败"));
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        <TrashIcon size={13} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>

        {browserOpen ? (
          <div class="dir-browser">
            <div class="dir-path-bar">
              <div class="modal-field-box dir-path-box">
                <input
                  type="text"
                  class="clean-input modal-text-input mono"
                  placeholder={uiText("输入本地目录路径（支持 ~/...）后回车")}
                  aria-label={uiText("本地目录路径")}
                  value={pathInput}
                  onInput={(e) => setPathInput((e.target as HTMLInputElement).value)}
                  onKeyDown={(e) => {
                    if (e.isComposing || e.keyCode === 229) return;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void loadDirectory(pathInput);
                    }
                  }}
                />
              </div>
              <button
                type="button"
                class="btn-secondary"
                disabled={browserLoading}
                onClick={() => void loadDirectory(pathInput)}
              >{uiText("前往")}</button>
              {browserData?.parentPath ? (
                <button
                  type="button"
                  class="btn-secondary"
                  disabled={browserLoading}
                  onClick={() => void loadDirectory(browserData.parentPath!)}
                >{uiText("上一级")}</button>
              ) : null}
              <button
                type="button"
                class="btn-primary dir-add-current-btn"
                disabled={browserLoading || !browserData}
                onClick={() => browserData && void handleAddFolderPath(browserData.currentPath)}
              >
                <PlusIcon size={13} />
                <span>{uiText("添加当前目录")}</span>
              </button>
            </div>

            {browserData?.quickRoots.length ? (
              <div class="dir-quick-roots">
                {browserData.quickRoots.map((q) => (
                  <button
                    key={q.path}
                    type="button"
                    class={`dir-quick-chip ${browserData.currentPath === q.path ? "active" : ""}`}
                    onClick={() => void loadDirectory(q.path)}
                  >
                    {uiText(q.name)}
                  </button>
                ))}
              </div>
            ) : null}

            <div class="dir-list">
              {browserLoading ? (
                <div class="dir-empty">{uiText("正在读取目录…")}</div>
              ) : !browserData || browserData.directories.length === 0 ? (
                <div class="dir-empty">{uiText("当前目录下无可见子文件夹，可直接点击上方「添加当前目录」。")}</div>
              ) : (
                browserData.directories.map((dir) => {
                  const alreadyAdded =
                    mode === "create"
                      ? draftFolders.some((f) => f.path === dir.path)
                      : Boolean(project?.folders.some((f) => f.path === dir.path));
                  return (
                    <div key={dir.path} class="dir-entry-row">
                      <button
                        type="button"
                        class="dir-entry-enter"
                        onClick={() => void loadDirectory(dir.path)}
                        data-tooltip={uiText("进入 {0}", dir.path)}
                      >
                        <FolderIcon size={14} />
                        <span class="dir-entry-name">{dir.name}</span>
                        {dir.isGitRepo ? (
                          <span class="dir-git-tag">
                            <GitBranchIcon size={11} /> Git
                          </span>
                        ) : null}
                      </button>
                      <button
                        type="button"
                        class="btn-ghost-sm"
                        disabled={alreadyAdded || busy}
                        onClick={() => void handleAddFolderPath(dir.path)}
                      >
                        {alreadyAdded ? (
                          <>
                            <CheckIcon size={12} />{uiText(" 已添加")}</>
                        ) : (
                          <>
                            <PlusIcon size={12} />{uiText(" 添加")}</>
                        )}
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        ) : null}

        {error ? <div class="turn-error-box">{error}</div> : null}

        <div class="modal-footer">
          {mode === "manage" && project ? (
            <div class="modal-danger-zone">
              {confirmDelete ? (
                <button
                  type="button"
                  class="btn-danger"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      await onDeleteProject(project.projectId);
                      dialogRef.current?.close();
                    } catch (err) {
                      setError(err instanceof Error ? err.message : uiText("移除项目失败"));
                      setConfirmDelete(false);
                    } finally {
                      setBusy(false);
                    }
                  }}
                >{uiText("确认从 Pi Studio 移除（不删本地文件）")}</button>
              ) : (
                <button
                  type="button"
                  class="btn-ghost-sm danger"
                  onClick={() => setConfirmDelete(true)}
                >
                  <TrashIcon size={13} />{uiText(" 从列表中移除项目")}</button>
              )}
            </div>
          ) : (
            <div />
          )}

          <div class="modal-footer-right">
            <button type="button" class="btn-secondary" onClick={() => dialogRef.current?.close()}>
              {mode === "create" ? uiText("取消") : uiText("完成")}
            </button>
            {mode === "create" ? (
              <button
                type="button"
                class="btn-primary"
                disabled={busy || draftFolders.length === 0}
                onClick={() => void handleSaveCreate()}
              >
                {busy ? uiText("创建中…") : uiText("创建项目")}
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </dialog>
  );
}
