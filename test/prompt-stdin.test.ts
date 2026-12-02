import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { promptStdin } from "../src/core";

// A Blob stdin is written from the event loop: a daemon busy in synchronous work left Claude's pipe empty past its
// 3s wait ("Input must be provided either through stdin ..."). The prompt file is readable however busy we are.
// The child is Bun itself, so the test needs no sh or perl (Windows has neither).
test("the prompt reaches the child while the event loop is blocked, and leaves no file behind", async () => {
  const text = "x".repeat(200_000);
  const input = promptStdin(text);
  const child = 'const n = require("fs").readFileSync(0).length; console.log(Date.now(), n)';
  const p = Bun.spawn([process.execPath, "-e", child], { stdin: input.stdin, stdout: "pipe" });
  input.done();
  const t = Date.now(); while (Date.now() - t < 1500) {} // the event loop does nothing meanwhile
  const blockedUntil = Date.now();
  const [readAt, n] = (await new Response(p.stdout).text()).trim().split(/\s+/).map(Number);
  expect(n).toBe(200_000);
  expect(readAt).toBeLessThan(blockedUntil); // read in full before the loop was free to write anything
  expect(existsSync((input.stdin as any).name)).toBe(false);
});
