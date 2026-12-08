// AIDC Revenue Simulator — Cloudflare Worker
//
// 역할
//   1. scheduled: 매일 23:00 UTC(08:00 KST)에 silicondata.com의 GPU 모델별 임대단가 표를 읽어
//      D1 데이터베이스(rental_prices 테이블)에 날짜별로 저장(upsert)한다.
//   2. fetch:     /api/{model}?range=latest|30d|all 로 저장된 일별 단가를 JSON으로 돌려준다.
//                 /api/presets 는 기기 간에 공유되는 프리셋 저장소(D1 presets 테이블)다.
//                 그 외 경로는 public/ 폴더의 정적 자산(index.html, 폰트)을 그대로 서빙한다.
//
// 바인딩(wrangler.jsonc): DB = D1 `aidc-simulator-prices`, ASSETS = public/ 정적 자산(폰트).
//
// 시뮬레이터 화면(index.html)은 정적 자산이 아니라 이 모듈에 텍스트로 포함해 Worker가 직접 서빙한다.
// (정적 자산 업로드는 일회용 JWT 인증을 쓰는데, Claude 작업 환경의 프록시가 그 헤더를 API 토큰으로
//  덮어써 자산 갱신이 불가능하다. 코드에 포함하면 Worker 스크립트 업로드만으로 화면이 갱신된다.)

import INDEX_HTML from "./index.html";

const FIRST_DATE = "2026-11-04";
const SOURCE = "https://www.silicondata.com/products/silicon-index/";
const MODELS = ["h100", "h200", "a100", "b200", "b300"];
const DAY = 864e5;
const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);

// 원본 페이지에서 "<MODEL> rental price trend — daily readings in USD/hr" 표(Neo-Cloud 구간)를 찾아
// 날짜 → 센트 단위 가격 Map으로 바꾼다. 형식이 조금이라도 다르면 저장하지 않고 예외를 던진다.
async function readPrices(response, today, model) {
  let table;
  let row;
  const matches = [];
  const expectedTitle = model.toUpperCase() + " rental price trend";
  const expectedCaption = new RegExp("^" + expectedTitle + "\\s*[\u2014\u2013-]\\s*daily readings in USD\\s*/hr$", "i");
  let neoDescription = false;
  let description = "";
  const cellText = (index) => ({
    element() {
      if (row) row[index] = "";
    },
    text(chunk) {
      if (row) row[index] += chunk.text;
    }
  });
  const transformed = new HTMLRewriter().on("section p", {
    element(el) {
      description = "";
      el.onEndTag(() => {
        if (description.startsWith(expectedTitle) && /neo-cloud segment/i.test(description)) neoDescription = true;
      });
    },
    text(chunk) {
      description += chunk.text;
    }
  }).on("table", { element(el) {
    table = { caption: "", rows: [] };
    el.onEndTag(() => {
      if (expectedCaption.test(table.caption.trim())) {
        matches.push(table.rows);
      }
      table = void 0;
    });
  } }).on("table caption", { text(chunk) {
    if (table) table.caption += chunk.text;
  } }).on("table tbody tr", { element(el) {
    row = [];
    el.onEndTag(() => {
      if (table) table.rows.push(row);
      row = void 0;
    });
  } }).on("table tbody tr th", cellText(0)).on("table tbody tr td", cellText(1)).transform(response);
  await transformed.body.pipeTo(new WritableStream({ write() {
  } }));
  if (!neoDescription || matches.length !== 1 || !matches[0].length) throw new Error("Missing Neo-Cloud USD/hour table for " + model);
  const prices = new Map();
  for (const cells of matches[0]) {
    const found = /^([A-Z][a-z]{2}) (\d{1,2}), (\d{4})$/.exec(cells[0]?.trim());
    const amount = cells[1]?.trim();
    if (!found || !MONTHS.includes(found[1]) || !/^\d+(?:\.\d{1,2})?$/.test(amount || "")) throw new Error("Invalid GPU price row");
    const month = MONTHS.indexOf(found[1]);
    const date = iso(Date.UTC(+found[3], month, +found[2]));
    if (Number(date.slice(-2)) !== +found[2] || date > today) throw new Error("Invalid GPU date");
    if (date < FIRST_DATE) continue;
    const cents = Math.round(Number(amount) * 100);
    if (!Number.isSafeInteger(cents) || cents <= 0 || prices.has(date)) throw new Error("Invalid or duplicate observation");
    prices.set(date, cents);
  }
  if (!prices.size) throw new Error("No GPU prices within archive period");
  return prices;
}

// 모델 하나의 원본 페이지를 받아 D1에 반영한다. 값이 바뀐 날짜만 UPDATE 된다.
async function collect(env, now, model) {
  const response = await fetch(SOURCE + model, {
    headers: { Accept: "text/html", "User-Agent": "AIDC-Simulator/1.0 (+https://aidc-simulator.sunjinfuture2.workers.dev/)" },
    signal: AbortSignal.timeout(25e3),
    cache: "no-store"
  });
  if (!response.ok || !response.headers.get("content-type")?.includes("text/html")) {
    throw new Error(model + " source HTTP " + response.status);
  }
  const prices = await readPrices(response, iso(now + 9 * 36e5), model);
  const upsert = env.DB.prepare(
    "INSERT INTO rental_prices (model, price_date, usd_cents) VALUES (?, ?, ?) ON CONFLICT(model, price_date) DO UPDATE SET usd_cents=excluded.usd_cents WHERE usd_cents <> excluded.usd_cents"
  );
  await env.DB.batch(Array.from(prices, ([date, cents]) => upsert.bind(model, date, cents)));
  console.info(model + " source observations", prices.size);
  return prices.size;
}

// 프리셋 공유 저장소: 어느 기기에서 열어도 같은 프리셋 목록이 보이도록 D1(presets 테이블)에 보관한다.
//   GET    /api/presets        목록
//   PUT    /api/presets/{id}   생성·이름 변경·덮어쓰기 (본문: { name, data, savedAt })
//   DELETE /api/presets/{id}   삭제
// 로그인 절차가 없으므로 주소를 아는 사람은 누구나 읽고 고칠 수 있다.
const PRESET_MAX_BYTES = 400 * 1024;
const PRESET_MAX_COUNT = 200;
async function presetsApi(request, env, url) {
  const headers = { "Cache-Control": "no-store" };
  const id = url.pathname.slice("/api/presets".length).replace(/^\//, "");
  if (!id) {
    if (request.method !== "GET") return new Response(null, { status: 405, headers: { ...headers, Allow: "GET" } });
    const { results } = await env.DB.prepare("SELECT id, name, data, saved_at FROM presets ORDER BY created_at, id").all();
    const presets = [];
    for (const r of results) {
      try { presets.push({ id: r.id, name: r.name, savedAt: r.saved_at, data: JSON.parse(r.data) }); } catch { /* 깨진 행은 건너뜀 */ }
    }
    return Response.json({ presets }, { headers });
  }
  if (!/^[a-z0-9]{4,40}$/.test(id)) return new Response(null, { status: 400, headers });
  if (request.method === "DELETE") {
    await env.DB.prepare("DELETE FROM presets WHERE id = ?").bind(id).run();
    return Response.json({ ok: true }, { headers });
  }
  if (request.method !== "PUT") return new Response(null, { status: 405, headers: { ...headers, Allow: "PUT, DELETE" } });
  const text = await request.text();
  if (text.length > PRESET_MAX_BYTES) return new Response(null, { status: 413, headers });
  let body;
  try { body = JSON.parse(text); } catch { return new Response(null, { status: 400, headers }); }
  const name = String(body?.name ?? "").trim().slice(0, 40);
  if (!name || !body.data || typeof body.data !== "object" || Array.isArray(body.data)) return new Response(null, { status: 400, headers });
  const savedAt = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(body.savedAt || "") ? body.savedAt : new Date().toISOString();
  const exists = await env.DB.prepare("SELECT 1 FROM presets WHERE id = ?").bind(id).first();
  if (!exists) {
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM presets").first("n");
    if (count >= PRESET_MAX_COUNT) return new Response(null, { status: 409, headers });
  }
  await env.DB.prepare(
    "INSERT INTO presets (id, name, data, saved_at, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, data=excluded.data, saved_at=excluded.saved_at"
  ).bind(id, name, JSON.stringify(body.data), savedAt, Date.now()).run();
  return Response.json({ ok: true }, { headers });
}

// 시뮬레이터 화면. 정적 자산 서빙과 같은 캐시 정책(재검증 필수)과 ETag/304를 제공한다.
let indexEtag;
async function serveIndex(request) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  if (!indexEtag) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(INDEX_HTML));
    indexEtag = '"' + Array.from(new Uint8Array(digest).slice(0, 16), (b) => b.toString(16).padStart(2, "0")).join("") + '"';
  }
  const headers = {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "public, max-age=0, must-revalidate",
    ETag: indexEtag
  };
  if (request.headers.get("If-None-Match") === indexEtag) return new Response(null, { status: 304, headers });
  return new Response(request.method === "HEAD" ? null : INDEX_HTML, { headers });
}

export default {
  async scheduled(event, env) {
    const results = await Promise.allSettled(MODELS.map((model) => collect(env, event.scheduledTime, model)));
    const failures = results.flatMap((result, i) => result.status === "rejected" ? [MODELS[i] + ": " + result.reason] : []);
    if (failures.length) throw new Error(failures.join("; "));
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/index.html") {
      const to = new URL(url);
      to.pathname = "/";
      return Response.redirect(to.href, 307);
    }
    if (url.pathname === "/") return serveIndex(request);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    if (url.pathname === "/api/presets" || url.pathname.startsWith("/api/presets/")) return presetsApi(request, env, url);
    const model = url.pathname.slice("/api/".length);
    if (!MODELS.includes(model)) return new Response(null, { status: 404 });
    const headers = { "Cache-Control": "no-store" };
    if (request.method !== "GET") return new Response(null, { status: 405, headers: { ...headers, Allow: "GET" } });
    const range = url.searchParams.get("range") || "all";
    if (range === "latest") {
      const today = iso(Date.now() + 9 * 36e5);
      const { results: rows } = await env.DB.prepare(
        "SELECT price_date AS date, usd_cents / 100.0 AS price FROM rental_prices WHERE model = ? AND price_date BETWEEN ? AND ? ORDER BY price_date DESC LIMIT 1"
      ).bind(model, FIRST_DATE, today).all();
      return Response.json({ rows }, { headers });
    }
    if (!["30d", "all"].includes(range)) return new Response(null, { status: 400, headers });
    const now = Date.now() + 9 * 36e5;
    const cutoff = iso(now - 29 * DAY);
    const from = range === "30d" && cutoff > FIRST_DATE ? cutoff : FIRST_DATE;
    const { results: rows } = await env.DB.prepare(
      "SELECT price_date AS date, usd_cents / 100.0 AS price FROM rental_prices WHERE model = ? AND price_date BETWEEN ? AND ? ORDER BY price_date"
    ).bind(model, from, iso(now)).all();
    return Response.json({ from, to: rows.at(-1)?.date || iso(now), rows }, { headers });
  }
};
