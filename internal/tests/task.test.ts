import { describe, expect, test } from "bun:test";
import { BaseTask, TaskStatus } from "../task";

/** A task that runs its dependencies in order, then `body`. */
class TestTask extends BaseTask {
  runs = 0;
  deps: [TestTask, boolean][] = [];

  constructor(
    public id: string,
    private body: (task: TestTask) => Promise<void> | void = () => {},
  ) {
    super();
  }

  override async _execute(): Promise<void> {
    this.runs++;
    for (const [dep, optional] of this.deps) await this.runDependency(dep, optional);
    await this.body(this);
  }

  skipBecause(reason: string): never {
    this.skip(reason);
  }
}

function registered(...tasks: TestTask[]) {
  for (const t of tasks) t.register();
  return tasks;
}

/** Settles all runs, failing the test instead of hanging when they don't. */
async function settle(...runs: Promise<void>[]) {
  const timeout = new Promise<"hung">((r) => setTimeout(() => r("hung"), 2000));
  return Promise.race([Promise.allSettled(runs), timeout]);
}

describe("BaseTask", () => {
  test("completes and runs its body only once", async () => {
    const [t] = registered(new TestTask("t"));
    await Promise.all([t!.run(), t!.run()]);
    expect(t!.status).toBe(TaskStatus.Completed);
    expect(t!.runs).toBe(1);
  });

  test("a thrown error fails the task", async () => {
    const [t] = registered(
      new TestTask("t", () => {
        throw new Error("boom");
      }),
    );
    await settle(t!.run());
    expect(t!.status).toBe(TaskStatus.Failed);
    expect(t!.getInfo().error?.message).toContain("boom");
  });

  test("skip() marks the task skipped with its reason", async () => {
    const [t] = registered(new TestTask("t", (self) => self.skipBecause("not needed")));
    await settle(t!.run());
    expect(t!.status).toBe(TaskStatus.Skipped);
    expect(t!.getInfo().skipReason).toEqual({ type: "explicit", reason: "not needed" });
  });

  test("a disabled task doesn't run", async () => {
    const [t] = registered(new TestTask("t"));
    t!.disable();
    await settle(t!.run());
    expect(t!.runs).toBe(0);
    expect(t!.status).toBe(TaskStatus.Disabled);
  });
});

describe("runDependency", () => {
  test("runs a registered dependency first", async () => {
    const order: string[] = [];
    const [dep, t] = registered(
      new TestTask("dep", () => void order.push("dep")),
      new TestTask("t", () => void order.push("t")),
    );
    t!.deps = [[dep!, false]];
    await t!.run();
    expect(order).toEqual(["dep", "t"]);
  });

  test("an optional dependency that was never registered is not run", async () => {
    const dep = new TestTask("dep");
    const [t] = registered(new TestTask("t"));
    t!.deps = [[dep, true]];
    await t!.run();
    expect(dep.runs).toBe(0);
    expect(t!.status).toBe(TaskStatus.Completed);
  });

  test("a required dependency that was never registered skips the task", async () => {
    const dep = new TestTask("dep");
    const [t] = registered(new TestTask("t"));
    t!.deps = [[dep, false]];
    await settle(t!.run());
    expect(dep.runs).toBe(0);
    expect(t!.status).toBe(TaskStatus.Skipped);
    expect(t!.getInfo().skipReason).toEqual({ type: "dependency-not-registered", dependency: "dep" });
  });

  test("a disabled required dependency skips the task", async () => {
    const [dep, t] = registered(new TestTask("dep"), new TestTask("t"));
    dep!.disable();
    t!.deps = [[dep!, false]];
    await settle(t!.run());
    expect(t!.status).toBe(TaskStatus.Skipped);
    expect(t!.getInfo().skipReason).toEqual({ type: "dependency-disabled", dependency: "dep" });
  });

  test("a skipped required dependency skips the task, naming the dependency", async () => {
    const [dep, t] = registered(new TestTask("dep", (self) => self.skipBecause("nope")), new TestTask("t"));
    t!.deps = [[dep!, false]];
    await settle(t!.run());
    expect(t!.status).toBe(TaskStatus.Skipped);
    expect(t!.getInfo().skipReason).toEqual({ type: "dependency-skipped", dependency: "dep" });
  });

  test("a disabled or skipped optional dependency lets the task continue", async () => {
    const [disabled, skipped, t] = registered(
      new TestTask("disabled"),
      new TestTask("skipped", (self) => self.skipBecause("nope")),
      new TestTask("t"),
    );
    disabled!.disable();
    t!.deps = [
      [disabled!, true],
      [skipped!, true],
    ];
    await t!.run();
    expect(t!.status).toBe(TaskStatus.Completed);
  });

  test("a failed dependency marks the task skipped with the error", async () => {
    const [dep, t] = registered(
      new TestTask("dep", () => {
        throw new Error("boom");
      }),
      new TestTask("t"),
    );
    t!.deps = [[dep!, false]];
    await settle(t!.run());
    expect(dep!.status).toBe(TaskStatus.Failed);
    expect(t!.status).toBe(TaskStatus.Skipped);
    expect(t!.getInfo().skipReason).toEqual({ type: "dependency-failed", dependency: "dep" });
    expect(t!.getInfo().error?.message).toContain("boom");
  });

  test("a cycle within one chain fails instead of hanging", async () => {
    const [a, b] = registered(new TestTask("a"), new TestTask("b"));
    a!.deps = [[b!, false]];
    b!.deps = [[a!, false]];
    expect(await settle(a!.run())).not.toBe("hung");
    // b closes the cycle and fails; a is skipped because of it.
    expect(b!.status).toBe(TaskStatus.Failed);
    expect(b!.getInfo().error?.message).toContain("circular dependency detected: b -> a -> b");
    expect(a!.status).toBe(TaskStatus.Skipped);
  });

  test("a cycle between two separately started tasks fails instead of hanging", async () => {
    const [a, b] = registered(new TestTask("a"), new TestTask("b"));
    a!.deps = [[b!, false]];
    b!.deps = [[a!, false]];
    expect(await settle(a!.run(), b!.run())).not.toBe("hung");
    expect([a!.status, b!.status].sort()).toEqual([TaskStatus.Failed, TaskStatus.Skipped]);
  });

  test("a task depending on itself fails instead of hanging", async () => {
    const [a] = registered(new TestTask("a"));
    a!.deps = [[a!, false]];
    expect(await settle(a!.run())).not.toBe("hung");
    expect(a!.status).toBe(TaskStatus.Failed);
  });

  test("two tasks sharing a dependency both wait for its single run", async () => {
    const [dep, a, b] = registered(new TestTask("dep"), new TestTask("a"), new TestTask("b"));
    a!.deps = [[dep!, false]];
    b!.deps = [[dep!, false]];
    await Promise.all([a!.run(), b!.run()]);
    expect(dep!.runs).toBe(1);
    expect([a!.status, b!.status]).toEqual([TaskStatus.Completed, TaskStatus.Completed]);
  });
});
