/**
 * Cloudflare Worker: SuperPicky Release Download Proxy (dl.superpicky.app)
 *
 * 仅白名单代理 jamesphotography/SuperPicky 的 GitHub Release 下载，防止被第三方盗用。
 * Whitelist-only proxy for jamesphotography/SuperPicky GitHub Release assets.
 *
 * 部署方法 / Deployment:
 * 1. Cloudflare Dashboard -> Workers & Pages -> Create Worker -> 粘贴本脚本
 * 2. Settings -> Domains & Routes -> Add Custom Domain: `dl.superpicky.app`
 * 3. 使用方式: `https://dl.superpicky.app/v5.0.0/SuperPicky-5.0.0-update.dmg`
 *    自动转发至 `https://github.com/jamesphotography/SuperPicky/releases/download/v5.0.0/SuperPicky-5.0.0-update.dmg`
 *
 * 更新线上代码（Worker 名 superpicky-dl-proxy，不改域名设置）/ Update the live Worker, domain settings untouched:
 *   npx wrangler versions upload --script worker.js --name superpicky-dl-proxy --compatibility-date 2026-12-21
 *   npx wrangler versions deploy <version-id>@100% --name superpicky-dl-proxy
 */

const ALLOWED_REPO = "jamesphotography/SuperPicky";
const GITHUB_RELEASE_BASE = `https://github.com/${ALLOWED_REPO}/releases/download`;

export default {
  async fetch(request) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method Not Allowed", { status: 405 });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/+/, "");
    // 本域名只放安装包，不让爬虫抓：每抓一次占一次请求额度
    // Installers only, so turn crawlers away: every fetch costs a request from the quota
    if (path === "robots.txt") {
      return new Response("User-agent: *\nDisallow: /\n", {
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    }
    // 只接受 <版本>/<文件名> 两段 / only <tag>/<file>, two plain segments
    if (!/^[\w.+-]+\/[\w.+-]+$/.test(path) || path.includes("..")) {
      return new Response("Not Found", { status: 404 });
    }

    // 转发续传请求，断了的下载才能接着下，不用从头来
    // Pass range requests on, so an interrupted download resumes instead of restarting
    const forwarded = new Headers({ "User-Agent": "SuperPicky-CF-Proxy/1.0" });
    for (const name of ["Range", "If-Range"]) {
      const value = request.headers.get(name);
      if (value) forwarded.set(name, value);
    }

    const target = `${GITHUB_RELEASE_BASE}/${path}`;
    const upstream = await fetch(target, {
      method: request.method,
      redirect: "follow",
      headers: forwarded,
    });

    const headers = new Headers(upstream.headers);
    headers.set("Access-Control-Allow-Origin", "*");
    headers.set("Cache-Control", upstream.ok ? "public, max-age=3600" : "no-store");
    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers,
    });
  },
};
