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
  it("tracks 6-step wizard state, chosen connect method, completion, and reset cleanly", () => {
    const store = makeMemoryStorage();

    expect(readWelcomeGuideState(store)).toEqual({ completed: false, activeStep: 1, steps: {} });

    const s1 = setWelcomeGuideActiveStep(2, "magpie", store);
    expect(s1.activeStep).toBe(2);
    expect(s1.connectMethod).toBe("magpie");

    const s2 = setWelcomeGuideActiveStep(6, undefined, store);
    expect(s2.activeStep).toBe(6);
    expect(s2.connectMethod).toBe("magpie");

    const s3 = markWelcomeGuideStep("workbench", store);
    expect(s3.steps.workbench).toBe(true);

    const done = completeWelcomeGuide(store);
    expect(done.completed).toBe(true);
    expect(readWelcomeGuideState(store)).toEqual({
      completed: true,
      activeStep: 6,
      connectMethod: "magpie",
      steps: { workbench: true }
    });

    const reset = resetWelcomeGuide(store);
    expect(reset).toEqual({ completed: false, activeStep: 1, steps: {} });
    expect(store.getItem(WELCOME_GUIDE_STORAGE_KEY)).toBeNull();
    expect(readWelcomeGuideState(store)).toEqual({ completed: false, activeStep: 1, steps: {} });
  });

  it("recovers safely from corrupted storage entries", () => {
    const store = makeMemoryStorage();
    store.setItem(WELCOME_GUIDE_STORAGE_KEY, "{not valid json");
    expect(readWelcomeGuideState(store)).toEqual({ completed: false, activeStep: 1, steps: {} });
  });
});
