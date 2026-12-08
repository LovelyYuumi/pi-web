import {
  ChevronRightIcon, DownloadIcon, FileTextIcon, FolderIcon, GitBranchIcon, GlobeIcon,
  ImageIcon, MonitorIcon, PanelRightIcon, ShieldIcon, SparklesIcon, TerminalIcon
} from "../components/Icons";
import { useLanguage } from "../lib/i18n";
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

function PaneBars() {
  return <span class="guide-pane-bars"><i /><i /><i /></span>;
}

function ChapterScene({ chapter, chinese }: { chapter: IllustratedChapter; chinese: boolean }) {
  switch (chapter) {
    case "quick-start":
      return <div class="guide-launch-scene">
        <div class="guide-scene-window guide-scene-workspace">
          <span class="guide-scene-cap"><PanelRightIcon size={15} /> Pi Studio</span>
          <div class="guide-scene-workspace-body">
            <span><FolderIcon size={19} /></span><PaneBars /><FileTextIcon size={24} />
          </div>
        </div>
        <div class="guide-scene-window guide-scene-terminal">
          <span class="guide-scene-cap"><TerminalIcon size={15} /> {chinese ? "终端" : "Terminal"}</span>
          <code><span>$</span> piw</code>
        </div>
      </div>;
    case "browser":
      return <div class="guide-target-scene">
        <div class="guide-scene-window guide-scene-browser">
          <span class="guide-scene-cap"><GlobeIcon size={15} /> Chrome / Edge</span>
          <div class="guide-target-tab">{chinese ? "浏览器标签页" : "Browser tab"}</div>
          <div class="guide-target-engines"><span>OpenCLI</span><span>Playwright</span></div>
        </div>
        <div class="guide-scene-window guide-scene-desktop">
          <span class="guide-scene-cap"><MonitorIcon size={15} /> Computer Use</span>
          <div class="guide-target-frame"><ShieldIcon size={23} /><span>{chinese ? "选定窗口" : "Selected window"}</span></div>
        </div>
      </div>;
    case "chats":
      return <div class="guide-scene-window guide-scene-chat">
        <span class="guide-scene-cap"><FolderIcon size={15} /> {chinese ? "项目" : "Project"}</span>
        <div class="guide-scene-chat-body">
          <div class="guide-chat-directory">
            <span><FolderIcon size={14} /> {chinese ? "项目目录" : "Project folder"}</span>
            <span><GitBranchIcon size={14} /> Worktree</span>
          </div>
          <div class="guide-chat-dialog">
            <span class="guide-chat-prompt">{chinese ? "读一下 README.md" : "Read README.md"}</span>
            <PaneBars />
            <span class="guide-chat-followup">{chinese ? "排队追问" : "Queued follow-up"}</span>
          </div>
        </div>
      </div>;
    case "workbench":
      return <div class="guide-scene-window guide-scene-diff">
        <span class="guide-scene-cap"><GitBranchIcon size={15} /> README.md</span>
        <div class="guide-diff-tabs">
          <span>{chinese ? "本轮审查" : "Turn review"}</span>
          <span>{chinese ? "Git 工作区" : "Git workspace"}</span>
        </div>
        <div class="guide-diff-lines">
          <code><span>−</span> npm start</code>
          <code><span>+</span> npm run dev</code>
        </div>
      </div>;
    case "images":
      return <div class="guide-scene-window guide-scene-image">
        <span class="guide-scene-cap"><SparklesIcon size={15} /> {chinese ? "生成结果" : "Generated image"}</span>
        <span class="guide-scene-photo"><img src={lakeArt} width="840" height="560" alt="" /></span>
        <span class="guide-scene-file"><ImageIcon size={15} /><code>lake.webp</code><DownloadIcon size={16} /></span>
      </div>;
    case "settings":
      return <div class="guide-scene-window guide-scene-config">
        <span class="guide-scene-cap"><ShieldIcon size={15} /> {chinese ? "配置范围" : "Configuration scope"}</span>
        <div class="guide-config-scopes">
          <span><strong>{chinese ? "全局" : "Global"}</strong><code>~/.pi</code></span>
          <span><strong>{chinese ? "当前项目" : "Current project"}</strong><code>.pi</code></span>
        </div>
        <span class="guide-config-command"><TerminalIcon size={15} /><code>piw doctor</code></span>
      </div>;
  }
}

export function GuideChapterArt({ chapter, onRepeat }: { chapter: IllustratedChapter; onRepeat: (href: string) => void }) {
  const chinese = useLanguage() === "zh-CN";
  return (
    <div class={`guide-chapter-art guide-chapter-art-${chapter}`}>
      <div class="guide-chapter-scene" aria-hidden="true"><ChapterScene chapter={chapter} chinese={chinese} /></div>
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
