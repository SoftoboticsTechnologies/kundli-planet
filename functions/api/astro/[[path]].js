/*
 * Astrology API for the Kundli / Kundli Milan pages, backed by VedAstro
 * (https://vedastro.org/API.html). Anyone can call this URL directly, so the
 * VedAstro quota is protected by input validation and the edge cache below,
 * not by CORS. Add a Cloudflare rate-limit rule on /api/astro/* if abused.
 *
 * Routes (GET):
 *   /api/astro/GetTimezoneDST?latitude=&longitude=        -> { TimezoneOffset }
 *   /api/astro/Kundli?name=&day=&month=&year=&hour=&min=&lat=&lon=&tzone=&city=
 *       -> every Kundli section in one response (3 VedAstro calls)
 *   /api/astro/Milan?m_<same fields>&f_<same fields>       -> full matching report
 *
 * A section that fails comes back as null so only that card shows an error.
 * VEDASTRO_API_KEY (secret) lifts the free tier's 5 calls/minute limit:
 *   npx wrangler pages secret put VEDASTRO_API_KEY
 */
import {
  va, vaTime, vaNow, buildChart, astroDetails, lagnaChart, ashtakoot, rajjuDosha, vedhaDosha,
  manglik, manglikConclusion, kalsarpa, pitraDosh, sadeSati, SADE_SATI_REMEDIES, gemstones,
  rudraksha, dashas, numerology, nakshatraPrediction, parseLongitudes
} from "../../_lib/vedic.js";

export async function onRequestGet({ params, request, env }) {
  const endpoint = (Array.isArray(params.path) ? params.path : [params.path]).join("/");
  const q = new URL(request.url).searchParams;
  try {
    if (endpoint === "GetTimezoneDST") return await timezone(q);
    if (endpoint === "Kundli") {
      const p = person(q, "");
      if (!p) return bad();
      // Includes today's transits, so the cache key carries today's date.
      return await cached(request, "d=" + new Date().toISOString().slice(0, 10), 6 * 3600, async () => {
        await birthOffset(p);
        return kundli(env, p);
      });
    }
    if (endpoint === "Milan") {
      const m = person(q, "m_"), f = person(q, "f_");
      if (!(m && f)) return bad();
      return await cached(request, "", 30 * 86400, async () => {
        await Promise.all([birthOffset(m), birthOffset(f)]);
        return milan(env, m, f);
      });
    }
    return json(404, { Status: "error", error: "UNKNOWN_ENDPOINT" });
  } catch (err) {
    console.error("astro " + endpoint + " failed:", err && err.message);
    return json(502, { Status: "error", error: "UPSTREAM_FAILED" });
  }
}

// Same birth details -> same chart, so complete answers are kept in
// Cloudflare's edge cache and repeat views cost no VedAstro calls. Answers
// with a failed (null) section are not cached.
async function cached(request, keySuffix, ttl, compute) {
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const key = new Request(request.url + (keySuffix ? "&_" + keySuffix : ""), { method: "GET" });
  const hit = cache && await cache.match(key).catch(() => null);
  if (hit) return new Response(hit.body, { status: 200, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
  const data = await compute();
  const res = ok(data);
  if (cache && Object.values(data).every(v => v !== null)) {
    const copy = new Response(JSON.stringify({ Status: "success", Data: data }), {
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=" + ttl }
    });
    await cache.put(key, copy).catch(() => {});
  }
  return res;
}

// The page sends today's UTC offset for the birth place, which is an hour
// off for a birth in that place's other DST season (or before a zone
// change). Replace it with the offset in force at the birth moment, using
// the place's IANA zone. Keeps the page's value if the lookup fails.
async function birthOffset(p) {
  try {
    const tz = await zoneName(p.lat, p.lon);
    const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.min);
    let off = offsetAt(tz, wall);
    off = offsetAt(tz, wall - off * 3600000); // re-check at the real instant
    if (isFinite(off)) p.tzone = off;
  } catch (e) {
    console.error("birth timezone lookup failed, using page offset:", e.message);
  }
}

// UTC offset (hours) of an IANA zone at a UTC instant.
function offsetAt(tz, utcMs) {
  const parts = {};
  new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric"
  }).formatToParts(new Date(utcMs)).forEach(x => { parts[x.type] = +x.value; });
  const local = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
  return (local - Math.floor(utcMs / 60000) * 60000) / 3600000;
}

async function zoneName(lat, lon) {
  const url = "https://api.open-meteo.com/v1/forecast?" + new URLSearchParams({ latitude: lat, longitude: lon, timezone: "auto", forecast_days: 1 });
  const r = await fetch(url);
  const j = await r.json();
  if (!r.ok || !j.timezone || typeof j.utc_offset_seconds !== "number") throw new Error("timezone lookup failed");
  return j.timezone;
}

// Validates and parses one birth record; null if anything is out of range.
function person(q, prefix) {
  const num = (k, min, max) => {
    const v = Number(q.get(prefix + k));
    return q.get(prefix + k) !== null && q.get(prefix + k) !== "" && isFinite(v) && v >= min && v <= max ? v : NaN;
  };
  const p = {
    day: num("day", 1, 31), month: num("month", 1, 12), year: num("year", 1800, 2100),
    hour: num("hour", 0, 23), min: num("min", 0, 59),
    lat: num("lat", -90, 90), lon: num("lon", -180, 180), tzone: num("tzone", -12, 14),
    name: String(q.get(prefix + "name") || "").slice(0, 100),
    city: String(q.get(prefix + "city") || "").replace(/[^\p{L}\p{N} ,.'-]/gu, "").slice(0, 80)
  };
  for (const k of ["day", "month", "year", "hour", "min"]) if (!Number.isInteger(p[k])) return null;
  return [p.lat, p.lon, p.tzone].every(isFinite) ? p : null;
}

// Each section is computed independently; a failure becomes null.
const safe = fn => { try { return fn(); } catch (e) { console.error("section failed:", e.message); return null; } };
const value = r => (r.status === "fulfilled" ? r.value : (console.error(r.reason && r.reason.message), null));

async function chartFor(env, p) {
  const T = vaTime(p);
  const [allTime, allPlanets] = await Promise.all([
    va(env, "AllTimeData", { Time: T }),
    va(env, "AllPlanetData", { PlanetName: { Name: "All" }, Time: T })
  ]);
  return { allTime, chart: buildChart(allTime, allPlanets) };
}

async function kundli(env, p) {
  const [base, now] = await Promise.allSettled([
    chartFor(env, p),
    va(env, "AllPlanetLongitude", { Time: vaNow(p) })
  ]);
  if (base.status !== "fulfilled") throw base.reason;
  const { allTime, chart } = base.value;
  const lonNow = parseLongitudes(value(now));
  const birthMs = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.min) - p.tzone * 3600000;
  const dash = safe(() => dashas(chart.by.Moon.fullDegree, birthMs, p.tzone));
  return {
    astro: safe(() => astroDetails(chart, allTime)),
    planets: chart.rows,
    manglik: safe(() => manglik(chart, allTime.KujaDosaScore)),
    kalsarpa: safe(() => kalsarpa(allTime.KalaSarpaYoga)),
    pitraDosh: safe(() => pitraDosh(chart)),
    sadeSatiStatus: isFinite(lonNow.Saturn) ? safe(() => sadeSati(chart, lonNow.Saturn)) : null,
    sadeSatiRemedies: SADE_SATI_REMEDIES,
    majorDasha: dash && dash.majorDasha,
    currentDasha: dash && dash.currentDasha,
    gemstone: safe(() => gemstones(chart)),
    rudraksha: safe(() => rudraksha(chart)),
    numerology: safe(() => numerology(p)),
    nakshatraPrediction: isFinite(lonNow.Moon) ? safe(() => nakshatraPrediction(chart, lonNow.Moon)) : null
  };
}

// m = boy (person 1), f = girl (person 2), matching the page's order.
async function milan(env, m, f) {
  const [a, b] = await Promise.all([chartFor(env, m), chartFor(env, f)]);
  const male = manglik(a.chart, a.allTime.KujaDosaScore), female = manglik(b.chart, b.allTime.KujaDosaScore);
  const koots = ashtakoot(a.chart, b.chart);
  const manglikMatch = manglikConclusion(male, female);
  const rajju = rajjuDosha(a.chart, b.chart), vedha = vedhaDosha(a.chart, b.chart);
  const match = koots.conclusion.match && !!(manglikMatch && manglikMatch.match) && !rajju && !vedha;
  // Full avakahada details per person (the Milan PDF's comparison table reads these).
  const astro = c => astroDetails(c.chart, c.allTime);
  return {
    planets: { male_planet_details: a.chart.rows, female_planet_details: b.chart.rows },
    astro: { male_astro_details: astro(a), female_astro_details: astro(b) },
    dosha: {
      ashtakoota: { status: koots.conclusion.match, received_points: koots.total.received_points },
      manglik: { status: !!(manglikMatch && manglikMatch.match) },
      rajju_dosha: { status: rajju },
      vedha_dosha: { status: vedha },
      conclusion: {
        match,
        match_report: match
          ? "The Ashtakoot score, Manglik status, Rajju and Vedha all support this match."
          : "One or more checks (Ashtakoot score, Manglik status, Rajju or Vedha) do not support this match.",
        match_report_hi: match
          ? "अष्टकूट अंक, मांगलिक स्थिति, रज्जु और वेध सभी इस मिलान का समर्थन करते हैं।"
          : "एक या अधिक जांच (अष्टकूट अंक, मांगलिक स्थिति, रज्जु या वेध) इस मिलान का समर्थन नहीं करती।"
      }
    },
    ashtakoot: koots,
    manglik: { male, female, conclusion: manglikMatch },
    chartMale: lagnaChart(a.chart),
    chartFemale: lagnaChart(b.chart)
  };
}

// Current UTC offset for a coordinate (Open-Meteo, free, no key).
async function timezone(q) {
  const lat = Number(q.get("latitude")), lon = Number(q.get("longitude"));
  if (!(isFinite(lat) && isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) return bad();
  const url = "https://api.open-meteo.com/v1/forecast?" + new URLSearchParams({ latitude: lat, longitude: lon, timezone: "auto", forecast_days: 1 });
  const r = await fetch(url);
  const j = await r.json();
  if (!r.ok || typeof j.utc_offset_seconds !== "number") throw new Error("timezone lookup failed");
  return ok({ TimezoneOffset: j.utc_offset_seconds / 3600, timezone: j.timezone });
}

const ok = data => json(200, { Status: "success", Data: data });
const bad = () => json(400, { Status: "error", error: "INVALID_INPUT" });

function json(status, obj) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }
  });
}
