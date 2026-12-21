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
    if (!path || path.includes("..")) {
      return new Response("Not Found", { status: 404 });
    }

    const target = `${GITHUB_RELEASE_BASE}/${path}`;
    const upstream = await fetch(target, {
      method: request.method,
      redirect: "follow",
      headers: {
        "User-Agent": "SuperPicky-CF-Proxy/1.0",
      },
    });

    const headers = new Headers(upstream.headers);
    headers.set("Access-Control-Allow-Origin", "*");
    headers.set("Cache-Control", "public, max-age=3600");
    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers,
    });
  },
};
