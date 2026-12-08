import {
  ChevronRightIcon, FolderIcon, GlobeIcon, PanelRightIcon, SlidersIcon, TerminalIcon
} from "../components/Icons";
import { useLanguage } from "../lib/i18n";
import { GUIDE_TOPICS } from "./content";
import lakeArt from "./images/guide-lake-example.jpg";

export type IllustratedChapter = "quick-start" | "browser" | "chats" | "workbench" | "images" | "settings";

interface ChapterLink {
  entry: string;
  zh: string;
  en: string;
}

const links: Record<IllustratedChapter, ChapterLink[]> = {
  "quick-start": [
    { entry: "open", zh: "启动工作台", en: "Open workbench" },
    { entry: "model", zh: "连接模型", en: "Connect a model" },
    { entry: "ask", zh: "发第一个任务", en: "Send a task" }
  ],
  browser: [
    { entry: "opencli", zh: "沿用登录态", en: "Reuse sign-ins" },
    { entry: "playwright", zh: "选择标签页", en: "Select a tab" },
    { entry: "permissions", zh: "授权窗口", en: "Authorize a window" }
  ],
  chats: [
    { entry: "history", zh: "找回会话", en: "Find a chat" },
    { entry: "worktree", zh: "隔离工作目录", en: "Isolate a worktree" },
    { entry: "follow-ups", zh: "排队追问", en: "Queue a follow-up" }
  ],
  workbench: [
    { entry: "files", zh: "预览文件", en: "Preview a file" },
    { entry: "git", zh: "审查差异", en: "Review a diff" },
    { entry: "terminal", zh: "打开终端", en: "Open terminal" }
  ],
  images: [
    { entry: "model", zh: "选择生图模型", en: "Choose a model" },
    { entry: "generate", zh: "描述画面", en: "Describe an image" },
    { entry: "file", zh: "找到原件", en: "Find the original" }
  ],
  settings: [
    { entry: "scope", zh: "选配置范围", en: "Choose a scope" },
    { entry: "trust", zh: "检查项目规则", en: "Check project rules" },
    { entry: "service", zh: "诊断连接", en: "Diagnose a connection" }
  ]
};

const plateIcons = {
  "quick-start": TerminalIcon, browser: GlobeIcon, chats: FolderIcon,
  workbench: PanelRightIcon, settings: SlidersIcon
} as const;

/* A numbered plate, not a drawn window: the chapter's index ghosted behind its
 * mark, with the real generated-image sample for the images chapter. */
export function GuideChapterArt({ chapter, onRepeat }: { chapter: IllustratedChapter; onRepeat: (href: string) => void }) {
  const chinese = useLanguage() === "zh-CN";
  const number = String(GUIDE_TOPICS.indexOf(chapter) + 1).padStart(2, "0");
  const Icon = chapter === "images" ? undefined : plateIcons[chapter];
  return (
    <div class="guide-chapter-art">
      <div class="guide-chapter-plate" aria-hidden="true">
        {chapter === "images"
          ? <img class="guide-plate-photo" src={lakeArt} width="840" height="560" alt="" fetchpriority="high" />
          : <>
            <span class="guide-plate-num">{number}</span>
            <span class="guide-plate-icon">{Icon && <Icon size={28} />}</span>
          </>}
      </div>
      <ul class="guide-chapter-jumps" aria-label={chinese ? "直达操作步骤" : "Jump to instructions"}>
        {links[chapter].map(({ entry, zh, en }) => {
          const href = `#${chapter}/${entry}`;
          return <li key={entry}>
            <a href={href} onClick={event => {
              if (location.hash !== href || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault();
              onRepeat(href);
            }}>{chinese ? zh : en}<ChevronRightIcon size={13} /></a>
          </li>;
        })}
      </ul>
    </div>
  );
}