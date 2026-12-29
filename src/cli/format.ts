export function shouldUseColor(): boolean {
  if (process.env.NO_COLOR !== undefined) return false;
  if (process.env.FORCE_COLOR !== undefined && process.env.FORCE_COLOR !== "0") return true;
  return Boolean(process.stdout.isTTY);
}

export function shouldUseTrueColor(): boolean {
  if (!shouldUseColor()) return false;
  if (process.env.FORCE_COLOR === "3") return true;
  const colorTerm = process.env.COLORTERM || "";
  if (/^(truecolor|24bit)$/i.test(colorTerm)) return true;
  if (process.env.WT_SESSION) return true;
  const termProgram = process.env.TERM_PROGRAM || "";
  return /^(iTerm\.app|WezTerm|ghostty|vscode|WarpTerminal|kitty|Hyper)$/i.test(termProgram);
}

const ANSI = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  teal: "\x1b[36m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
  gray: "\x1b[90m"
};

function paint(code: string, text: string): string {
  return shouldUseColor() ? `${code}${text}${ANSI.reset}` : text;
}

export const c = {
  bold: (s: string) => paint(ANSI.bold, s),
  dim: (s: string) => paint(ANSI.dim, s),
  brand: (s: string) => paint(ANSI.teal, s),
  ok: (s: string) => paint(ANSI.green, s),
  warn: (s: string) => paint(ANSI.yellow, s),
  err: (s: string) => paint(ANSI.red, s),
  muted: (s: string) => paint(ANSI.gray, s)
};

export function stripAnsi(input: string): string {
  return input.replace(/\x1b\[[0-9;]*m/g, "");
}

export function visualWidth(str: string): number {
  const plain = stripAnsi(str);
  let width = 0;
  for (const ch of plain) {
    const code = ch.codePointAt(0) ?? 0;
    // Rough CJK & fullwidth width calculation for clean terminal box alignment
    if (
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0xa4cf && code !== 0x303f) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe10 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      (code >= 0x1f300 && code <= 0x1faff)
    ) {
      width += 2;
    } else {
      width += 1;
    }
  }
  return width;
}

export function truncateVisualEnd(str: string, maxWidth: number): string {
  if (maxWidth <= 0) return "";
  if (visualWidth(str) <= maxWidth) return str;
  const plain = stripAnsi(str);
  if (maxWidth <= 2) return ".".repeat(maxWidth);
  let acc = "";
  let used = 0;
  for (const ch of plain) {
    const w = visualWidth(ch);
    if (used + w > maxWidth - 2) break;
    acc += ch;
    used += w;
  }
  return `${acc}..`;
}

export function padVisualEnd(str: string, target: number): string {
  const diff = Math.max(0, target - visualWidth(str));
  return `${str}${" ".repeat(diff)}`;
}

export interface CardRow {
  label: string;
  value: string;
}

export function renderCard(title: string, rows: CardRow[]): string {
  if (!process.stdout.isTTY) {
    const lines = [title];
    for (const r of rows) {
      lines.push(`  ${r.label}: ${stripAnsi(r.value)}`);
    }
    return `${lines.join("\n")}\n`;
  }

  const labelWidth = Math.max(...rows.map((r) => visualWidth(r.label)), 6);
  const formattedLines = rows.map(
    (r) => `${c.muted(padVisualEnd(r.label, labelWidth))}  ${r.value}`
  );
  const innerWidth = Math.min(
    88,
    Math.max(visualWidth(title) + 2, ...formattedLines.map((l) => visualWidth(l)))
  );

  const top = `${c.muted("╭─")} ${c.bold(title)} ${c.muted("─".repeat(Math.max(1, innerWidth - visualWidth(title) - 1)) + "╮")}`;
  const bottom = c.muted(`╰${"─".repeat(innerWidth + 2)}╯`);
  const body = formattedLines.map((line) => {
    const padded = padVisualEnd(line, innerWidth);
    return `${c.muted("│")} ${padded} ${c.muted("│")}`;
  });

  return `${[top, ...body, bottom].join("\n")}\n`;
}

export function renderBanner(version: string): string {
  return `${c.brand(c.bold("π Pi Studio"))} ${c.dim(`v${version}`)} ${c.muted("· Pi CLI 的本地浏览器工作台")}`;
}

export const cliUsage = {
  open: ["piw [目录]", "打开本机工作台并自动连接，默认使用当前目录"],
  setup: ["piw setup [--managed]", "检查或安装 Pi 和浏览器、桌面运行组件"],
  status: ["piw status [--json]", "查看服务版本、项目与运行中的会话"],
  doctor: ["piw doctor [--json] [--network]", "诊断本机环境，可选网络检查"],
  restart: ["piw restart [--force]", "重启服务，默认保护运行中的任务"],
  stop: ["piw stop [--force]", "停止本机服务，默认保护运行中的任务"],
  update: ["piw update [--check] [--yes]", "检查或安装官方 GitHub Release"]
} as const;
export type CliCommand = keyof typeof cliUsage;

const options: ReadonlyArray<{ flag: string; usage: string; hint: string; commands: readonly CliCommand[] }> = [
  { flag: "--app", usage: "--app", hint: "打开或唤起单界面桌面 App（Pi Studio.app）并切到该项目", commands: ["open"] },
  { flag: "--no-open", usage: "--no-open", hint: "在终端显示 60 秒内可点击的一次性连接链接", commands: ["open"] },
  { flag: "--port", usage: "--port <端口>", hint: "指定监听端口，0 表示由系统分配", commands: ["open", "restart"] },
  { flag: "--pi-bin", usage: "--pi-bin <路径>", hint: "指定 Pi 可执行文件", commands: ["open", "setup", "restart", "doctor"] },
  { flag: "--managed", usage: "--managed", hint: "优先使用托管的官方 Pi CLI", commands: ["open", "setup", "restart"] },
  { flag: "--agent-dir", usage: "--agent-dir <目录>", hint: "使用指定的 Pi 配置目录", commands: ["open", "setup", "restart", "doctor"] },
  { flag: "--session-dir", usage: "--session-dir <目录>", hint: "使用指定的 Pi 会话目录", commands: ["open", "restart"] },
  { flag: "--offline", usage: "--offline", hint: "以离线模式使用已安装的 Pi", commands: ["open", "restart", "setup"] },
  { flag: "--idle-timeout", usage: "--idle-timeout <分钟>", hint: "空闲进程回收时间，0 表示禁用", commands: ["open", "restart"] },
  { flag: "--foreground", usage: "--foreground", hint: "在前台运行服务，按 Ctrl+C 停止", commands: ["open"] },
  { flag: "--approve", usage: "--approve / --no-approve", hint: "覆盖 Pi 的项目信任选择", commands: ["open", "restart"] },
  { flag: "--force", usage: "--force", hint: "确认中断运行中的任务", commands: ["restart", "stop"] },
  { flag: "--check", usage: "--check", hint: "仅检查是否有更新", commands: ["update"] },
  { flag: "--yes", usage: "-y, --yes", hint: "跳过更新确认", commands: ["update"] },
  { flag: "--json", usage: "--json", hint: "输出可供脚本读取的 JSON", commands: ["status", "doctor"] },
  { flag: "--network", usage: "--network", hint: "在诊断中加入网络探测", commands: ["doctor"] }
];

export function validateCommandFlag(command: CliCommand, argument: string): void {
  const flag = argument === "-y" ? "--yes" : argument === "--no-approve" ? "--approve" : argument;
  const opt = options.find(item => item.flag === flag);
  if (opt && !opt.commands.includes(command)) throw new Error(`${argument} 适用于：${opt.commands.map(cmd => cliUsage[cmd][0]).join("、")}`);
}

export function renderHelp(version: string, topic?: CliCommand): string {
  const rows = (items: ReadonlyArray<readonly [string, string]>) =>
    items.map(([left, right]) => `  ${c.brand(padVisualEnd(left, 32))} ${right}`).join("\n");
  const visible = options.filter(option => !topic || option.commands.includes(topic));
  return [
    renderBanner(version), "", c.bold("用法"),
    rows(topic ? [cliUsage[topic]] : Object.values(cliUsage)),
    "", c.bold("选项"), rows(visible.map(option => [option.usage, option.hint] as const)),
    "", "  piw help <命令> · piw --help · piw --version", ""
  ].join("\n");
}
