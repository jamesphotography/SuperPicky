import { describe, expect, it } from "vitest";
// @ts-expect-error type error without @types/node package
import { readFileSync } from "node:fs";

/**
 * 打包版的 CSP 必须放行应用真正用到的来源；开发模式不受它限制，漏了只会在安装包里坏。
 *
 * The packaged app's CSP must allow every source the app really uses. Dev mode is not
 * restricted by it, so a missing entry only breaks in the installer.
 */

const read = (p: string): string => readFileSync(new URL(p, import.meta.url), "utf8");
const csp: string = JSON.parse(read("../src-tauri/tauri.conf.json")).app.security.csp;
const directives = new Map(
  csp.split(";").map((part) => {
    const [name, ...values] = part.trim().split(/\s+/);
    return [name, values] as const;
  }),
);

describe("content security policy", () => {
  it("allows images from every custom protocol the shell registers", () => {
    const schemes = [
      ...["lib", "culling"].map((f) => read(`../src-tauri/src/${f}.rs`)).join("\n").matchAll(/uri_scheme_protocol\(\s*"([a-z]+)"/g),
    ].map((m) => m[1]);
    expect(schemes).toEqual(expect.arrayContaining(["thumb", "preview", "ingestthumb", "birdthumb", "pano"]));
    // Windows serves custom protocols as http://<scheme>.localhost.
    const missing = schemes
      .flatMap((s) => [`${s}:`, `http://${s}.localhost`])
      .filter((v) => !directives.get("img-src")?.includes(v));
    expect(missing).toEqual([]);
  });

  it("allows the map tiles and the place search", () => {
    const place = read("./metadata/PlaceEditor.tsx");
    const tiles = new URL(place.match(/tileLayer\("([^"{]+)/)![1]).origin;
    const search = new URL(place.match(/fetch\(\s*`([^`$?]+)/)![1]).origin;
    expect(directives.get("img-src")).toContain(tiles);
    expect(directives.get("connect-src")).toContain(search);
  });
});
