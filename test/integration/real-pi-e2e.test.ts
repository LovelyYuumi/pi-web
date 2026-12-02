import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startPiWebServer } from "../../src/daemon.js";
import { startMockOpenAiServer } from "../fixtures/mock-openai.mjs";

function runAsyncPi(args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs?: number }) {
  return new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn("pi", args, {
      cwd: opts.cwd,
      env: opts.env,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (d) => (stdout += d));
    child.stderr?.on("data", (d) => (stderr += d));
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`pi timed out after ${opts.timeoutMs ?? 15000}ms`));
    }, opts.timeoutMs ?? 15_000);
    child.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      resolve({ status: code, stdout, stderr });
    });
  });
}

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

describe("Real Pi 1.7.0 offline E2E via local mock OpenAI provider", () => {
  it("runs tool-call turn through real pi --mode rpc and resumes a CLI-created session without touching ~/.pi/agent", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-real-pi-"));
    const projDir = path.join(tmp, "sample-project");
    const agentDir = path.join(tmp, "agent");
    const sessionDir = path.join(tmp, "sessions");
    fs.mkdirSync(projDir, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(path.join(projDir, "hello.txt"), "HELLO_FROM_REAL_PI_WORKSPACE\n", "utf8");

    const mockProvider = await startMockOpenAiServer();
    cleanups.push(async () => {
      await mockProvider.close();
      fs.rmSync(tmp, { recursive: true, force: true });
    });

    fs.writeFileSync(
      path.join(agentDir, "models.json"),
      JSON.stringify({
        providers: {
          "local-mock": {
            baseUrl: mockProvider.baseUrl,
            apiKey: "mock-local-key",
            api: "openai-completions",
            models: [
              {
                id: "mock-gpt",
                name: "Mock GPT",
                reasoning: false,
                input: ["text"],
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
                contextWindow: 128000,
                maxTokens: 4096
              }
            ]
          }
        }
      }),
      "utf8"
    );

    fs.writeFileSync(
      path.join(agentDir, "settings.json"),
      JSON.stringify({
        defaultProvider: "local-mock",
        defaultModel: "mock-gpt"
      }),
      "utf8"
    );

    // 1. Create an authentic session using real Pi CLI (--print) and exit
    const env = {
      ...process.env,
      PI_CODING_AGENT_DIR: agentDir,
      PI_CODING_AGENT_SESSION_DIR: sessionDir,
      PI_OFFLINE: "1"
    };
    const cliRun = await runAsyncPi(
      [
        "--print",
        "--offline",
        "--no-extensions",
        "--no-mcp",
        "--agent-dir",
        agentDir,
        "--session-dir",
        sessionDir,
        "--model",
        "local-mock/mock-gpt",
        "First CLI turn"
      ],
      { cwd: projDir, env, timeoutMs: 15_000 }
    );
    expect(cliRun.status).toBe(0);
    expect(cliRun.stdout).toContain("Mock provider reply to: First CLI turn");

    const prevAgentDir = process.env.PI_CODING_AGENT_DIR;
    const prevSessionDir = process.env.PI_CODING_AGENT_SESSION_DIR;
    process.env.PI_CODING_AGENT_DIR = agentDir;
    process.env.PI_CODING_AGENT_SESSION_DIR = sessionDir;
    cleanups.push(() => {
      if (prevAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
      if (prevSessionDir === undefined) delete process.env.PI_CODING_AGENT_SESSION_DIR;
      else process.env.PI_CODING_AGENT_SESSION_DIR = prevSessionDir;
    });

    // 2. Start pi-web server driving real Pi 1.7.0
    const server = await startPiWebServer({
      preferredPort: 0,
      strictPort: true,
      agentDirOverride: agentDir,
      sessionDirOverride: sessionDir,
      offline: true,
      writeStateFiles: false,
      idleTimeoutMs: 0
    });
    cleanups.push(() => server.stop());

    expect(server.piVersion).toMatch(/^1\./);
    const project = server.runtimes.registerProject(projDir);

    // List existing CLI session and resume it
    const sessions = server.runtimes.listSessionsForProject(project.projectId);
    expect(sessions.length).toBe(1);
    const cliSession = sessions[0]!;

    const rt = await server.runtimes.resumeSession(project.projectId, cliSession.sessionId);
    expect(rt.getSnapshot().turns).toHaveLength(1);
    expect(rt.getSnapshot().turns[0]!.userMessage.text).toBe("First CLI turn");

    // 3. Continue conversation with a real tool call (`read` on hello.txt)
    await rt.sendPrompt({ message: "Please USE_READ_TOOL on hello.txt", clientRequestId: "real-tool-1" });
    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 15_000;
      const iv = setInterval(() => {
        const snap = rt.getSnapshot();
        if (!rt.isBusy && snap.turns.length >= 2 && snap.turns[1]!.status === "completed") {
          clearInterval(iv);
          resolve();
        } else if (Date.now() > deadline) {
          clearInterval(iv);
          reject(new Error(`Timeout waiting for real Pi tool turn: ${JSON.stringify(snap)}`));
        }
      }, 30);
    });

    const finalSnap = rt.getSnapshot();
    expect(finalSnap.turns).toHaveLength(2);
    expect(finalSnap.turns[1]!.toolCalls.length).toBeGreaterThanOrEqual(1);
    expect(finalSnap.turns[1]!.assistantText).toContain("HELLO_FROM_REAL_PI_WORKSPACE");

    // Verify Pi's native JSONL file recorded both CLI and pi-web turns
    const jsonlContent = fs.readFileSync(cliSession.filePath, "utf8");
    expect(jsonlContent).toContain("First CLI turn");
    expect(jsonlContent).toContain("USE_READ_TOOL");
    expect(jsonlContent).toContain("HELLO_FROM_REAL_PI_WORKSPACE");
  });
});
