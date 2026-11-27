/*
 * Server-side relay for the Astroyogi VedicPanchang API.
 *
 * The browser can't call cmsch.astroyogi.com directly: that host only returns
 * an Access-Control-Allow-Origin for astroyogi.com, so cross-origin calls from
 * kundliplanet.com are blocked by the browser (CORS). This Pages Function runs
 * on the server, where CORS does not apply, so it can forward the call and
 * present an astroyogi.com Origin/Referer the upstream expects.
 *
 * Route: /api/astro/<Endpoint>?<query>  ->  https://cmsch.astroyogi.com/api/VedicPanchang/<Endpoint>?<query>
 * Example: /api/astro/GetTimezoneDST?latitude=19.07&longitude=72.88
 */

var UPSTREAM_BASE = "https://cmsch.astroyogi.com/api/VedicPanchang/";
var SPOOF_ORIGIN = "https://www.astroyogi.com";

export async function onRequestGet({ params, request }) {
  // params.path is the array of path segments after /api/astro/
  var segments = Array.isArray(params.path) ? params.path : [params.path];
  var endpoint = segments.join("/");

  if (!endpoint) {
    return json(400, { error: "MISSING_ENDPOINT" });
  }

  var incoming = new URL(request.url);
  var upstreamUrl = UPSTREAM_BASE + endpoint + incoming.search;

  var upstreamResp;
  try {
    upstreamResp = await fetch(upstreamUrl, {
      method: "GET",
      headers: {
        // Present ourselves as the astroyogi site so the upstream answers.
        "Origin": SPOOF_ORIGIN,
        "Referer": SPOOF_ORIGIN + "/",
        "Accept": "application/json, text/plain, */*",
        "User-Agent": request.headers.get("user-agent") || "Mozilla/5.0"
      }
    });
  } catch (err) {
    return json(502, { error: "UPSTREAM_UNREACHABLE" });
  }

  var body = await upstreamResp.text();
  var contentType = upstreamResp.headers.get("content-type") || "application/json; charset=utf-8";

  // Return the upstream payload to our own page. Same-origin, so no CORS needed,
  // but set a permissive header anyway in case the page is served from a
  // different subdomain during testing.
  return new Response(body, {
    status: upstreamResp.status,
    headers: {
      "content-type": contentType,
      "cache-control": "no-store",
      "access-control-allow-origin": "*"
    }
  });
}

function json(status, obj) {
  return new Response(JSON.stringify(obj), {
    status: status,
    headers: { "content-type": "application/json; charset=utf-8" }
  });
}
