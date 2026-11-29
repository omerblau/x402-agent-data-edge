const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

function build402(resourceUrl, description, amount, payTo) {
  return {
    x402Version: 1,
    error: "Payment Required",
    accepts: [
      {
        scheme: "exact",
        network: "eip155:8453",
        maxAmountRequired: String(amount),
        resource: resourceUrl,
        description,
        mimeType: "application/json",
        payTo,
        maxTimeoutSeconds: 60,
        asset: BASE_USDC,
        extra: { name: "USD Coin", version: "2" },
      },
    ],
    extensions: { bazaar: { discoverable: true, category: "data-api" } },
  };
}

async function verifyAndSettle(facilitatorUrl, paymentHeader, reqs) {
  try {
    const paymentPayload = JSON.parse(atob(paymentHeader));
    const vRes = await fetch(`${facilitatorUrl}/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paymentPayload, paymentRequirements: reqs }),
    });
    const vJson = await vRes.json();
    if (!vRes.ok || !vJson.isValid) return { ok: false, reason: vJson.invalidReason || "Invalid payment" };
    const sRes = await fetch(`${facilitatorUrl}/settle`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ paymentPayload, paymentRequirements: reqs }),
    });
    const sJson = await sRes.json();
    if (!sRes.ok || !sJson.success) return { ok: false, reason: sJson.errorReason || "Settlement failed" };
    return { ok: true, tx: sJson.transaction };
  } catch (e) {
    return { ok: false, reason: e.message };
  }
}

async function fetchJobs(q = "", limit = 25) {
  const [remotiveRes, arbeitRes] = await Promise.all([
    fetch("https://remotive.com/api/remote-jobs?limit=50"),
    fetch("https://www.arbeitnow.com/api/job-board-api"),
  ]);
  const remotive = remotiveRes.ok ? (await remotiveRes.json()).jobs || [] : [];
  const arbeit = arbeitRes.ok ? (await arbeitRes.json()).data || [] : [];
  const ql = q.toLowerCase();
  const jobs = [
    ...remotive.map((j) => ({
      source: "remotive",
      company: j.company_name,
      title: j.title,
      location: j.candidate_required_location || "Remote",
      postedAt: j.publication_date,
      applyUrl: j.url,
    })),
    ...arbeit.slice(0, 50).map((j) => ({
      source: "arbeitnow",
      company: j.company_name,
      title: j.title,
      location: j.location || (j.remote ? "Remote" : ""),
      postedAt: j.created_at ? new Date(j.created_at * 1000).toISOString() : null,
      applyUrl: j.url,
    })),
  ]
    .filter((j) => !ql || `${j.title} ${j.company} ${j.location}`.toLowerCase().includes(ql))
    .slice(0, Math.min(limit, 100));
  return { count: jobs.length, jobs };
}

async function fetchNews(q = "AI agents", limit = 20) {
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`;
  const res = await fetch(url, { headers: { "User-Agent": "x402-agent-data-edge/1.0" } });
  if (!res.ok) return { count: 0, items: [] };
  const xml = await res.text();
  const items = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    const b = m[1];
    const title = (b.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || "").replace(/<!\[CDATA\[|\]\]>/g, "").trim();
    const link = (b.match(/<link>([\s\S]*?)<\/link>/i)?.[1] || "").trim();
    const pubDate = (b.match(/<pubDate>([\s\S]*?)<\/pubDate>/i)?.[1] || "").trim();
    if (title && link) items.push({ title, link, publishedAt: pubDate });
    if (items.length >= Math.min(limit, 50)) break;
  }
  return { count: items.length, items };
}

async function fetchAppStoreReviews(appId = "1232780281", country = "us", page = 1) {
  const url = `https://itunes.apple.com/${encodeURIComponent(country)}/rss/customerreviews/page=${page}/id=${encodeURIComponent(appId)}/sortby=mostrecent/json`;
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) return { count: 0, reviews: [] };
  const d = await res.json();
  const entries = Array.isArray(d?.feed?.entry) ? d.feed.entry : [];
  const reviews = entries
    .filter((e) => e && e.author && e["im:rating"])
    .map((e) => ({
      author: e.author?.name?.label || "",
      rating: Number(e["im:rating"]?.label || 0),
      version: e["im:version"]?.label || "",
      title: e.title?.label || "",
      content: e.content?.label || "",
      updatedAt: e.updated?.label || null,
    }));
  return { appId, country, count: reviews.length, reviews };
}

async function validateEmailEdge(email = "") {
  const clean = email.trim().toLowerCase();
  const validSyntax = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(clean);
  if (!validSyntax) return { email: clean, validSyntax: false, hasMx: false, status: "invalid_syntax" };
  const domain = clean.split("@")[1];
  const mxRes = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(domain)}&type=MX`, {
    headers: { Accept: "application/dns-json" },
  });
  const mxJson = mxRes.ok ? await mxRes.json() : {};
  const mx = (mxJson.Answer || []).map((a) => a.data);
  return {
    email: clean,
    validSyntax: true,
    domain,
    hasMx: mx.length > 0,
    mxRecords: mx,
    status: mx.length > 0 ? "valid" : "undeliverable_no_mx",
  };
}

export default {
  async fetch(request, env = {}) {
    const url = new URL(request.url);
    const payTo = env.USDC_PAY_TO || "0x49d445c472e3af8c149D9d36B16C84b7dB30B70b";
    const facilitator = env.X402_FACILITATOR || "https://x402.org/facilitator";

    if (url.pathname === "/health") {
      return Response.json({ ok: true, network: "eip155:8453", payTo });
    }
    if (url.pathname === "/catalog") {
      return Response.json({
        service: "x402-agent-data-edge",
        payTo,
        routes: ["/v1/jobs", "/v1/news", "/v1/il-opendata", "/v1/appstore", "/v1/validate-email"],
      });
    }

    const routes = {
      "/v1/jobs": { amt: "5000", desc: "Normalized live tech & remote jobs" },
      "/v1/news": { amt: "2000", desc: "Structured Google News RSS articles" },
      "/v1/il-opendata": { amt: "5000", desc: "Israel data.gov.il open dataset search" },
      "/v1/appstore": { amt: "2000", desc: "Apple App Store customer reviews & ratings" },
      "/v1/validate-email": { amt: "1000", desc: "Live email syntax + Cloudflare DNS MX check" },
    };
    const meta = routes[url.pathname];
    if (!meta) return Response.json({ error: "Not Found" }, { status: 404 });

    const rapidSecret = env.RAPIDAPI_SECRET;
    const isRapid = Boolean(rapidSecret && request.headers.get("X-RapidAPI-Proxy-Secret") === rapidSecret);
    const xPayment = request.headers.get("X-PAYMENT");
    const challenge = build402(url.toString(), meta.desc, meta.amt, payTo);

    if (!isRapid) {
      if (!xPayment) return Response.json(challenge, { status: 402 });
      const settled = await verifyAndSettle(facilitator, xPayment, challenge.accepts[0]);
      if (!settled.ok) return Response.json({ ...challenge, error: settled.reason }, { status: 402 });
    }

    if (url.pathname === "/v1/jobs") {
      return Response.json(await fetchJobs(url.searchParams.get("q") || "", Number(url.searchParams.get("limit") || 25)));
    }
    if (url.pathname === "/v1/news") {
      return Response.json(await fetchNews(url.searchParams.get("q") || "AI agents", Number(url.searchParams.get("limit") || 15)));
    }
    if (url.pathname === "/v1/appstore") {
      return Response.json(
        await fetchAppStoreReviews(
          url.searchParams.get("appId") || "1232780281",
          url.searchParams.get("country") || "us",
          Number(url.searchParams.get("page") || 1)
        )
      );
    }
    if (url.pathname === "/v1/validate-email") {
      return Response.json(await validateEmailEdge(url.searchParams.get("email") || ""));
    }
    const q = url.searchParams.get("q") || "חברות";
    const r = await fetch(`https://data.gov.il/api/3/action/package_search?q=${encodeURIComponent(q)}&rows=10`);
    const d = await r.json();
    return Response.json({ count: d.result?.count || 0, results: d.result?.results || [] });
  },
};
