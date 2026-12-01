// CodeAtlas 本机网页：向本机服务要 JSON（图是服务端画好的 SVG），不加框架、不联网。
// 一页三个视图：现状、依赖、影响。顶上一行结论；有事的一件一行在图旁边，点一行高亮图上对应的仓库或分支，点命令复制。
"use strict";

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const dark = window.matchMedia("(prefers-color-scheme: dark)");

const state = {
  view: "status",
  data: { status: null, deps: null, impact: null },
  error: { status: null, deps: null, impact: null },
  busy: { status: false, deps: false, impact: false },
  sel: null,
  impactQ: "",
};

async function api(path, opts = {}) {
  const init = { method: opts.method || "GET", headers: {} };
  if (opts.body !== undefined) {
    init.headers["content-type"] = "application/json";
    init.body = JSON.stringify(opts.body);
  }
  let res;
  try {
    res = await fetch(path, init);
  } catch {
    throw new Error("连不上本机服务：codeatlas serve 还开着吗？");
  }
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* 不是 JSON */
  }
  if (!res.ok) throw new Error((json && json.error) || `出错了（${res.status}）`);
  return json;
}

// ---------- 载入 ----------

async function load(view, fn) {
  state.busy[view] = true;
  if (view === state.view) render();
  try {
    state.data[view] = await fn();
    state.error[view] = null;
  } catch (e) {
    state.error[view] = e.message;
  } finally {
    state.busy[view] = false;
    if (view === state.view) {
      state.sel = null;
      render();
    }
    badges();
  }
}
const loadStatus = () => load("status", () => api("/api/status"));
const loadDeps = () => load("deps", () => api("/api/deps"));
const loadImpact = (q) => {
  state.impactQ = q;
  return load("impact", () => api(`/api/impact?q=${encodeURIComponent(q)}`));
};

// ---------- 画 ----------

function badges() {
  for (const v of ["status", "deps"]) {
    const b = document.querySelector(`[data-view="${v}"] .badge`);
    const d = state.data[v];
    const n = d ? d.summary.todo : 0;
    b.hidden = !n;
    b.textContent = String(n);
    b.className = `badge ${d && d.summary.red ? "red" : "yellow"}`;
  }
}

function setHeadline(parts) {
  const h = $("headline");
  h.className = "headline";
  h.replaceChildren(...parts);
}

function headlineFor(summary) {
  const out = [el("span", "", summary.line)];
  if (summary.red) out.push(el("span", "pill red", `${summary.red} 红`));
  if (summary.yellow) out.push(el("span", "pill yellow", `${summary.yellow} 黄`));
  return out;
}

function render() {
  const v = state.view;
  for (const b of document.querySelectorAll(".tabs button")) b.setAttribute("aria-selected", String(b.dataset.view === v));
  $("impact-form").hidden = v !== "impact";
  const data = state.data[v];
  const err = state.error[v];
  const busy = state.busy[v];
  const items = $("items");
  const fig = $("fig");
  const body = $("body");
  body.classList.toggle("stale", busy && !!data);

  if (busy && !data) {
    setHeadline([el("span", "loading", v === "impact" ? "正在算…" : "正在扫…")]);
    items.replaceChildren();
    fig.replaceChildren();
    $("ok").hidden = $("notes").hidden = true;
    return;
  }
  if (err) {
    const h = $("headline");
    const retry = el("button", "act retry", "重试");
    retry.onclick = () => (v === "status" ? loadStatus() : v === "deps" ? loadDeps() : loadImpact(state.impactQ));
    h.className = "headline error";
    h.replaceChildren(el("span", "", err), retry);
    if (!data || v === "impact") {
      items.replaceChildren();
      fig.replaceChildren();
      $("ok").hidden = $("notes").hidden = true;
    }
    return;
  }
  if (!data) {
    setHeadline(v === "impact" ? [el("span", "src", "输入一个文件名、仓库名或名字，看改它会碰到哪些仓库")] : []);
    items.replaceChildren();
    fig.replaceChildren();
    $("ok").hidden = $("notes").hidden = true;
    return;
  }

  let rows = [];
  if (v === "status") {
    setHeadline(headlineFor(data.summary));
    rows = data.items.map(statusRow);
    fold($("ok"), data.items.length ? data.ok.map((r) => [r.name, r.line]) : [], (n) => `正常 ${n} 个仓库`);
  } else if (v === "deps") {
    setHeadline(headlineFor(data.summary));
    rows = data.items.map(depsRow);
    fold($("ok"), data.items.length ? data.ok.map((n) => [n, ""]) : [], (n) => `没事的 ${n} 个仓库`);
  } else {
    const parts = [el("span", "", data.line)];
    if (data.source) parts.push(el("span", "src", `改源头：${data.source}`));
    setHeadline(parts);
    rows = data.items.map(impactRow);
    $("ok").hidden = true;
  }
  items.replaceChildren(...rows);
  body.classList.toggle("solo", rows.length === 0);
  fold($("notes"), rows.length && data.notes ? data.notes.map((n) => ["", n]) : [], () => "说明");
  drawFigure();
}

function fold(details, list, title) {
  details.hidden = !list.length;
  if (!list.length) return;
  details.querySelector("summary").textContent = title(list.length);
  details.querySelector("ul").replaceChildren(
    ...list.map(([name, text]) => {
      const li = el("li");
      if (name) li.append(el("span", "name", name));
      if (text) li.append(text);
      return li;
    }),
  );
}

function drawFigure() {
  const data = state.data[state.view];
  const fig = $("fig");
  if (!data || !data.svg) return fig.replaceChildren();
  fig.innerHTML = dark.matches ? data.svg.dark : data.svg.light; // 服务端画的 SVG，文字都转义过
  applySelection();
}

// 一行：点行高亮，点命令复制，点「⋯」看完整说明和出处。
function row(level, sel, whatParts, line2, detailParts) {
  const li = el("li", `item ${level || ""}`);
  li.tabIndex = 0;
  li.append(el("span", "dot"));
  const what = el("div", "what");
  what.append(...whatParts);
  li.append(what);
  const more = el("button", "more", "⋯");
  more.title = "详情";
  more.setAttribute("aria-label", "详情");
  li.append(more);
  if (line2) li.append(line2);
  const detail = el("div", "detail");
  detail.hidden = true;
  detail.append(...detailParts);
  li.append(detail);
  more.onclick = (e) => {
    e.stopPropagation();
    detail.hidden = !detail.hidden;
  };
  const pick = () => select(sel, li);
  li.onclick = pick;
  li.onkeydown = (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      pick();
    }
  };
  return li;
}

function cmdLine(cmd, title) {
  const wrap = el("div", "line2");
  const c = el("code", "cmd", cmd);
  c.title = title || "点一下复制";
  c.onclick = (e) => {
    e.stopPropagation();
    copy(c);
  };
  wrap.append(c);
  return wrap;
}

function evidenceList(evs) {
  if (!evs || !evs.length) return [];
  const ul = el("ul");
  for (const x of evs.slice(0, 20)) ul.append(el("li", "", x));
  if (evs.length > 20) ul.append(el("li", "", `等 ${evs.length} 处`));
  return [el("div", "", "出处"), ul];
}

function statusRow(a) {
  const what = [el("span", "repo", a.repo)];
  if (a.where) what.push(el("span", "where", a.where));
  what.push(el("span", "short", a.short));
  return row(a.level, { repos: [a.repo], branch: a.branch || null }, what, a.fix ? cmdLine(a.fix, `在 ${a.repo} 根目录跑；点一下复制`) : null, [el("div", "", a.text)]);
}

function depsRow(p) {
  const what = p.head ? [el("span", "head", p.head), el("span", "", p.short)] : [el("span", "", p.short)];
  return row(p.level, { repos: p.repos, edge: p.edge || null }, what, Object.assign(el("div", "line2 fix"), { textContent: p.fix }), [
    el("div", "", p.kind ? `${p.kind}：${p.text}` : p.text),
    ...evidenceList(p.evidence),
  ]);
}

function impactRow(h) {
  const what = [el("span", "repo", h.repo), el("span", "where", h.relations.join("、"))];
  const detail = [];
  for (const d of h.details) {
    detail.push(el("div", "", `${d.relation} ${d.what}`));
    detail.push(...evidenceList(d.evidence).slice(1));
  }
  return row(h.level || "", { repos: [h.repo] }, what, cmdLine(h.test, `在 ${h.repo} 根目录跑；点一下复制`), detail);
}

// ---------- 高亮 ----------

function select(sel, li) {
  const same = state.sel && li.classList.contains("sel");
  for (const x of document.querySelectorAll(".item.sel")) x.classList.remove("sel");
  state.sel = same ? null : sel;
  if (!same) li.classList.add("sel");
  applySelection();
  const fig = $("fig");
  if (state.sel && fig.getBoundingClientRect().top > window.innerHeight * 0.8) fig.scrollIntoView({ behavior: "smooth", block: "start" });
}

function applySelection() {
  const svg = $("fig").querySelector("svg");
  if (!svg) return;
  for (const x of svg.querySelectorAll(".on")) x.classList.remove("on");
  const s = state.sel;
  svg.classList.toggle("focus", !!s);
  if (!s) return;
  const esc = (v) => CSS.escape(v);
  for (const r of s.repos) for (const n of svg.querySelectorAll(`[data-repo="${esc(r)}"]`)) n.classList.add("on");
  if (s.branch) for (const n of svg.querySelectorAll(`[data-repo="${esc(s.repos[0])}"] [data-branch="${esc(s.branch)}"]`)) n.classList.add("on");
  else for (const n of svg.querySelectorAll("[data-repo].on [data-branch]")) n.classList.add("on");
  if (s.edge) for (const n of svg.querySelectorAll(`[data-from="${esc(s.edge.from)}"][data-to="${esc(s.edge.to)}"][data-kind="${esc(s.edge.kind)}"]`)) n.classList.add("on");
}

// ---------- 复制 ----------

let toastTimer = 0;
function toast(text) {
  const t = $("toast");
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 1600);
}

async function copy(node) {
  try {
    await navigator.clipboard.writeText(node.textContent);
    toast("已复制");
  } catch {
    // 复制不了（权限、老浏览器）：选中文字，让人自己按 Ctrl+C。
    const r = document.createRange();
    r.selectNodeContents(node);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
    toast("已选中，按 Ctrl+C 复制");
  }
}

// ---------- 文件夹 ----------

async function refreshFolders(data) {
  const f = data || (await api("/api/folders"));
  const list = $("folder-list");
  list.replaceChildren(
    ...f.folders.map((x) => {
      const li = el("li");
      li.append(el("span", "path", x.path));
      li.append(el("span", `n${x.repos.length ? "" : " warn"}`, x.repos.length ? `${x.repos.length} 个仓库` : "没有仓库"));
      const rm = el("button", "", "✕");
      rm.title = "从列表里去掉";
      rm.setAttribute("aria-label", `去掉 ${x.path}`);
      rm.onclick = () => changeFolders("DELETE", x.path);
      li.append(rm);
      return li;
    }),
  );
  const where = { args: "这次用命令行给的；在这里改会记下来", config: "记在 ~/.codeatlas/config.json", cwd: "还没记过，先用当前文件夹" };
  $("folder-msg").textContent = where[f.source] || "";
  $("folder-msg").classList.remove("err");
  $("folders-btn").textContent = `文件夹 ${f.folders.length}`;
}

async function changeFolders(method, path) {
  try {
    const f = await api("/api/folders", { method, body: { path } });
    await refreshFolders(f);
    $("folder-input").value = "";
    state.data.impact = null;
    loadStatus();
    loadDeps();
  } catch (e) {
    $("folder-msg").textContent = e.message;
  }
}

// ---------- 事件 ----------

function show(view) {
  state.view = view;
  state.sel = null;
  history.replaceState(null, "", view === "impact" && state.impactQ ? `#impact=${encodeURIComponent(state.impactQ)}` : `#${view}`);
  render();
}

for (const b of document.querySelectorAll(".tabs button")) b.onclick = () => show(b.dataset.view);

$("fetch").onclick = async () => {
  const b = $("fetch");
  b.disabled = true;
  b.textContent = "拉取中…";
  await load("status", () => api("/api/fetch", { method: "POST", body: {} }));
  b.disabled = false;
  b.textContent = "拉取";
  loadDeps();
};

$("folders-btn").onclick = () => {
  const p = $("folders");
  p.hidden = !p.hidden;
  $("folders-btn").setAttribute("aria-expanded", String(!p.hidden));
  if (!p.hidden) $("folder-input").focus();
};
$("folder-form").onsubmit = (e) => {
  e.preventDefault();
  const v = $("folder-input").value.trim();
  if (v) changeFolders("POST", v);
};
$("impact-form").onsubmit = (e) => {
  e.preventDefault();
  const q = $("impact-input").value.trim();
  if (!q) return;
  history.replaceState(null, "", `#impact=${encodeURIComponent(q)}`);
  loadImpact(q);
};
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && state.sel) {
    for (const x of document.querySelectorAll(".item.sel")) x.classList.remove("sel");
    state.sel = null;
    applySelection();
  }
});
dark.addEventListener("change", drawFigure);

// ---------- 开始 ----------

(function start() {
  const h = decodeURIComponent(location.hash.slice(1));
  if (h.startsWith("impact")) {
    state.view = "impact";
    const q = h.startsWith("impact=") ? h.slice(7) : "";
    if (q) {
      $("impact-input").value = q;
      loadImpact(q);
    }
  } else if (h === "deps") state.view = "deps";
  render();
  refreshFolders().catch(() => {});
  loadStatus();
  loadDeps();
})();
