import { contradictsSuccess } from "../../extensions/check-report.mjs";
import { expect, it } from "vitest";
import { checkEvidence, primaryCheck, toolWallTime } from "../../web/src/lib/verification.js";
import type { TurnToolCall } from "../../src/shared/types.js";

function run(command: string, output: string, extra: Partial<TurnToolCall> = {}): TurnToolCall {
  return {
    toolName: "bash", toolCallId: "example", argsPreview: "command=" + command,
    previewText: output, totalBytes: output.length, bufferedBytes: output.length,
    status: "completed", truncated: false, isError: false, ...extra
  };
}

it("distinguishes empty Go and Cargo runs from empty packages in a successful run", () => {
  const empty = "?\tlocal/docs\t[no test files]\nok\tlocal/db\t0.02s [no tests to run]";
  expect(contradictsSuccess(empty)).toBe(true);
  expect(contradictsSuccess(empty+"\nok\tlocal/api\t(cached)")).toBe(false);
  expect(contradictsSuccess(empty+"\nok\tlocal/api\t0.142s")).toBe(false);
  const cargo = "test result: ok. 4 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out";
  const docs = "Doc-tests example\nrunning 0 tests\ntest result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out";
  expect(contradictsSuccess(docs)).toBe(true);
  expect(contradictsSuccess(cargo+"\n"+docs)).toBe(false);
  expect(contradictsSuccess(cargo+"\n"+docs.replace("0 failed","1 failed"))).toBe(true);
  expect(checkEvidence([run("cargo test",cargo+"\n"+docs)])[0]).toMatchObject({status:"reported",passed:4});
  expect(checkEvidence([run("go test ./...",empty)])[0].status).toBe("failed");
});

it("merges parallel tool intervals and omits incomplete totals", () => {
  const call = (startedAt: number,completedAt?: number) => run("npm test","",{startedAt,completedAt});
  expect(toolWallTime([call(5,10),call(0,7),call(2,3),call(14,19)])).toBe(15);
  expect(toolWallTime([call(1,2),call(4)])).toBeUndefined();
  expect(toolWallTime([call(3,1)])).toBeUndefined();
});

it("requires a direct invocation, an intact report and no later edits", () => {
  const output = "Tests  4 passed (4)";
  const pass = run("npm test", output);
  for (const command of ["echo npm test", "npm test | cat", "npm test && echo ok", "npm test …"]) {
    expect(checkEvidence([run(command, output)])).toEqual([]);
  }
  expect(checkEvidence([run("npm test","Tests 1 failed\nTests 2 passed")])[0].status).toBe("failed");
  expect(checkEvidence([run("npm test","Tests 1 passed\nTests 2 passed")])[0].status).toBe("unknown");
  expect(checkEvidence([{...pass,exitCode:1}])[0].status).toBe("failed");
  expect(checkEvidence([{...pass,exitCode:0,truncated:true}])[0].status).toBe("unknown");
  expect(checkEvidence([pass])[0].status).toBe("reported");
  expect(checkEvidence([pass,{...pass,toolName:"run_subagents"}])[0].status).toBe("changed");
  expect(checkEvidence([run("npm test","Tests 3 passed | 1 skipped")])[0].status).toBe("reported");
  expect(checkEvidence([run("npm test","Tests 3 passed\nNo tests found")])[0].status).toBe("failed");
  expect(checkEvidence([{...pass, truncated:true}])[0].status).toBe("unknown");
  expect(checkEvidence([pass, {...pass,toolName:"edit"}])[0].status).toBe("changed");
  expect(checkEvidence([run("pytest","4 passed, 1 error in 2s")])[0].status).toBe("failed");
  expect(checkEvidence([run("python -m unittest","FAILED (failures=1)")])[0].status).toBe("failed");
});

it("distinguishes complete Node test summaries from incomplete, failed and mixed runs", () => {
  const output = "ℹ tests 3\nℹ suites 0\nℹ pass 2\nℹ fail 0\nℹ cancelled 0\nℹ skipped 1\nℹ todo 0";
  const check = (s:string) => checkEvidence([run("node --test",s)])[0];
  expect(check(output)).toMatchObject({status:"reported",passed:2});
  expect(check(output.replaceAll("ℹ","#"))?.status).toBe("reported");
  expect(check(output.replace("tests 3","tests 2"))?.status).toBe("unknown");
  expect(check(output.replace("fail 0","fail 1"))?.status).toBe("failed");
  expect(check(output.replace("cancelled 0","cancelled 1"))?.status).toBe("failed");
  expect(check(output+"\n"+output)?.status).toBe("unknown");
  expect(check(output+"\nTests 2 passed")?.status).toBe("unknown");
});

it("invalidates only preceding checks after each edit", () => {
  const pass = run("npm test", "Tests  6 passed");
  const edit = {...pass, toolName:"edit"};
  expect(checkEvidence([pass, edit, edit, pass, edit, pass]).map(c => c.status))
    .toEqual(["changed", "changed", "reported"]);
});

it("does not hide a failing target behind a different successful check", () => {
  const fail = run("vitest run foo", "Tests 1 failed | 2 passed");
  const pass = run("vitest run bar", "Tests 2 passed");
  expect(primaryCheck(checkEvidence([fail, {...pass,toolName:"write"}, pass]))?.status).toBe("changed");
  expect(primaryCheck(checkEvidence([fail, {...pass,toolName:"write"}, {...pass,argsPreview:fail.argsPreview}]))?.status).toBe("reported");
  expect(primaryCheck(checkEvidence([fail, pass]))?.command).toBe("vitest run foo");
  expect(primaryCheck(checkEvidence([fail, pass, {...pass, argsPreview:fail.argsPreview}]))?.status).toBe("reported");
});
