import * as assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";

import { restarter } from "./restarter";

/// vscode-languageclient's rules: `start` returns the start under way, `stop`
/// (the first half of `restart`) is refused until it is done, and a daemon reads
/// the setting as it comes up.
function daemon(setting: () => boolean) {
  let up: Promise<void> | undefined;
  let running = false;
  let lint: boolean | undefined;
  const start = () => {
    up ??= (async () => {
      const value = setting();
      for (let turn = 0; turn < 5; turn++) await setImmediate();
      lint = value;
      running = true;
    })();
    return up;
  };
  const restart = async () => {
    if (!running) throw new Error("Client is not running and can't be stopped. It's current state is: starting");
    running = false;
    up = undefined;
    await setImmediate();
    await start();
  };
  return { start, restart, lint: () => lint, starting: () => up !== undefined && !running };
}

test("regression_fb20261225g_lint_switched_back_on_during_a_restart_stays_on", async () => {
  let lintOnSave = true;
  const client = daemon(() => lintOnSave);
  await client.start();
  const failures: unknown[] = [];
  const restart = restarter(client, (err) => failures.push(err));

  lintOnSave = false;
  void restart();
  // The daemon is coming up again and has read the setting.
  while (!client.starting()) await setImmediate();
  lintOnSave = true;
  await restart();

  assert.deepEqual(failures, []);
  assert.equal(client.lint(), true);
});

test("a restart that fails does not stop the ones after it", async () => {
  let broken = true;
  let restarts = 0;
  const failures: unknown[] = [];
  const restart = restarter({
    start: () => Promise.resolve(),
    restart: () => {
      if (broken) return Promise.reject(new Error("timed out"));
      restarts++;
      return Promise.resolve();
    },
  }, (err) => failures.push(err));
  await restart();
  broken = false;
  await restart();
  assert.equal(failures.length, 1);
  assert.equal(restarts, 1);
});
