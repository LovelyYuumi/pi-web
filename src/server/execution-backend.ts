import { spawnSync } from "node:child_process";

export type ExecutionBackendId = "host" | "docker" | "gondolin";

export interface PiSpawnSpec {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
}

export interface ExecutionBackendStatus {
  id: ExecutionBackendId;
  label: string;
  available: boolean;
  active: boolean;
  detail: string;
}

/**
 * Seam for host vs. future opt-in container/micro-VM sandboxes (Docker Sandboxes / Gondolin).
 * Default backend is `host` with zero virtualization requirements across macOS/Windows/Linux.
 */
export interface ExecutionBackend {
  readonly id: ExecutionBackendId;
  readonly label: string;
  isAvailable(): boolean;
  prepareSpawn(spec: PiSpawnSpec): PiSpawnSpec;
  describe(activeId: ExecutionBackendId): ExecutionBackendStatus;
}

export class HostExecutionBackend implements ExecutionBackend {
  readonly id: ExecutionBackendId = "host";
  readonly label = "Host (Native)";

  isAvailable(): boolean {
    return true;
  }

  prepareSpawn(spec: PiSpawnSpec): PiSpawnSpec {
    return spec;
  }

  describe(activeId: ExecutionBackendId): ExecutionBackendStatus {
    return {
      id: this.id,
      label: this.label,
      available: true,
      active: activeId === this.id,
      detail: "本地原生运行（零容器开销，配合 AST 护栏与 Hooks 门禁）"
    };
  }
}

export const defaultExecutionBackend: ExecutionBackend = new HostExecutionBackend();

function isCommandPresent(cmd: string): boolean {
  try {
    const res = spawnSync(cmd, ["--version"], {
      stdio: "ignore",
      timeout: 1500,
      windowsHide: true
    });
    return !res.error && res.status === 0;
  } catch {
    return false;
  }
}

/**
 * Probes host execution backend and optional future sandbox runtimes without requiring them.
 */
export function detectExecutionBackends(activeId: ExecutionBackendId = "host"): ExecutionBackendStatus[] {
  const dockerPresent = isCommandPresent("docker");
  const gondolinPresent = isCommandPresent("gondolin");
  return [
    defaultExecutionBackend.describe(activeId),
    {
      id: "docker",
      label: "Docker Sandbox (预留扩展口)",
      available: dockerPresent,
      active: activeId === "docker",
      detail: dockerPresent ? "已检测到本机 Docker，可供后续可选容器隔离模式接入" : "未检测到 Docker（默认主机模式无需 Docker）"
    },
    {
      id: "gondolin",
      label: "Gondolin Micro-VM (预留扩展口)",
      available: gondolinPresent,
      active: activeId === "gondolin",
      detail: gondolinPresent ? "已检测到 Gondolin，可供后续可选微虚拟机隔离模式接入" : "未检测到 Gondolin（默认主机模式无需虚拟化）"
    }
  ];
}
