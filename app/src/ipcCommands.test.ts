import { describe, expect, it } from "vitest";
// @ts-expect-error type error without @types/node package
import { readFileSync } from "node:fs";

/**
 * 前端调用的每个命令都要在 Rust 端注册过；删后端模块时漏掉一个，只有点到那个功能才会发现。
 *
 * Every command the front end invokes must be registered on the Rust side. A command lost
 * with a removed backend module would otherwise only show up when that feature is used.
 */

const sources = import.meta.glob(["./**/*.{ts,tsx}", "!./**/*.test.{ts,tsx}"], {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const libRs: string = readFileSync(new URL("../src-tauri/src/lib.rs", import.meta.url), "utf8");

const registered = new Set<string>();
// 先去掉注释和 `#[cfg]`，否则它们的方括号会截断命令列表
// Drop comments and `#[cfg]` first; their brackets would cut the list short.
const code = libRs.replace(/\/\/.*$/gm, "").replace(/#\[[^\]]*\]/g, "");
for (const block of code.matchAll(/generate_handler!\[(.*?)\]/gs)) {
  for (const entry of block[1].split(",")) {
    const name = entry.trim().split("::").pop();
    if (name) registered.add(name);
  }
}

describe("Tauri commands", () => {
  it("registers every command the front end invokes", () => {
    const missing: string[] = [];
    let calls = 0;
    for (const [file, text] of Object.entries(sources)) {
      for (const m of text.matchAll(/\binvoke(?:<[^()]*?>)?\(\s*"([a-z0-9_]+)"/g)) {
        calls += 1;
        if (!registered.has(m[1])) missing.push(`${m[1]} (${file})`);
      }
    }
    expect(calls).toBeGreaterThan(50);
    expect(missing).toEqual([]);
  });
});
