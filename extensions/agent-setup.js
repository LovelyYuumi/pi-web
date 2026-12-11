import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { writeSync } from "node:fs";

const PROVIDERS = new Set(["qoder-acp"]);

// Loaded explicitly by a temporary Pi RPC process. The normal Pi auth subcommand
// skips extensions, so use the same registered provider and credential store as /login.
export default function agentSetup(pi) {
  const providerId = process.env.PI_STUDIO_SETUP_PROVIDER;
  const action = process.env.PI_STUDIO_SETUP_ACTION;
  if (!PROVIDERS.has(providerId) || !["check", "login"].includes(action)) return;

  pi.on("session_start", async (_event, ctx) => {
    const controller = new AbortController();
    const abort = () => controller.abort();
    process.once("SIGTERM", abort);
    process.once("SIGINT", abort);
    let result = { status: "failed" };
    try {
      const provider = ctx.modelRegistry.getRegisteredNativeProvider(providerId);
      if (!provider?.auth.oauth) {
        result = { status: "provider_missing" };
        return;
      }
      const runtime = await ModelRuntime.create({ refreshOnCreate: false });
      runtime.registerNativeProvider(provider);
      const { signal } = controller;
      if (action === "login") {
        let announcedSignIn = false;
        const announceSignIn = () => {
          if (announcedSignIn) return;
          announcedSignIn = true;
          try {
            writeSync(3, JSON.stringify({ type: "pi_studio_agent_setup", phase: "signing_in" }) + "\n");
          } catch {
            // Parent pipe may already be closed on cancellation.
          }
        };
        await runtime.login(providerId, "oauth", {
          signal,
          async prompt(prompt) {
            if (prompt.type === "select" && prompt.options.length === 1) return prompt.options[0].id;
            throw new Error("Use the interactive Pi /login command for this sign-in method.");
          },
          // Both providers open the official desktop browser themselves. Never relay
          // authorization links, callback values, account data, or tool output via RPC —
          // only emit a constant phase signal once interactive browser sign-in actually begins.
          notify() {
            announceSignIn();
          },
        });
      }
      const auth = await runtime.checkAuth(providerId, { signal, allowRefresh: false });
      if (!auth) {
        result = { status: "sign_in_required" };
        return;
      }
      await runtime.refresh({ providers: [providerId], signal, allowNetwork: true });
      const models = (await runtime.getAvailable(providerId, { signal })).map(({ id, name }) => ({ id, name }));
      result = { status: "ready", models };
    } catch {
      // The parent displays a localized status without subprocess diagnostics or credentials.
    } finally {
      process.removeListener("SIGTERM", abort);
      process.removeListener("SIGINT", abort);
      try {
        // Pi redirects extension console output during startup. Only the parent
        // can read the separate result pipe, which never carries terminal output.
        writeSync(3, JSON.stringify({ type: "pi_studio_agent_setup", ...result }) + "\n");
      } finally {
        ctx.shutdown();
      }
    }
  });
}
