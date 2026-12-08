/**
 * Test isolation: Pi Studio injects `PI_STUDIO_*` variables into a running agent
 * session (authorized roots, snapshot dir, read-only pinning, subagent caps…).
 * A developer — or an agent — who runs `npm test` from inside Pi Studio would
 * otherwise hand the suite a real project's guard configuration, and tests that
 * create their own temp roots would be judged against the caller's paths.
 *
 * The whole prefix is cleared rather than a hand-kept list: a new PI_STUDIO_*
 * variable added to an extension can never silently leak into the suite again.
 * Tests that need a value set it themselves after this runs, and child processes
 * get their environment from explicit `env` objects, not from this process.
 */
for (const name of Object.keys(process.env)) {
  if (name.startsWith("PI_STUDIO_")) delete process.env[name];
}