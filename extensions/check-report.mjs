// A wrapper can swallow a runner's exit code. Empty packages can coexist
// with real tests, so judge Go and Cargo summaries across the whole command.
export function inspectCheckReport(text) {
  let cargoPassed = 0;
  let cargoSuites = 0;
  let emptyGo = false;
  let ranGo = false;
  let failed = false;
  const clean = typeof text === "string" ? text.replace(/\x1b\[[0-9;]*m/g, "") : "";
  for (const raw of clean.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^(?:\?|ok)\s+\S+\s+.*\[no (?:test files|tests to run)\]$/i.test(line)) {
      emptyGo = true;
      continue;
    }
    if (/^ok\s+\S+\s+(?:[\d.]+s|\(cached\))(?:\s|$)/.test(line)) ranGo = true;
    const cargo = /^test result:\s*ok\.\s+(\d+) passed;\s+(\d+) failed\b/i.exec(line);
    if (cargo) {
      cargoSuites++;
      cargoPassed += Number(cargo[1]);
      if (Number(cargo[2])) failed = true;
      continue;
    }
    if (/^(?:#|ℹ) (?:(?:tests|pass) 0|(?:fail|cancelled) [1-9]\d*)$/.test(line) ||
        /^(?:No tests? (?:found|ran|collected)|No test files found|Ran 0 tests|collected 0 items|FAILED \((?:errors|failures)=|FAIL(?:\s|$))/i.test(line)) {
      failed = true;
    }
    if (/^(?:Tests?:?\s|Test Files\s|Test Suites:\s|test result:|(?:=+\s*)?\d+ (?:passed|failed|errors?|skipped)\b)/i.test(line)) {
      if (/\b[1-9]\d* (?:failed|errors?)\b/i.test(line) || /^test result:\s*FAILED/i.test(line) ||
          (/^(?:Tests?:?\s|test result:|(?:=+\s*)?\d+ skipped)/i.test(line) &&
            /\b(?:0 passed|\d+ skipped)\b/i.test(line) && !/\b[1-9]\d* passed\b/i.test(line))) failed = true;
    }
  }
  return {cargoPassed,cargoSuites,failed:failed || (emptyGo && !ranGo) || (cargoSuites > 0 && !cargoPassed)};
}

export function contradictsSuccess(text) {
  return inspectCheckReport(text).failed;
}
