// 运行 / Run: node --test infra/cf-dl-proxy/worker.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import worker from "./worker.js";

const URL_OK = "https://dl.superpicky.app/v5.0.2/SuperPicky_v5.0.2_Full_Mac_arm64.pkg";

/** 用假的上游跑一次，返回上游收到的请求和给用户的响应 / Run once against a fake upstream. */
async function run(t, url, init, upstream = new Response("x")) {
  const seen = [];
  t.mock.method(globalThis, "fetch", async (target, opts) => {
    seen.push({ target, method: opts.method, headers: new Headers(opts.headers) });
    return upstream;
  });
  return { seen, res: await worker.fetch(new Request(url, init)) };
}

test("a resumed download asks GitHub for the rest only", async (t) => {
  const part = new Response("rest", {
    status: 206,
    headers: { "Content-Range": "bytes 100-103/104", "Accept-Ranges": "bytes", ETag: '"abc"' },
  });
  const { seen, res } = await run(t, URL_OK, { headers: { Range: "bytes=100-", "If-Range": '"abc"' } }, part);
  assert.equal(seen[0].headers.get("range"), "bytes=100-");
  assert.equal(seen[0].headers.get("if-range"), '"abc"');
  assert.equal(res.status, 206);
  assert.equal(res.headers.get("content-range"), "bytes 100-103/104");
  assert.equal(res.headers.get("etag"), '"abc"');
});

test("a full download sends no Range, nor the visitor's other headers", async (t) => {
  const { seen, res } = await run(t, URL_OK, { headers: { Cookie: "a=b" } });
  assert.equal(seen[0].target, "https://github.com/jamesphotography/SuperPicky/releases/download/v5.0.2/SuperPicky_v5.0.2_Full_Mac_arm64.pkg");
  assert.equal(seen[0].headers.has("range"), false);
  assert.equal(seen[0].headers.has("cookie"), false);
  assert.equal(res.headers.get("cache-control"), "public, max-age=3600");
});

test("a missing file is not cached: it may be uploaded a minute later", async (t) => {
  const { res } = await run(t, URL_OK, {}, new Response("no", { status: 404 }));
  assert.equal(res.status, 404);
  assert.equal(res.headers.get("cache-control"), "no-store");
});

test("robots.txt turns crawlers away without asking GitHub", async (t) => {
  const { seen, res } = await run(t, "https://dl.superpicky.app/robots.txt");
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "User-agent: *\nDisallow: /\n");
  assert.equal(seen.length, 0);
});

test("anything but <tag>/<file> never reaches GitHub", async (t) => {
  for (const path of ["", "v5.0.2", "v5.0.2/a/b", "v5.0.2/%2e%2e%2fx", "a%2Fb/c"]) {
    const { seen, res } = await run(t, `https://dl.superpicky.app/${path}`);
    assert.equal(res.status, 404, path);
    assert.equal(seen.length, 0, path);
    t.mock.restoreAll();
  }
});
