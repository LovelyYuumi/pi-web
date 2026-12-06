function shouldUseColor(): boolean {
  if (process.env.NO_COLOR !== undefined) return false;
  if (process.env.FORCE_COLOR !== undefined && process.env.FORCE_COLOR !== "0") return true;
  return Boolean(process.stdout.isTTY);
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

function stripAnsi(input: string): string {
  return input.replace(/\x1b\[[0-9;]*m/g, "");
}

function visualWidth(str: string): number {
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

function padVisualEnd(str: string, target: number): string {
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

export function renderHelp(version: string): string {
  const cmdRows: Array<[string, string]> = [
    ["piw [目录]", "打开指定项目目录（缺省为当前目录），复用或自动更新后台服务"],
    ["piw setup [--managed]", "检测 Pi CLI，缺失时（或传 --managed 时）安装官方发布包"],
    ["piw status", "查看本地服务状态、已打开项目与活跃会话"],
    ["piw doctor [--json]", "诊断 Node、Pi CLI、PTY、服务指纹、配置与工具链环境"],
    ["piw restart [--force]", "重启本地后台服务以应用最新版本或配置"],
    ["piw stop [--force]", "停止本地后台服务（若有运行中任务会提示确认）"],
    ["piw update [--check]", "检查或安装 Pi Studio 的最新 GitHub Release"]
  ];

  const optRows: Array<[string, string]> = [
    ["--no-open", "仅打印访问地址与 60s 一次性配对码，不自动打开浏览器"],
    ["--port <端口号>", "指定首选端口（默认 4721；显式指定时不做端口回退）"],
    ["--pi-bin <路径>", "显式指定 Pi 可执行文件路径（默认查找 PATH 和已托管的 Pi）"],
    ["--managed", "优先安装并切换到 Pi Studio 托管的官方 Pi CLI 发布包"],
    ["--idle-timeout <分钟>", "空闲 Pi 子进程回收时间，0 表示禁用（默认 15 分钟）"],
    ["--foreground", "在前台运行服务（便于调试，按 Ctrl+C 停止）"],
    ["--approve / --no-approve", "显式向 Pi 传递项目信任覆盖参数"],
    ["-y, --yes", "与 update 搭配使用，跳过更新确认"],
    ["--json / --network", "与 doctor 搭配使用，输出 JSON 报告或执行网络代理探测"],
    ["-h, --help", "显示此帮助信息"],
    ["-v, --version", "显示版本号"]
  ];

  const formatRows = (rows: Array<[string, string]>) =>
    rows
      .map(([left, right]) => `  ${c.brand(padVisualEnd(left, 26))} ${right}`)
      .join("\n");

  return [
    renderBanner(version),
    "",
    c.bold("用法"),
    formatRows(cmdRows),
    "",
    c.bold("选项"),
    formatRows(optRows),
    ""
  ].join("\n");
}
