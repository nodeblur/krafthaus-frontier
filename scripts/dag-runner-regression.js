#!/usr/bin/env node

const assert = require("node:assert/strict");
const { runDag } = require("../lib/dag-runner");

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function testFanOutFanIn() {
  const dag = await runDag({
    maxConcurrency: 3,
    context: { seed: 2 },
    nodes: [
      {
        id: "root",
        deps: [],
        run: ({ context }) => ({ output: { base: Number(context.seed || 0) + 1 }, summary: "root ready" }),
      },
      {
        id: "left",
        deps: ["root"],
        run: async ({ dependencyOutputs }) => {
          await sleep(20);
          return { output: { value: Number(dependencyOutputs.root.base || 0) * 10 }, summary: "left branch" };
        },
      },
      {
        id: "right",
        deps: ["root"],
        run: ({ dependencyOutputs }) => ({ output: { value: Number(dependencyOutputs.root.base || 0) + 5 }, summary: "right branch" }),
      },
      {
        id: "join",
        deps: ["left", "right"],
        run: ({ dependencyOutputs }) => ({
          output: { total: Number(dependencyOutputs.left.value || 0) + Number(dependencyOutputs.right.value || 0) },
          summary: "joined",
        }),
      },
    ],
  });

  assert.equal(dag.ok, true);
  assert.equal(dag.outputs.join.total, 38);
  assert.equal(dag.metrics.stageCount, 4);
  assert.ok(dag.stageRuns.every((stage) => stage.status === "ok"));
  console.log("PASS dag-runner case=fanout-fanin");
}

async function testRetriesAndBlock() {
  let attempts = 0;
  const dag = await runDag({
    context: {},
    nodes: [
      {
        id: "flaky",
        deps: [],
        retries: 2,
        run: () => {
          attempts += 1;
          if (attempts < 2) {
            throw new Error("transient");
          }
          return { output: { ok: true }, summary: "recovered" };
        },
      },
      {
        id: "hard_fail",
        deps: [],
        run: () => {
          throw new Error("boom");
        },
      },
      {
        id: "blocked",
        deps: ["hard_fail"],
        run: () => ({ output: { shouldNotRun: true } }),
      },
    ],
  });

  assert.equal(attempts, 2);
  assert.equal(dag.ok, false);
  const flaky = dag.stageRuns.find((stage) => stage.id === "flaky");
  const hardFail = dag.stageRuns.find((stage) => stage.id === "hard_fail");
  const blocked = dag.stageRuns.find((stage) => stage.id === "blocked");
  assert.equal(flaky.status, "ok");
  assert.equal(flaky.attempts, 2);
  assert.equal(hardFail.status, "failed");
  assert.equal(blocked.status, "blocked");
  console.log("PASS dag-runner case=retries-and-block");
}

async function testCycleDetection() {
  let threw = false;
  try {
    await runDag({
      nodes: [
        { id: "a", deps: ["c"], run: () => ({}) },
        { id: "b", deps: ["a"], run: () => ({}) },
        { id: "c", deps: ["b"], run: () => ({}) },
      ],
    });
  } catch (error) {
    threw = /cycle/i.test(String(error?.message || ""));
  }
  assert.equal(threw, true);
  console.log("PASS dag-runner case=cycle-detection");
}

async function testResumeAndPersistence() {
  const nodes = [
    {
      id: "root",
      deps: [],
      run: () => ({ output: { value: 7 }, summary: "root-computed" }),
    },
    {
      id: "join",
      deps: ["root"],
      run: ({ dependencyOutputs }) => ({
        output: { value: Number(dependencyOutputs.root.value || 0) + 3 },
        summary: "join-computed",
      }),
    },
  ];

  const first = await runDag({
    maxConcurrency: 2,
    context: {},
    nodes,
  });
  assert.equal(first.ok, true);
  assert.equal(first.outputs.join.value, 10);
  const firstRoot = first.stageRuns.find((stage) => stage.id === "root");
  assert.equal(typeof firstRoot.input, "object");
  assert.equal(typeof firstRoot.output, "object");

  const resumed = await runDag({
    maxConcurrency: 2,
    context: {},
    nodes,
    resume: first.resumeState,
  });

  assert.equal(resumed.ok, true);
  assert.equal(resumed.outputs.join.value, 10);
  assert.equal(resumed.metrics.skippedCount, 2);
  assert.equal(resumed.metrics.resumedNodes, 2);
  const resumedStatuses = resumed.stageRuns.map((stage) => stage.status);
  assert.ok(resumedStatuses.every((status) => status === "skipped"));
  assert.ok(resumed.stageRuns.every((stage) => stage.trigger === "resume_cache_hit"));
  console.log("PASS dag-runner case=resume-and-persistence");
}

async function main() {
  await testFanOutFanIn();
  await testRetriesAndBlock();
  await testCycleDetection();
  await testResumeAndPersistence();
}

main().catch((error) => {
  console.error(`FAIL dag-runner error=${error?.message || error}`);
  process.exit(1);
});
