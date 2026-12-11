import { describe, expect, it } from "vitest";
import {
  WELCOME_GUIDE_STORAGE_KEY,
  completeWelcomeGuide,
  markWelcomeGuideStep,
  readWelcomeGuideState,
  resetWelcomeGuide,
  setWelcomeGuideActiveStep
} from "../../web/src/lib/welcome-guide.js";

function makeMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    }
  };
}

describe("welcome-guide persistence & reset", () => {
  it("tracks 7-step wizard state, theme choice, connect method, completion, and reset cleanly", () => {
    const store = makeMemoryStorage();

    expect(readWelcomeGuideState(store)).toEqual({ completed: false, activeStep: 1, steps: {} });

    const s0 = markWelcomeGuideStep("theme", store);
    expect(s0.steps.theme).toBe(true);

    const s1 = setWelcomeGuideActiveStep(3, "magpie", store);
    expect(s1.activeStep).toBe(3);
    expect(s1.connectMethod).toBe("magpie");

    const s2 = setWelcomeGuideActiveStep(7, undefined, store);
    expect(s2.activeStep).toBe(7);
    expect(s2.connectMethod).toBe("magpie");

    const s3 = markWelcomeGuideStep("workbench", store);
    expect(s3.steps.workbench).toBe(true);

    const done = completeWelcomeGuide(store);
    expect(done.completed).toBe(true);
    expect(readWelcomeGuideState(store)).toEqual({
      completed: true,
      activeStep: 7,
      connectMethod: "magpie",
      steps: { theme: true, workbench: true }
    });

    const reset = resetWelcomeGuide(store);
    expect(reset).toEqual({ completed: false, activeStep: 1, steps: {} });
    expect(store.getItem(WELCOME_GUIDE_STORAGE_KEY)).toBeNull();
    expect(readWelcomeGuideState(store)).toEqual({ completed: false, activeStep: 1, steps: {} });
  });

  it("recovers safely from corrupted or out-of-range storage entries", () => {
    const store = makeMemoryStorage();
    store.setItem(WELCOME_GUIDE_STORAGE_KEY, "{not valid json");
    expect(readWelcomeGuideState(store)).toEqual({ completed: false, activeStep: 1, steps: {} });

    store.setItem(WELCOME_GUIDE_STORAGE_KEY, JSON.stringify({ completed: false, activeStep: 99 }));
    expect(readWelcomeGuideState(store)).toEqual({ completed: false, activeStep: 1, steps: {} });
  });
});
