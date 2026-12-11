export const WELCOME_GUIDE_STORAGE_KEY = "pi-studio:welcome-guide:v1";

export type WelcomeGuideStepId = "theme" | "models" | "workbench" | "prompt";
export type WelcomeWizardStep = 1 | 2 | 3 | 4 | 5 | 6 | 7;
export type WelcomeConnectMethod = "magpie" | "oauth" | "apikey";

export interface WelcomeGuideState {
  completed: boolean;
  activeStep: WelcomeWizardStep;
  connectMethod?: WelcomeConnectMethod;
  steps: Partial<Record<WelcomeGuideStepId, boolean>>;
}

function getStorage(storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">): Pick<Storage, "getItem" | "setItem" | "removeItem"> | null {
  if (storage) return storage;
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function readWelcomeGuideState(
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">
): WelcomeGuideState {
  const store = getStorage(storage);
  if (!store) return { completed: false, activeStep: 1, steps: {} };
  try {
    const raw = store.getItem(WELCOME_GUIDE_STORAGE_KEY);
    if (!raw) return { completed: false, activeStep: 1, steps: {} };
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return { completed: false, activeStep: 1, steps: {} };
    const rawSteps = parsed.steps && typeof parsed.steps === "object" ? (parsed.steps as Record<string, unknown>) : {};
    const rawStep = parsed.activeStep;
    const activeStep: WelcomeWizardStep =
      rawStep === 2 ||
      rawStep === 3 ||
      rawStep === 4 ||
      rawStep === 5 ||
      rawStep === 6 ||
      rawStep === 7
        ? rawStep
        : 1;
    const rawMethod = parsed.connectMethod;
    const connectMethod: WelcomeConnectMethod | undefined =
      rawMethod === "magpie" || rawMethod === "oauth" || rawMethod === "apikey"
        ? rawMethod
        : undefined;
    return {
      completed: Boolean(parsed.completed),
      activeStep,
      ...(connectMethod ? { connectMethod } : {}),
      steps: {
        ...(rawSteps.theme ? { theme: true } : {}),
        ...(rawSteps.models ? { models: true } : {}),
        ...(rawSteps.workbench ? { workbench: true } : {}),
        ...(rawSteps.prompt ? { prompt: true } : {})
      }
    };
  } catch {
    return { completed: false, activeStep: 1, steps: {} };
  }
}

function writeWelcomeGuideState(
  state: WelcomeGuideState,
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">
): WelcomeGuideState {
  const store = getStorage(storage);
  if (store) {
    try {
      store.setItem(WELCOME_GUIDE_STORAGE_KEY, JSON.stringify(state));
    } catch {
      // Ignore storage quota / private mode failures
    }
  }
  return state;
}

export function setWelcomeGuideActiveStep(
  activeStep: WelcomeWizardStep,
  connectMethod?: WelcomeConnectMethod,
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">
): WelcomeGuideState {
  const prev = readWelcomeGuideState(storage);
  return writeWelcomeGuideState(
    {
      ...prev,
      activeStep,
      ...(connectMethod ? { connectMethod } : {})
    },
    storage
  );
}

export function markWelcomeGuideStep(
  step: WelcomeGuideStepId,
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">
): WelcomeGuideState {
  const prev = readWelcomeGuideState(storage);
  return writeWelcomeGuideState(
    {
      ...prev,
      steps: { ...prev.steps, [step]: true }
    },
    storage
  );
}

export function completeWelcomeGuide(
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">
): WelcomeGuideState {
  const prev = readWelcomeGuideState(storage);
  return writeWelcomeGuideState(
    {
      ...prev,
      completed: true
    },
    storage
  );
}

export function resetWelcomeGuide(
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">
): WelcomeGuideState {
  const store = getStorage(storage);
  if (store) {
    try {
      store.removeItem(WELCOME_GUIDE_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  }
  return { completed: false, activeStep: 1, steps: {} };
}
