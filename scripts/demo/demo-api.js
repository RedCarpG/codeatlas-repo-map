// 在线演示：拦下页面对 /api/... 的请求，改读 build.ts 录好的 api/*.json。不联网、不改东西。
// 录下的时间按打开页面的时间平移（录的时候「现在」是 meta.recordedAt）。
"use strict";
(function () {
  const realFetch = window.fetch.bind(window);
  const cache = {};
  const get = (name) => (cache[name] ||= realFetch(`api/${name}.json`).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`演示数据缺了 ${name}`)))));

  const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
  function shift(v, delta) {
    if (typeof v === "string") return ISO.test(v) ? new Date(Date.parse(v) + delta).toISOString() : v;
    if (Array.isArray(v)) return v.map((x) => shift(x, delta));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shift(x, delta)]));
    return v;
  }
  async function recorded(name) {
    const [data, meta] = await Promise.all([get(name), get("meta")]);
    return shift(data, Date.now() - Date.parse(meta.recordedAt));
  }

  const reply = (status, value) => new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json; charset=utf-8" } });
  const NO = "演示里不会真的做：仓库都是假的";

  async function api(method, url) {
    const route = `${method} ${url.pathname.replace(/^.*(\/api\/)/, "$1")}`;
    switch (route) {
      case "GET /api/status":
        return reply(200, await recorded("status"));
      case "GET /api/deps":
        return reply(200, await recorded("deps"));
      case "GET /api/folders":
        return reply(200, await recorded("folders"));
      case "POST /api/fetch":
        return reply(400, { error: `${NO}（拉取）` });
      case "POST /api/folders":
      case "DELETE /api/folders":
        return reply(400, { error: `${NO}（改文件夹）` });
      case "GET /api/impact": {
        const q = (url.searchParams.get("q") || "").trim();
        const [all, meta] = await Promise.all([recorded("impact"), get("meta")]);
        const hit = all[q];
        if (!hit) return reply(400, { error: `演示里只录了这几个：${meta.queries.join("、")}` });
        return hit.ok ? reply(200, hit.ok) : reply(400, { error: hit.error });
      }
    }
    return reply(404, { error: `没有这个接口：${route}` });
  }

  window.fetch = function (input, init) {
    const url = new URL(typeof input === "string" ? input : input.url, location.href);
    if (url.origin === location.origin && /\/api\//.test(url.pathname) && !/\/api\/[\w-]+\.json$/.test(url.pathname)) {
      const method = ((init && init.method) || (typeof input === "string" ? "GET" : input.method) || "GET").toUpperCase();
      return api(method, url).catch((e) => reply(500, { error: e.message }));
    }
    return realFetch(input, init);
  };
})();
