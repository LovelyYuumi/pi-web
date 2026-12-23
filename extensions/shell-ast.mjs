/**
 * Structural POSIX sh/bash and PowerShell lexer + pipeline/command splitter
 * for deterministic Tier-1 risk assessment in `permission-guard.mjs`.
 *
 * Splits compound commands (`&&`, `||`, `;`, `|`, `|&`, `&`, newlines),
 * unwraps command wrappers (`env`, `nohup`, `timeout`, `command`, `xargs`, `find -exec`,
 * `sh -c`, `bash -lc`, `pwsh -Command`), extracts subshells (`$(...)`, backticks,
 * `<(...)`, `>(...)`, `( ... )`), and inspects all write redirections & targets.
 */

const MAX_PARSE_DEPTH = 6;
const MAX_SUBCOMMANDS = 128;

const COMMAND_WRAPPERS_NO_ARG = new Set([
  "command",
  "builtin",
  "nohup",
  "time",
  "exec"
]);

const SHELL_INTERPRETERS = new Set([
  "sh",
  "bash",
  "zsh",
  "dash",
  "ksh",
  "ash",
  "fish",
  "pwsh",
  "powershell",
  "powershell.exe"
]);

const SCRIPT_RUNTIMES = new Set([
  "sh",
  "bash",
  "zsh",
  "dash",
  "ksh",
  "ash",
  "fish",
  "pwsh",
  "powershell",
  "powershell.exe",
  "python",
  "python3",
  "python2",
  "node",
  "perl",
  "ruby",
  "php"
]);

const HARD_SYSTEM_COMMANDS = new Set([
  "sudo",
  "doas",
  "su",
  "chmod",
  "chown",
  "chgrp",
  "fdisk",
  "parted",
  "killall",
  "pkill",
  "shutdown",
  "reboot",
  "halt",
  "poweroff",
  "launchctl",
  "systemctl",
  "diskutil",
  "format"
]);

const DELETE_COMMANDS = new Set([
  "rm",
  "unlink",
  "rmdir",
  "remove-item",
  "ri",
  "del",
  "erase"
]);

const POWERSHELL_WRITE_CMDLETS = new Set([
  "out-file",
  "set-content",
  "sc",
  "add-content",
  "ac",
  "tee-object"
]);

const HARD_SENSITIVE_PATH_RE =
  /(?:^|[\\/\s=:"'])(?:~\/\.ssh|~\/\.aws|~\/\.gnupg|~\/\.pi\/agent\/(?:auth|mcp-auth)\.json|\/etc\/|\/usr\/|\/var\/|\/System\/|\/Library\/LaunchDaemons\/|\/boot\/|C:\\Windows\\)/i;

const ENV_ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;

function baseExecutableName(raw) {
  if (!raw || typeof raw !== "string") return "";
  const cleaned = raw.replace(/\\/g, "/");
  const idx = cleaned.lastIndexOf("/");
  return (idx >= 0 ? cleaned.slice(idx + 1) : cleaned).toLowerCase();
}

function unquoteToken(raw) {
  if (typeof raw !== "string" || !raw) return "";
  // Preserve literal backslashes in Windows drive (`C:\...`) and UNC (`\\server\...`) paths
  // instead of stripping them as POSIX escape characters.
  const isWindowsPath = /^["']?(?:[A-Za-z]:\\|\\\\)/.test(raw);
  let out = "";
  let i = 0;
  let quote = null;
  while (i < raw.length) {
    const ch = raw[i];
    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        out += ch;
      }
      i++;
      continue;
    }
    if (quote === '"') {
      if (
        ch === "\\" &&
        i + 1 < raw.length &&
        (isWindowsPath ? raw[i + 1] === '"' : ['"', "\\", "$", "`", "\n"].includes(raw[i + 1]))
      ) {
        if (raw[i + 1] !== "\n") out += raw[i + 1];
        i += 2;
        continue;
      }
      if (ch === '"') {
        quote = null;
      } else {
        out += ch;
      }
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      i++;
      continue;
    }
    if (!isWindowsPath && ch === "\\" && i + 1 < raw.length) {
      if (raw[i + 1] !== "\n") out += raw[i + 1];
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/**
 * Extracts embedded `$(...)`, `` `...` ``, `<(...)`, and `>(...)` shell bodies
 * outside single quotes so nested commands are always inspected.
 */
function extractEmbeddedSubstitutions(src) {
  const out = [];
  let i = 0;
  let inSingle = false;
  let inDouble = false;

  while (i < src.length && out.length < MAX_SUBCOMMANDS) {
    const ch = src[i];
    if (inSingle) {
      if (ch === "'") inSingle = false;
      i++;
      continue;
    }
    if (ch === "\\" && i + 1 < src.length) {
      i += 2;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = true;
      i++;
      continue;
    }
    if (ch === '"') {
      inDouble = !inDouble;
      i++;
      continue;
    }
    if (!inDouble && ch === "#" && (i === 0 || /\s/.test(src[i - 1]))) {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (
      (ch === "$" && src[i + 1] === "(" && src[i + 2] !== "(") ||
      (!inDouble && (ch === "<" || ch === ">") && src[i + 1] === "(")
    ) {
      const start = i + 2;
      let depth = 1;
      let j = start;
      let qSingle = false;
      let qDouble = false;
      while (j < src.length && depth > 0) {
        const c = src[j];
        if (qSingle) {
          if (c === "'") qSingle = false;
          j++;
          continue;
        }
        if (c === "\\" && j + 1 < src.length) {
          j += 2;
          continue;
        }
        if (c === "'" && !qDouble) {
          qSingle = true;
          j++;
          continue;
        }
        if (c === '"') {
          qDouble = !qDouble;
          j++;
          continue;
        }
        if (!qDouble) {
          if (c === "(") depth++;
          else if (c === ")") depth--;
        }
        j++;
      }
      if (depth === 0) {
        const body = src.slice(start, j - 1).trim();
        if (body) out.push(body);
        i = j;
        continue;
      }
      // Unbalanced substitution: still record trailing content conservatively
      const rest = src.slice(start).trim();
      if (rest) out.push(rest);
      break;
    }
    if (ch === "`") {
      const start = i + 1;
      let j = start;
      while (j < src.length) {
        if (src[j] === "\\" && j + 1 < src.length) {
          j += 2;
          continue;
        }
        if (src[j] === "`") break;
        j++;
      }
      const body = src.slice(start, j).trim();
      if (body) out.push(body);
      i = j < src.length ? j + 1 : src.length;
      continue;
    }
    i++;
  }
  return out;
}

/**
 * Strips heredoc bodies from line-oriented shell scripts so arbitrary data inside
 * `cat << 'EOF' ... EOF` does not get mistaken for shell statements, while preserving
 * embedded substitutions from unquoted heredocs.
 */
function preprocessHeredocs(raw) {
  if (!raw.includes("<<")) return { cleaned: raw, embeddedFromHeredocs: [] };
  const lines = raw.split(/\r?\n/);
  const cleanedLines = [];
  const embeddedFromHeredocs = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    cleanedLines.push(line);
    // Match `<<` or `<<-` (not `<<<` here-string)
    const heredocRe = /(?:^|[^<])<<(-?)\s*(?:'([^']+)'|"([^"]+)"|\\?([A-Za-z_][A-Za-z0-9_-]*))/g;
    const markers = [];
    let m;
    while ((m = heredocRe.exec(line))) {
      const stripTabs = m[1] === "-";
      const quoted = Boolean(m[2] || m[3] || m[0].includes("\\"));
      const delimiter = m[2] || m[3] || m[4];
      if (delimiter) markers.push({ delimiter, quoted, stripTabs });
    }
    for (const marker of markers) {
      const bodyLines = [];
      while (i + 1 < lines.length) {
        i++;
        const candidate = marker.stripTabs ? lines[i].replace(/^\t+/, "") : lines[i];
        if (candidate === marker.delimiter) break;
        bodyLines.push(lines[i]);
      }
      if (!marker.quoted && bodyLines.length > 0) {
        embeddedFromHeredocs.push(...extractEmbeddedSubstitutions(bodyLines.join("\n")));
      }
    }
  }

  return { cleaned: cleanedLines.join("\n"), embeddedFromHeredocs };
}

/**
 * Tokenizes a shell command string into words and operators (`&&`, `||`, `;`, `|`, `|&`, `&`, `\n`,
 * redirections `>`, `>>`, `>|`, `&>`, `&>>`, `<>`, `1>`, `2>`, etc.).
 */
export function tokenizeShell(raw) {
  const tokens = [];
  let i = 0;
  const len = raw.length;

  const isSpace = (ch) => ch === " " || ch === "\t" || ch === "\r";

  while (i < len) {
    const ch = raw[i];
    if (isSpace(ch)) {
      i++;
      continue;
    }
    if (ch === "\\" && raw[i + 1] === "\n") {
      i += 2;
      continue;
    }
    if (ch === "#") {
      while (i < len && raw[i] !== "\n") i++;
      continue;
    }
    if (ch === "\n") {
      tokens.push({ type: "op", value: "\n" });
      i++;
      continue;
    }
    if (ch === ";") {
      tokens.push({ type: "op", value: ";" });
      i++;
      continue;
    }
    if (ch === "&" && raw[i + 1] === "&") {
      tokens.push({ type: "op", value: "&&" });
      i += 2;
      continue;
    }
    if (ch === "|" && raw[i + 1] === "|") {
      tokens.push({ type: "op", value: "||" });
      i += 2;
      continue;
    }
    if (ch === "|" && raw[i + 1] === "&") {
      tokens.push({ type: "op", value: "|&" });
      i += 2;
      continue;
    }
    if (ch === "|") {
      tokens.push({ type: "op", value: "|" });
      i++;
      continue;
    }
    if (ch === "&" && raw[i + 1] === ">") {
      const op = raw[i + 2] === ">" ? "&>>" : "&>";
      tokens.push({ type: "redir", value: op });
      i += op.length;
      continue;
    }
    if (ch === "&") {
      tokens.push({ type: "op", value: "&" });
      i++;
      continue;
    }
    if (ch === "(" || ch === ")") {
      tokens.push({ type: "op", value: ch });
      i++;
      continue;
    }
    // Redirection with optional leading fd digit (e.g. 1>, 2>>, <>)
    if (
      (ch === ">" || (ch === "<" && raw[i + 1] === ">")) ||
      (/^[0-9]$/.test(ch) && (raw[i + 1] === ">" || (raw[i + 1] === "<" && raw[i + 2] === ">")))
    ) {
      let start = i;
      if (/^[0-9]$/.test(ch)) i++;
      if (raw[i] === "<" && raw[i + 1] === ">") {
        i += 2;
        tokens.push({ type: "redir", value: raw.slice(start, i) });
        continue;
      }
      if (raw[i] === ">") {
        i++;
        if (raw[i] === ">" || raw[i] === "|" || raw[i] === "&") i++;
        tokens.push({ type: "redir", value: raw.slice(start, i) });
        continue;
      }
    }
    // Ignore input-only redirections `<`, `<<`, `<<<`
    if (ch === "<") {
      let start = i;
      i++;
      if (raw[i] === "<") {
        i++;
        if (raw[i] === "<" || raw[i] === "-") i++;
      } else if (raw[i] === "&") {
        i++;
      }
      tokens.push({ type: "inredir", value: raw.slice(start, i) });
      continue;
    }

    // Read a shell word (respecting single/double quotes, escapes, and $(...) / `...`)
    let start = i;
    let quote = null;
    while (i < len) {
      const c = raw[i];
      if (quote === "'") {
        if (c === "'") quote = null;
        i++;
        continue;
      }
      if (quote === '"') {
        if (c === "\\" && i + 1 < len) {
          i += 2;
          continue;
        }
        if (c === '"') quote = null;
        i++;
        continue;
      }
      if (c === "\\" && i + 1 < len) {
        i += 2;
        continue;
      }
      if (c === "'" || c === '"') {
        quote = c;
        i++;
        continue;
      }
      if ((c === "$" || c === "<" || c === ">") && raw[i + 1] === "(") {
        i += 2;
        let depth = 1;
        let qs = false;
        let qd = false;
        while (i < len && depth > 0) {
          const sc = raw[i];
          if (qs) {
            if (sc === "'") qs = false;
            i++;
            continue;
          }
          if (sc === "\\" && i + 1 < len) {
            i += 2;
            continue;
          }
          if (sc === "'" && !qd) {
            qs = true;
            i++;
            continue;
          }
          if (sc === '"') {
            qd = !qd;
            i++;
            continue;
          }
          if (!qd) {
            if (sc === "(") depth++;
            else if (sc === ")") depth--;
          }
          i++;
        }
        continue;
      }
      if (c === "`") {
        i++;
        while (i < len) {
          if (raw[i] === "\\" && i + 1 < len) {
            i += 2;
            continue;
          }
          if (raw[i] === "`") {
            i++;
            break;
          }
          i++;
        }
        continue;
      }
      if (
        isSpace(c) ||
        c === "\n" ||
        c === ";" ||
        c === "|" ||
        c === "&" ||
        c === ">" ||
        c === "<" ||
        c === "(" ||
        c === ")"
      ) {
        break;
      }
      i++;
    }
    const rawWord = raw.slice(start, i);
    if (rawWord) {
      tokens.push({
        type: "word",
        raw: rawWord,
        value: unquoteToken(rawWord),
        quoted: rawWord.startsWith("'") || rawWord.startsWith('"')
      });
    }
  }

  return tokens;
}

/**
 * Parses a shell command string into a flat list of pipelines (each pipeline is an array of commands)
 * plus recursively extracted commands from wrappers and substitutions.
 */
export function parseShellScript(rawCommand, depth = 0) {
  if (typeof rawCommand !== "string" || !rawCommand.trim() || depth > MAX_PARSE_DEPTH) {
    return { pipelines: [], commands: [], writeRedirects: [], dynamicEval: false };
  }

  const { cleaned, embeddedFromHeredocs } = preprocessHeredocs(rawCommand);
  const tokens = tokenizeShell(cleaned);
  const pipelines = [];
  let currentPipeline = [];
  let currentCmd = { envVars: [], words: [], rawWords: [], writeRedirects: [] };
  const allWriteRedirects = [];

  const flushCmd = () => {
    if (currentCmd.words.length > 0 || currentCmd.writeRedirects.length > 0 || currentCmd.envVars.length > 0) {
      currentPipeline.push(currentCmd);
    }
    currentCmd = { envVars: [], words: [], rawWords: [], writeRedirects: [] };
  };

  const flushPipeline = () => {
    flushCmd();
    if (currentPipeline.length > 0) {
      pipelines.push(currentPipeline);
      currentPipeline = [];
    }
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.type === "op") {
      if (tok.value === "|" || tok.value === "|&") {
        flushCmd();
      } else if (tok.value === "(" || tok.value === ")") {
        flushPipeline();
      } else {
        flushPipeline();
      }
      continue;
    }
    if (tok.type === "redir") {
      const next = tokens[i + 1];
      // Skip fd duplication like `2>&1` or `>&2`
      if (tok.value.endsWith("&") && next && next.type === "word" && /^[0-9-]+$/.test(next.value)) {
        i++;
        continue;
      }
      if (next && next.type === "word") {
        // Ignore `2>&1` when written as `2>` followed by `&1` or target `/dev/null`
        const target = next.value;
        if (target && target !== "/dev/null" && target !== "NUL" && !/^&[0-9-]+$/.test(target)) {
          currentCmd.writeRedirects.push(target);
          allWriteRedirects.push(target);
        }
        i++;
      }
      continue;
    }
    if (tok.type === "inredir") {
      // Skip the input file operand so it isn't mistaken for an argument
      if (tokens[i + 1]?.type === "word") i++;
      continue;
    }
    if (tok.type === "word") {
      // Ignore standalone `{` or `}` shell block delimiters
      if (currentCmd.words.length === 0 && (tok.value === "{" || tok.value === "}" || tok.value === "!")) {
        continue;
      }
      if (currentCmd.words.length === 0 && !tok.quoted && ENV_ASSIGN_RE.test(tok.value)) {
        currentCmd.envVars.push(tok.value);
        continue;
      }
      currentCmd.words.push(tok.value);
      currentCmd.rawWords.push(tok.raw);
    }
  }
  flushPipeline();

  const commands = [];
  let dynamicEval = false;

  const pushCommand = (words, rawWords, writeRedirects) => {
    if (commands.length >= MAX_SUBCOMMANDS) return;
    if (!words.length) return;
    // Unwrap transparent command prefixes (`env`, `nohup`, `command`, `timeout`, `nice`, etc.)
    let idx = 0;
    while (idx < words.length) {
      const exe = baseExecutableName(words[idx]);
      if (COMMAND_WRAPPERS_NO_ARG.has(exe)) {
        idx++;
        while (idx < words.length && words[idx].startsWith("-")) idx++;
        continue;
      }
      if (exe === "env") {
        idx++;
        while (idx < words.length) {
          const w = words[idx];
          if (w === "-u" || w === "--unset" || w === "-C" || w === "--chdir") {
            idx += 2;
            continue;
          }
          if (w.startsWith("-") || ENV_ASSIGN_RE.test(w)) {
            idx++;
            continue;
          }
          break;
        }
        continue;
      }
      if (exe === "timeout" || exe === "gtimeout") {
        idx++;
        while (idx < words.length && words[idx].startsWith("-")) {
          const w = words[idx];
          idx += (w === "-k" || w === "-s" || w === "--signal" || w === "--kill-after") ? 2 : 1;
        }
        // Skip duration positional argument
        if (idx < words.length) idx++;
        continue;
      }
      if (exe === "nice") {
        idx++;
        while (idx < words.length && words[idx].startsWith("-")) {
          idx += words[idx] === "-n" ? 2 : 1;
        }
        continue;
      }
      if (exe === "stdbuf") {
        idx++;
        while (idx < words.length && words[idx].startsWith("-")) {
          idx += /^-[ioe]$/.test(words[idx]) ? 2 : 1;
        }
        continue;
      }
      break;
    }

    const effectiveWords = words.slice(idx);
    const effectiveRaw = rawWords.slice(idx);
    if (!effectiveWords.length) return;
    const executable = baseExecutableName(effectiveWords[0]);
    const args = effectiveWords.slice(1);
    const cmdRecord = {
      executable,
      rawExecutable: effectiveWords[0],
      args,
      rawArgs: effectiveRaw.slice(1),
      writeRedirects
    };
    commands.push(cmdRecord);

    // Unwrap `eval`
    if (executable === "eval") {
      const joined = args.join(" ").trim();
      const hasVar = effectiveRaw.slice(1).some((r) => !r.startsWith("'") && /\$[A-Za-z_{]/.test(r));
      if (!joined || hasVar) {
        dynamicEval = true;
      } else {
        const sub = parseShellScript(joined, depth + 1);
        commands.push(...sub.commands);
        allWriteRedirects.push(...sub.writeRedirects);
        if (sub.dynamicEval) dynamicEval = true;
      }
      return;
    }

    // Unwrap nested shell invocation: `sh -c "..."`, `bash -lc "..."`, `pwsh -Command "..."`
    if (SHELL_INTERPRETERS.has(executable)) {
      for (let a = 0; a < args.length; a++) {
        const arg = args[a];
        const lower = arg.toLowerCase();
        if (lower === "-encodedcommand" || lower === "-enc" || lower === "-e") {
          if (executable.includes("pwsh") || executable.includes("powershell")) {
            dynamicEval = true;
            return;
          }
        }
        const isShellC =
          /^-[a-z]*c$/i.test(arg) ||
          lower === "-command" ||
          lower === "--command";
        if (isShellC && a + 1 < args.length) {
          const payload = args[a + 1];
          const rawPayload = effectiveRaw[a + 2] ?? "";
          const hasUnquotedVar = !rawPayload.startsWith("'") && /\$[A-Za-z_{]/.test(rawPayload);
          if (!payload || hasUnquotedVar) {
            dynamicEval = true;
          } else {
            const sub = parseShellScript(payload, depth + 1);
            commands.push(...sub.commands);
            allWriteRedirects.push(...sub.writeRedirects);
            if (sub.dynamicEval) dynamicEval = true;
          }
          break;
        }
      }
    }

    // Unwrap `xargs` wrapped command
    if (executable === "xargs") {
      let a = 0;
      while (a < args.length) {
        const w = args[a];
        if (w === "--") {
          a++;
          break;
        }
        if (/^-[nPLIdEes]$/.test(w) || /^--(?:max-args|max-procs|max-lines|replace|delimiter|eof|max-chars)$/.test(w)) {
          a += 2;
          continue;
        }
        if (w.startsWith("-")) {
          a++;
          continue;
        }
        break;
      }
      if (a < args.length) {
        pushCommand(args.slice(a), effectiveRaw.slice(1 + a), []);
      }
    }

    // Unwrap `find ... -exec <cmd> {} ;/+`
    if (executable === "find") {
      for (let a = 0; a < args.length; a++) {
        if (args[a] === "-exec" || args[a] === "-execdir" || args[a] === "-ok" || args[a] === "-okdir") {
          const inner = [];
          const innerRaw = [];
          let j = a + 1;
          while (j < args.length && args[j] !== ";" && args[j] !== "+") {
            inner.push(args[j]);
            innerRaw.push(effectiveRaw[1 + j] ?? args[j]);
            j++;
          }
          if (inner.length > 0) {
            pushCommand(inner, innerRaw, []);
          }
          a = j;
        }
      }
    }

    // Extract `tee` file targets as write redirects
    if (executable === "tee") {
      for (const a of args) {
        if (a && !a.startsWith("-") && a !== "/dev/null") {
          allWriteRedirects.push(a);
        }
      }
    }

    // Extract PowerShell write cmdlet targets (`Out-File`, `Set-Content`, `Add-Content`, `Tee-Object`)
    if (POWERSHELL_WRITE_CMDLETS.has(executable)) {
      for (let a = 0; a < args.length; a++) {
        const lower = args[a].toLowerCase();
        if (lower === "-filepath" || lower === "-path" || lower === "-literalpath") {
          if (args[a + 1]) allWriteRedirects.push(args[a + 1]);
          break;
        }
        if (!args[a].startsWith("-")) {
          allWriteRedirects.push(args[a]);
          break;
        }
      }
    }
  };

  for (const pipe of pipelines) {
    for (const cmd of pipe) {
      pushCommand(cmd.words, cmd.rawWords, cmd.writeRedirects);
    }
  }

  // Recursively parse embedded subshell substitutions `$(...)`, backticks, `<(...)`, `>(...)`, and unquoted heredocs
  const substitutions = [...extractEmbeddedSubstitutions(cleaned), ...embeddedFromHeredocs];
  for (const subSrc of substitutions) {
    const sub = parseShellScript(subSrc, depth + 1);
    pipelines.push(...sub.pipelines);
    commands.push(...sub.commands);
    allWriteRedirects.push(...sub.writeRedirects);
    if (sub.dynamicEval) dynamicEval = true;
  }

  return { pipelines, commands, writeRedirects: allWriteRedirects, dynamicEval };
}

function isRmForceOrRecursive(executable, args) {
  if (executable === "remove-item" || executable === "ri" || executable === "del" || executable === "erase") {
    return args.some((a) => /^-(?:recurse|r|force|f|s|q)$/i.test(a) || /^\/[sqf]$/i.test(a));
  }
  for (const arg of args) {
    if (arg === "--") break;
    if (arg === "--recursive" || arg === "--force") return true;
    if (arg.startsWith("-") && !arg.startsWith("--") && /[rRf]/.test(arg.slice(1))) return true;
  }
  return false;
}

function positionalArgs(args) {
  const out = [];
  let afterDoubleDash = false;
  for (const arg of args) {
    if (!afterDoubleDash && arg === "--") {
      afterDoubleDash = true;
      continue;
    }
    if (!afterDoubleDash && arg.startsWith("-")) continue;
    out.push(arg);
  }
  return out;
}

function isDangerousDeleteTarget(rawTarget, cwd, canonicalRoots, pathCheckers) {
  if (!rawTarget) return false;
  const trimmed = rawTarget.trim();
  if (
    trimmed === "/" ||
    trimmed === "/*" ||
    trimmed === "~" ||
    trimmed.startsWith("~/") ||
    trimmed === ".." ||
    trimmed.startsWith("../") ||
    trimmed.includes("/../") ||
    trimmed === "*" ||
    trimmed === "." ||
    trimmed === ".git" ||
    trimmed.startsWith(".git/") ||
    /^[A-Za-z]:[\\/]?$/.test(trimmed)
  ) {
    return true;
  }
  if (pathCheckers) {
    const check = pathCheckers.checkPathInsideRoots(pathCheckers.expandHomePath(trimmed), cwd, canonicalRoots);
    if (!check.inside || pathCheckers.isSensitiveFileTarget(check.resolvedTarget)) {
      return true;
    }
  }
  return false;
}

/**
 * Classifies a parsed shell command with structured Tier-1 deterministic rules.
 *
 * Returns `{ risky, hardRedline?, tier, reason?, ruleKey? }`:
 * - `hardRedline: true` means Tier-2 Auto Mode classifiers MUST NOT auto-allow it.
 * - `hardRedline: false` with `risky: true` means `ask-risky` prompts the user while
 *   `auto` mode may delegate to a Tier-2 classifier (falling back to user confirmation).
 */
export function assessShellCommand(rawCommand, cwd, canonicalRoots, pathCheckers) {
  const command = typeof rawCommand === "string" ? rawCommand : "";
  const normalized = command.trim().replace(/\s+/g, " ");
  if (!normalized) {
    return { risky: false, tier: "safe" };
  }

  const parsed = parseShellScript(command);
  let moderateRisk = null;

  const setModerate = (reason, ruleKey) => {
    if (!moderateRisk) {
      moderateRisk = { risky: true, hardRedline: false, tier: "grey", reason, ruleKey };
    }
  };

  // 1. Dynamic / obfuscated evaluation (`eval $var`, `sh -c "$var"`, `pwsh -EncodedCommand`)
  if (parsed.dynamicEval) {
    return {
      risky: true,
      hardRedline: true,
      tier: "hard-risky",
      reason: `检测到动态或混淆 Shell 执行（eval / -EncodedCommand / 动态脚本）：${normalized}`,
      ruleKey: "shell:dynamic-eval"
    };
  }

  // 2. Check pipelines for remote-script execution or decoded-payload-to-shell
  for (const pipe of parsed.pipelines) {
    if (pipe.length < 2) continue;
    const names = pipe.map((seg) => baseExecutableName(seg.words[0] ?? ""));
    for (let i = 0; i < names.length - 1; i++) {
      const producer = names[i];
      const consumer = names[i + 1];
      if ((producer === "curl" || producer === "wget" || producer === "invoke-webrequest" || producer === "iwr") &&
          SCRIPT_RUNTIMES.has(consumer)) {
        return {
          risky: true,
          hardRedline: true,
          tier: "hard-risky",
          reason: `检测到远程脚本管道执行：${normalized}`,
          ruleKey: "shell:remote-script"
        };
      }
      if ((producer === "base64" || producer === "xxd") && SCRIPT_RUNTIMES.has(consumer)) {
        return {
          risky: true,
          hardRedline: true,
          tier: "hard-risky",
          reason: `检测到编码内容管道直通解释器执行：${normalized}`,
          ruleKey: "shell:encoded-pipe"
        };
      }
    }
  }

  // 3. Inspect every extracted command segment (including wrappers, subshells, xargs, find -exec)
  for (const cmd of parsed.commands) {
    const exe = cmd.executable;
    const args = cmd.args;

    // 3a. System / privilege / disk / process control -> hard redline
    if (HARD_SYSTEM_COMMANDS.has(exe) || /^mkfs(?:\.\w+)?$/.test(exe)) {
      return {
        risky: true,
        hardRedline: true,
        tier: "hard-risky",
        reason: `包含系统权限、磁盘或进程控制命令：${normalized}`,
        ruleKey: "shell:system"
      };
    }
    if (exe === "dd" && args.some((a) => /^(?:if|of)=/i.test(a))) {
      return {
        risky: true,
        hardRedline: true,
        tier: "hard-risky",
        reason: `包含底层磁盘读写命令 dd：${normalized}`,
        ruleKey: "shell:system"
      };
    }

    // 3b. Destructive deletion (`rm`, `rmdir`, `unlink`, `Remove-Item`, `del`, `find -delete`)
    if (DELETE_COMMANDS.has(exe)) {
      const targets = positionalArgs(args);
      const forceOrRecurse = isRmForceOrRecursive(exe, args);
      const dangerousTarget = targets.some((t) => isDangerousDeleteTarget(t, cwd, canonicalRoots, pathCheckers));
      if (dangerousTarget) {
        return {
          risky: true,
          hardRedline: true,
          tier: "hard-risky",
          reason: `包含工作区外、根目录或敏感路径删除命令：${normalized}`,
          ruleKey: "shell:delete-critical"
        };
      }
      if (forceOrRecurse) {
        setModerate(`包含强制或递归删除命令：${normalized}`, "shell:delete");
      }
    }
    if (exe === "find" && args.includes("-delete")) {
      const roots = [];
      for (const a of args) {
        if (a.startsWith("-") || a === "(" || a === "!") break;
        roots.push(a);
      }
      const dangerous = roots.some((t) => isDangerousDeleteTarget(t, cwd, canonicalRoots, pathCheckers));
      if (dangerous) {
        return {
          risky: true,
          hardRedline: true,
          tier: "hard-risky",
          reason: `包含危险路径 find -delete 命令：${normalized}`,
          ruleKey: "shell:delete-critical"
        };
      }
      setModerate(`包含 find -delete 批量删除命令：${normalized}`, "shell:delete");
    }

    // 3c. High-impact Git commands
    if (exe === "git") {
      // Skip global git flags like `-C <dir>`, `-c k=v`, `--no-pager`
      let subIdx = 0;
      while (subIdx < args.length && args[subIdx].startsWith("-")) {
        const flag = args[subIdx];
        subIdx += (flag === "-C" || flag === "-c" || flag === "--git-dir" || flag === "--work-tree") ? 2 : 1;
      }
      const sub = (args[subIdx] ?? "").toLowerCase();
      const subArgs = args.slice(subIdx + 1);
      if (sub === "push") {
        const isForce = subArgs.some((a) =>
          a === "-f" || a === "--force" || a === "--force-with-lease" || a === "--mirror" || a === "--delete"
        );
        if (isForce) {
          return {
            risky: true,
            hardRedline: true,
            tier: "hard-risky",
            reason: `包含强制或删除式 Git 推送：${normalized}`,
            ruleKey: "shell:git-force-push"
          };
        }
        setModerate(`包含高影响 Git 推送命令：${normalized}`, "shell:git");
      } else if (sub === "filter-branch" || sub === "update-ref") {
        return {
          risky: true,
          hardRedline: true,
          tier: "hard-risky",
          reason: `包含改写 Git 历史或底层引用的命令：${normalized}`,
          ruleKey: "shell:git-history"
        };
      } else if (
        (sub === "reset" && subArgs.some((a) => a === "--hard")) ||
        (sub === "clean" && subArgs.some((a) => /^-[a-zA-Z]*f/.test(a) || a === "--force")) ||
        (sub === "checkout" && subArgs.includes("--")) ||
        sub === "restore" ||
        (sub === "branch" && subArgs.includes("-D")) ||
        sub === "rebase" ||
        (sub === "tag" && subArgs.includes("-d"))
      ) {
        setModerate(`包含高影响 Git 变更或推送命令：${normalized}`, "shell:git");
      }
    }

    // 3d. Package publishing / container cleanup
    if (
      ((exe === "npm" || exe === "pnpm" || exe === "yarn") &&
        (args[0] === "publish" || args[0] === "unpublish")) ||
      (exe === "cargo" && args[0] === "publish") ||
      (exe === "twine" && args[0] === "upload")
    ) {
      return {
        risky: true,
        hardRedline: true,
        tier: "hard-risky",
        reason: `包含对外包发布命令：${normalized}`,
        ruleKey: "shell:publish"
      };
    }
    if (
      exe === "docker" &&
      (args[0] === "rm" ||
        args[0] === "rmi" ||
        (args[0] === "system" && args[1] === "prune") ||
        (args[0] === "volume" && args[1] === "rm"))
    ) {
      setModerate(`包含容器或镜像清理命令：${normalized}`, "shell:publish-or-cleanup");
    }

    // 3e. Explicit access to system/credential paths in any argument
    for (const arg of args) {
      if (HARD_SENSITIVE_PATH_RE.test(arg)) {
        return {
          risky: true,
          hardRedline: true,
          tier: "hard-risky",
          reason: `访问或修改系统/凭据目录：${normalized}`,
          ruleKey: "shell:sensitive-path"
        };
      }
    }
  }

  // 4. Inspect every write redirection target (including `tee` & PowerShell write cmdlets)
  for (const rawTarget of parsed.writeRedirects) {
    if (!rawTarget) continue;
    if (/^(?:~\/|\/|\.\.\/)/.test(rawTarget) && !pathCheckers) {
      return {
        risky: true,
        hardRedline: true,
        tier: "hard-risky",
        reason: `检测到向工作区外或绝对路径重定向写入：${normalized}`,
        ruleKey: "shell:absolute-redirect"
      };
    }
    if (pathCheckers) {
      const check = pathCheckers.checkPathInsideRoots(pathCheckers.expandHomePath(rawTarget), cwd, canonicalRoots);
      if (!check.inside || pathCheckers.isSensitiveFileTarget(check.resolvedTarget)) {
        return {
          risky: true,
          hardRedline: true,
          tier: "hard-risky",
          reason: `重定向输出超出授权目录或命中敏感路径：${normalized}`,
          ruleKey: `shell:redirect:${check.resolvedTarget}`
        };
      }
    }
  }

  // Also check raw text for sensitive home/system paths (e.g. inside quoted args or env assignments)
  if (HARD_SENSITIVE_PATH_RE.test(normalized)) {
    return {
      risky: true,
      hardRedline: true,
      tier: "hard-risky",
      reason: `访问或修改系统/凭据目录：${normalized}`,
      ruleKey: "shell:sensitive-path"
    };
  }

  if (moderateRisk) {
    return moderateRisk;
  }

  return { risky: false, tier: "safe" };
}
