export declare const TODO_STATUS_KEY: "pi-studio-todo";
export declare const TODO_STATE_CUSTOM_TYPE: "pi-studio-todo-steps";
export declare const TODO_SEED_EVENT: "pi-studio:todo-seed";
export declare const TODO_MAX_STEPS: 12;
export declare const TODO_STEP_STATUSES: readonly ["pending", "in_progress", "done", "blocked", "skipped"];

export type TodoStepStatus = (typeof TODO_STEP_STATUSES)[number];

export interface TodoStepItem {
  title: string;
  status: TodoStepStatus;
}

export interface TodoStepsState {
  title: string;
  steps: TodoStepItem[];
  revision: number;
  source: "tool" | "plan";
  updatedAt: number;
}

export declare function createEmptyTodoState(): TodoStepsState;
export declare function normalizeTodoSteps(rawSteps: unknown): TodoStepItem[];
export declare function summarizeTodoState(state?: Partial<TodoStepsState> | null): {
  total: number;
  done: number;
  completed: number;
  inProgress: number;
  blocked: number;
  skipped: number;
  allFinished: boolean;
  activeTitle: string;
};
export default function todoStepsExtension(pi: unknown): void;
