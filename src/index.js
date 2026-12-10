const BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

// x402 v1 uses short network names ("base"); CAIP-2 ids ("eip155:8453") are v2-only.
// Default facilitator: PayAI (free, no API key, supports Base mainnet v1 "exact").
// NOTE: https://x402.org/facilitator only supports testnets (base-sepolia) — never use it for mainnet.
const X402_NETWORK = "base";
const DEFAULT_FACILITATOR = "https://facilitator.payai.network";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "X-PAYMENT, PAYMENT-SIGNATURE, Content-Type, X-RapidAPI-Proxy-Secret, Mcp-Session-Id",
  "Access-Control-Expose-Headers": "X-PAYMENT-RESPONSE, PAYMENT-RESPONSE, PAYMENT-REQUIRED, Mcp-Session-Id",
};

function json(body, status = 200, extraHeaders = {}) {
  return Response.json(body, { status, headers: { ...CORS_HEADERS, ...extraHeaders } });
}

function buildBazaarExtension(meta) {
  const exampleQueryParams = Object.fromEntries(new URLSearchParams((meta.params || "").replace(/^\?/, "")));
  const queryProps = {};
  const requiredParams = [];
  for (const [name, spec] of Object.entries(meta.query || {})) {
    queryProps[name] = { type: spec.type, description: spec.description };
    if (spec.required) requiredParams.push(name);
  }
  const outputSchema = meta.output || { type: "object" };
  return {
    bazaar: {
      discoverable: true,
      category: "data-api",
      info: {
        input: {
          type: "http",
          method: "GET",
          queryParams: exampleQueryParams,
        },
        output: {
          type: "json",
          example: outputSchema,
        },
      },
      schema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          input: {
            type: "object",
            properties: {
              type: { type: "string", const: "http" },
              method: { type: "string", const: "GET" },
              queryParams: {
                type: "object",
                properties: queryProps,
                ...(requiredParams.length ? { required: requiredParams } : {}),
              },
            },
            required: ["type", "method"],
          },
          output: outputSchema,
        },
        required: ["input", "output"],
      },
    },
  };
}

function build402(resourceUrl, meta, payTo) {
  return {
    x402Version: 1,
    error: "Payment Required",
    accepts: [
      {
        scheme: "exact",
        network: X402_NETWORK,
        maxAmountRequired: String(meta.amt),
        resource: resourceUrl,
        description: meta.desc,
        mimeType: "application/json",
        payTo,
        maxTimeoutSeconds: 60,
        asset: BASE_USDC,
        outputSchema: {
          input: { type: "http", method: "GET", discoverable: true, queryParams: meta.query || {} },
          output: meta.output || { type: "object" },
        },
        extra: { name: "USD Coin", version: "2" },
      },
    ],
    extensions: buildBazaarExtension(meta),
  };
}

function build402V2(resourceUrl, meta, payTo) {
  return {
    x402Version: 2,
    resource: {
      url: resourceUrl,
      description: meta.desc,
      mimeType: "application/json",
    },
    accepts: [
      {
        scheme: "exact",
        network: "eip155:8453",
        asset: BASE_USDC,
        amount: String(meta.amt),
        payTo,
        maxTimeoutSeconds: 300,
        extra: { name: "USD Coin", version: "2" },
      },
    ],
    extensions: buildBazaarExtension(meta),
  };
}

function toBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function decodePayment(paymentHeader) {
  return JSON.parse(atob(paymentHeader));
}

async function facilitatorCall(facilitatorUrl, op, paymentPayload, reqs, version = 1) {
  const res = await fetch(`${facilitatorUrl}/${op}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ x402Version: version, paymentPayload, paymentRequirements: reqs }),
  });
  let body = {};
  try {
    body = await res.json();
  } catch {}
  return { ok: res.ok, body };
}

async function verifyPayment(facilitatorUrl, paymentPayload, reqs, version = 1) {
  try {
    const v = await facilitatorCall(facilitatorUrl, "verify", paymentPayload, reqs, version);
    if (!v.ok || !v.body.isValid) return { ok: false, reason: v.body.invalidReason || "Invalid payment" };
    return { ok: true, payer: v.body.payer };
  } catch (e) {
    return { ok: false, reason: e.message };
  }
}

async function settlePayment(facilitatorUrl, paymentPayload, reqs, version = 1) {
  try {
    const s = await facilitatorCall(facilitatorUrl, "settle", paymentPayload, reqs, version);
    if (!s.ok || !s.body.success) return { ok: false, reason: s.body.errorReason || "Settlement failed" };
    return { ok: true, tx: s.body.transaction, network: s.body.network || (version === 2 ? "eip155:8453" : X402_NETWORK), payer: s.body.payer };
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

async function fetchSeoAudit(targetUrl = "https://www.iana.org/domains/reserved") {
  const res = await fetch(targetUrl, { headers: { "User-Agent": "x402-agent-data-edge/1.0" } });
  const html = await res.text();
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "").replace(/\s+/g, " ").trim();
  const metaDesc = (
    html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i)?.[1] ||
    html.match(/<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i)?.[1] ||
    ""
  ).trim();
  const h1Count = [...html.matchAll(/<h1[^>]*>/gi)].length;
  return { url: res.url || targetUrl, statusCode: res.status, title, metaDescription: metaDesc, h1Count };
}

async function fetchHn(q = "ai agents", limit = 20) {
  const res = await fetch(`https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(q)}&tags=story&hitsPerPage=${Math.min(limit, 50)}`);
  if (!res.ok) return { count: 0, hits: [] };
  const d = await res.json();
  const hits = (d.hits || []).map((h) => ({
    objectID: h.objectID,
    title: h.title,
    url: h.url,
    hnUrl: `https://news.ycombinator.com/item?id=${h.objectID}`,
    points: h.points || 0,
    author: h.author || "",
  }));
  return { count: hits.length, hits };
}

async function fetchSecFilings(q = '"Form D"', forms = "D", limit = 15) {
  const res = await fetch(
    `https://efts.sec.gov/LATEST/search-index?q=${encodeURIComponent(q)}&forms=${encodeURIComponent(forms)}`,
    { headers: { "User-Agent": "AgentDataLabs omerblau@gmail.com", Accept: "application/json" } }
  );
  if (!res.ok) return { count: 0, filings: [] };
  const d = await res.json();
  const filings = (d.hits?.hits || []).slice(0, Math.min(limit, 50)).map((h) => ({
    id: h._id,
    form: h._source?.form || "",
    fileDate: h._source?.file_date || "",
    displayNames: h._source?.display_names || [],
    ciks: h._source?.ciks || [],
  }));
  return { count: filings.length, filings };
}

async function fetchPodcasts(q = "artificial intelligence", limit = 15) {
  const res = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(q)}&entity=podcast&limit=${Math.min(limit, 50)}`);
  if (!res.ok) return { count: 0, podcasts: [] };
  const d = await res.json();
  const podcasts = (d.results || []).map((p) => ({
    podcastId: String(p.trackId || ""),
    title: p.collectionName || "",
    author: p.artistName || "",
    feedUrl: p.feedUrl || "",
    genre: p.primaryGenreName || "",
  }));
  return { count: podcasts.length, podcasts };
}

async function fetchIlOpenData(q = "חברות", rows = 10) {
  const r = await fetch(`https://data.gov.il/api/3/action/package_search?q=${encodeURIComponent(q)}&rows=${Math.min(rows, 50)}`);
  if (!r.ok) return { count: 0, results: [] };
  const d = await r.json();
  return { count: d.result?.count || 0, results: d.result?.results || [] };
}

function decodeHtmlEntities(str) {
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ");
}

async function fetchMarkdown(targetUrl = "https://www.iana.org/domains/reserved", maxChars = 12000) {
  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch {
    throw new Error("Invalid URL");
  }
  if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("Only http(s) URLs are supported");
  if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|\[::1\])/i.test(parsed.hostname)) {
    throw new Error("Private network hosts are not allowed");
  }
  const res = await fetch(parsed.toString(), { headers: { "User-Agent": "x402-agent-data-edge/1.0", Accept: "text/html,application/xhtml+xml,text/plain" } });
  if (!res.ok) throw new Error(`Target returned HTTP ${res.status}`);
  const html = await res.text();
  const title = decodeHtmlEntities((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "").replace(/\s+/g, " ").trim());
  const description = decodeHtmlEntities(
    (
      html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i)?.[1] ||
      html.match(/<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i)?.[1] ||
      ""
    ).trim()
  );
  const canonical = html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']*)["']/i)?.[1] || parsed.toString();
  const body = html.match(/<main[^>]*>([\s\S]*?)<\/main>/i)?.[1] || html.match(/<article[^>]*>([\s\S]*?)<\/article>/i)?.[1] || html.match(/<body[^>]*>([\s\S]*?)<\/body>/i)?.[1] || html;
  let md = body
    .replace(/<(script|style|noscript|svg|nav|footer|iframe)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, lvl, txt) => `\n\n${"#".repeat(Number(lvl))} ${txt.replace(/<[^>]+>/g, "").trim()}\n\n`)
    .replace(/<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href, txt) => {
      const cleanTxt = txt.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
      return cleanTxt ? `[${cleanTxt}](${href})` : "";
    })
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, txt) => `\n- ${txt.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim()}`)
    .replace(/<(p|div|br|tr|section)[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  md = decodeHtmlEntities(md)
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const limit = Math.min(Math.max(Number(maxChars) || 12000, 500), 30000);
  const truncated = md.length > limit;
  const markdown = truncated ? md.slice(0, limit) : md;
  const wordCount = markdown ? markdown.split(/\s+/).length : 0;
  return { url: parsed.toString(), statusCode: res.status, title, description, canonical, wordCount, truncated, markdown };
}

async function dohQuery(name, type) {
  const res = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${encodeURIComponent(type)}`, {
    headers: { Accept: "application/dns-json" },
  });
  if (!res.ok) return [];
  const d = await res.json();
  return (d.Answer || []).map((a) => a.data);
}

async function fetchDomainIntel(rawDomain = "stripe.com") {
  const domain = rawDomain.trim().toLowerCase().replace(/^https?:\/\//, "").split("/")[0].replace(/\.$/, "");
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(domain)) throw new Error("Invalid domain");
  const [a, aaaa, mx, txt, ns, dmarcTxt, rdap] = await Promise.all([
    dohQuery(domain, "A"),
    dohQuery(domain, "AAAA"),
    dohQuery(domain, "MX"),
    dohQuery(domain, "TXT"),
    dohQuery(domain, "NS"),
    dohQuery(`_dmarc.${domain}`, "TXT"),
    fetch(`https://rdap.org/domain/${encodeURIComponent(domain)}`, { headers: { Accept: "application/rdap+json" } })
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null),
  ]);
  const spf = txt.find((t) => /v=spf1/i.test(t)) || null;
  const dmarc = dmarcTxt.find((t) => /v=dmarc1/i.test(t)) || null;
  const events = Object.fromEntries((rdap?.events || []).map((e) => [e.eventAction, e.eventDate]));
  return {
    domain,
    dns: { a, aaaa, mx, ns, txt },
    emailSecurity: { hasMx: mx.length > 0, hasSpf: Boolean(spf), spf, hasDmarc: Boolean(dmarc), dmarc },
    rdap: rdap
      ? {
          status: rdap.status || [],
          registeredAt: events.registration || null,
          expiresAt: events.expiration || null,
          lastChangedAt: events["last changed"] || null,
        }
      : null,
  };
}

async function fetchGithubRepos(q = "mcp server", sort = "stars", limit = 15) {
  const safeSort = ["stars", "forks", "updated"].includes(sort) ? sort : "stars";
  const perPage = Math.min(Math.max(Number(limit) || 15, 1), 30);
  const res = await fetch(`https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=${safeSort}&order=desc&per_page=${perPage}`, {
    headers: { "User-Agent": "x402-agent-data-edge/1.0", Accept: "application/vnd.github+json" },
  });
  if (!res.ok) throw new Error(`GitHub API returned HTTP ${res.status}`);
  const d = await res.json();
  const repos = (d.items || []).map((r) => ({
    fullName: r.full_name,
    description: r.description || "",
    url: r.html_url,
    language: r.language || null,
    stars: r.stargazers_count || 0,
    forks: r.forks_count || 0,
    openIssues: r.open_issues_count || 0,
    license: r.license?.spdx_id || null,
    topics: r.topics || [],
    updatedAt: r.pushed_at || r.updated_at || null,
  }));
  return { totalCount: d.total_count || 0, count: repos.length, repos };
}

async function fetchArxivPapers(q = "ai agents", limit = 15) {
  const maxResults = Math.min(Math.max(Number(limit) || 15, 1), 30);
  const url = `https://export.arxiv.org/api/query?search_query=all:${encodeURIComponent(q)}&start=0&max_results=${maxResults}&sortBy=submittedDate&sortOrder=descending`;
  const res = await fetch(url, { headers: { "User-Agent": "x402-agent-data-edge/1.0" } });
  if (!res.ok) throw new Error(`arXiv API returned HTTP ${res.status}`);
  const xml = await res.text();
  const papers = [];
  for (const m of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/gi)) {
    const b = m[1];
    const absUrl = (b.match(/<id>([\s\S]*?)<\/id>/i)?.[1] || "").trim();
    const id = absUrl.split("/abs/")[1] || absUrl;
    const title = decodeHtmlEntities((b.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || "").replace(/\s+/g, " ").trim());
    const summary = decodeHtmlEntities((b.match(/<summary>([\s\S]*?)<\/summary>/i)?.[1] || "").replace(/\s+/g, " ").trim());
    const published = (b.match(/<published>([\s\S]*?)<\/published>/i)?.[1] || "").trim();
    const updated = (b.match(/<updated>([\s\S]*?)<\/updated>/i)?.[1] || "").trim();
    const authors = [...b.matchAll(/<author>\s*<name>([\s\S]*?)<\/name>/gi)].map((a) => a[1].trim());
    const categories = [...b.matchAll(/<category[^>]+term=["']([^"']+)["']/gi)].map((c) => c[1]);
    const pdfUrl = b.match(/<link[^>]+title=["']pdf["'][^>]+href=["']([^"']+)["']/i)?.[1] || absUrl.replace("/abs/", "/pdf/");
    if (title) papers.push({ id, title, summary, authors, published, updated, categories, absUrl, pdfUrl });
  }
  return { count: papers.length, papers };
}

async function fetchFxRates(base = "USD", symbols = "EUR,GBP,ILS,JPY") {
  const b = base.trim().toUpperCase().replace(/[^A-Z]/g, "") || "USD";
  const s = symbols.trim().toUpperCase().replace(/[^A-Z,]/g, "");
  const qs = s ? `?base=${encodeURIComponent(b)}&symbols=${encodeURIComponent(s)}` : `?base=${encodeURIComponent(b)}`;
  const res = await fetch(`https://api.frankfurter.dev/v1/latest${qs}`, { headers: { "User-Agent": "x402-agent-data-edge/1.0" } });
  if (!res.ok) throw new Error(`FX API returned HTTP ${res.status}`);
  const d = await res.json();
  return { base: d.base, date: d.date, rates: d.rates || {} };
}

const CRYPTO_ALIASES = {
  bitcoin: "BTC",
  ethereum: "ETH",
  solana: "SOL",
  dogecoin: "DOGE",
  ripple: "XRP",
  cardano: "ADA",
  chainlink: "LINK",
  avalanche: "AVAX",
  polygon: "POL",
  litecoin: "LTC",
  sui: "SUI",
  base: "ETH",
};

async function fetchCryptoPrices(ids = "bitcoin,ethereum,solana", vs = "usd") {
  const quote = (vs.trim().toUpperCase().replace(/[^A-Z]/g, "") || "USD");
  const rawList = ids.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean).slice(0, 20);
  const res = await fetch(`https://api.coinbase.com/v2/exchange-rates?currency=${encodeURIComponent(quote)}`, {
    headers: { "User-Agent": "x402-agent-data-edge/1.0", Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`Crypto API returned HTTP ${res.status}`);
  const d = await res.json();
  const rates = d.data?.rates || {};
  const prices = {};
  for (const key of rawList.length ? rawList : ["bitcoin", "ethereum", "solana"]) {
    const sym = CRYPTO_ALIASES[key] || key.toUpperCase();
    const inv = Number(rates[sym]);
    if (inv > 0) prices[key] = { symbol: sym, price: Number((1 / inv).toFixed(inv < 0.01 ? 2 : 6)), quote };
  }
  return { vs: quote.toLowerCase(), count: Object.keys(prices).length, source: "coinbase", prices };
}

async function fetchNpmPackage(pkg = "typescript") {
  const clean = pkg.trim();
  if (!/^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/i.test(clean)) throw new Error("Invalid npm package name");
  const [regRes, dlRes] = await Promise.all([
    fetch(`https://registry.npmjs.org/${encodeURIComponent(clean)}/latest`, { headers: { Accept: "application/json" } }),
    fetch(`https://api.npmjs.org/downloads/point/last-week/${encodeURIComponent(clean)}`, { headers: { Accept: "application/json" } }),
  ]);
  if (!regRes.ok) throw new Error(`npm registry returned HTTP ${regRes.status}`);
  const r = await regRes.json();
  const dl = dlRes.ok ? await dlRes.json() : {};
  return {
    name: r.name,
    version: r.version,
    description: r.description || "",
    license: r.license || null,
    homepage: r.homepage || null,
    repository: typeof r.repository === "string" ? r.repository : r.repository?.url || null,
    weeklyDownloads: dl.downloads ?? null,
    dependenciesCount: Object.keys(r.dependencies || {}).length,
  };
}

async function fetchPypiPackage(pkg = "fastapi") {
  const clean = pkg.trim();
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(clean)) throw new Error("Invalid PyPI package name");
  const res = await fetch(`https://pypi.org/pypi/${encodeURIComponent(clean)}/json`, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`PyPI API returned HTTP ${res.status}`);
  const d = await res.json();
  const info = d.info || {};
  return {
    name: info.name,
    version: info.version,
    summary: info.summary || "",
    author: info.author || info.author_email || "",
    license: info.license || null,
    requiresPython: info.requires_python || null,
    homePage: info.home_page || info.project_urls?.Homepage || null,
    packageUrl: info.package_url || null,
    dependenciesCount: (info.requires_dist || []).length,
  };
}

const qp = (type, description, required = false) => ({ type, description, required });

const APIFY_ACTORS = [
  "ats-remote-jobs-mcp",
  "google-news-rss-mcp",
  "il-opendata-mcp",
  "apple-app-store-mcp",
  "bulk-email-dns-validator-mcp",
  "website-seo-sitemap-audit-mcp",
  "hackernews-research-mcp",
  "sec-edgar-filings-mcp",
  "podcast-rss-episodes-mcp",
].map((n) => `https://apify.com/omerblau/${n}`);

const ROUTES = {
  "/v1/jobs": {
    amt: "5000",
    tag: "Jobs",
    desc: "Normalized live tech & remote jobs (Remotive + Arbeitnow), keyword filtered",
    params: "?q=typescript&limit=25",
    query: { q: qp("string", "Keyword filter on title/company/location"), limit: qp("integer", "Max results (1-100)") },
    output: { type: "object", properties: { count: { type: "integer" }, jobs: { type: "array", items: { type: "object" } } }, required: ["count", "jobs"] },
    run: (s) => fetchJobs(s.get("q") || "", Number(s.get("limit") || 25)),
  },
  "/v1/news": {
    amt: "2000",
    tag: "News",
    desc: "Structured Google News RSS articles for any query",
    params: "?q=AI+agents&limit=15",
    query: { q: qp("string", "News search query", true), limit: qp("integer", "Max results (1-50)") },
    output: { type: "object", properties: { count: { type: "integer" }, items: { type: "array", items: { type: "object" } } }, required: ["count", "items"] },
    run: (s) => fetchNews(s.get("q") || "AI agents", Number(s.get("limit") || 15)),
  },
  "/v1/il-opendata": {
    amt: "5000",
    tag: "OpenData",
    desc: "Israel government open data (data.gov.il CKAN) dataset search",
    params: "?q=%D7%97%D7%91%D7%A8%D7%95%D7%AA",
    query: { q: qp("string", "Dataset search query (Hebrew or English)"), rows: qp("integer", "Max results (1-50)") },
    output: { type: "object", properties: { count: { type: "integer" }, results: { type: "array", items: { type: "object" } } }, required: ["count", "results"] },
    run: (s) => fetchIlOpenData(s.get("q") || "חברות", Number(s.get("rows") || 10)),
  },
  "/v1/appstore": {
    amt: "2000",
    tag: "AppStore",
    desc: "Apple App Store customer reviews & ratings for an app id",
    params: "?appId=1232780281&country=us&page=1",
    query: { appId: qp("string", "Numeric App Store app id", true), country: qp("string", "2-letter store country"), page: qp("integer", "Page 1-10") },
    output: { type: "object", properties: { appId: { type: "string" }, country: { type: "string" }, count: { type: "integer" }, reviews: { type: "array", items: { type: "object" } } }, required: ["appId", "count", "reviews"] },
    run: (s) => fetchAppStoreReviews(s.get("appId") || "1232780281", s.get("country") || "us", Number(s.get("page") || 1)),
  },
  "/v1/validate-email": {
    amt: "1000",
    tag: "Verification",
    desc: "Email syntax + live DNS MX deliverability check",
    params: "?email=support@stripe.com",
    query: { email: qp("string", "Email address to validate", true) },
    output: { type: "object", properties: { email: { type: "string" }, validSyntax: { type: "boolean" }, hasMx: { type: "boolean" }, status: { type: "string" } }, required: ["email", "validSyntax", "hasMx", "status"] },
    run: (s) => validateEmailEdge(s.get("email") || ""),
  },
  "/v1/seo": {
    amt: "2000",
    tag: "SEO",
    desc: "Live webpage SEO audit: title, meta description, H1 count, status",
    params: "?url=https://www.iana.org/domains/reserved",
    query: { url: qp("string", "Absolute http(s) URL to audit", true) },
    output: { type: "object", properties: { url: { type: "string" }, statusCode: { type: "integer" }, title: { type: "string" }, metaDescription: { type: "string" }, h1Count: { type: "integer" } }, required: ["url", "statusCode", "title", "h1Count"] },
    run: (s) => fetchSeoAudit(s.get("url") || "https://www.iana.org/domains/reserved"),
  },
  "/v1/hn": {
    amt: "1000",
    tag: "Research",
    desc: "Hacker News story search (Algolia) with points and links",
    params: "?q=ai+agents&limit=20",
    query: { q: qp("string", "Search query", true), limit: qp("integer", "Max results (1-50)") },
    output: { type: "object", properties: { count: { type: "integer" }, hits: { type: "array", items: { type: "object" } } }, required: ["count", "hits"] },
    run: (s) => fetchHn(s.get("q") || "ai agents", Number(s.get("limit") || 20)),
  },
  "/v1/sec": {
    amt: "2000",
    tag: "Finance",
    desc: "SEC EDGAR full-text filing search (Form D, 10-K, 8-K, S-1...)",
    params: "?q=Form+D&forms=D&limit=15",
    query: { q: qp("string", "Full-text query", true), forms: qp("string", "Comma-separated form types"), limit: qp("integer", "Max results (1-50)") },
    output: { type: "object", properties: { count: { type: "integer" }, filings: { type: "array", items: { type: "object" } } }, required: ["count", "filings"] },
    run: (s) => fetchSecFilings(s.get("q") || '"Form D"', s.get("forms") || "D", Number(s.get("limit") || 15)),
  },
  "/v1/podcasts": {
    amt: "1000",
    tag: "Media",
    desc: "Apple Podcasts directory search with RSS feed URLs",
    params: "?q=artificial+intelligence&limit=15",
    query: { q: qp("string", "Podcast search term", true), limit: qp("integer", "Max results (1-50)") },
    output: { type: "object", properties: { count: { type: "integer" }, podcasts: { type: "array", items: { type: "object" } } }, required: ["count", "podcasts"] },
    run: (s) => fetchPodcasts(s.get("q") || "artificial intelligence", Number(s.get("limit") || 15)),
  },
  "/v1/markdown": {
    amt: "2000",
    tag: "Tools",
    desc: "Fetch any public webpage and extract clean LLM-ready Markdown + metadata",
    params: "?url=https://www.iana.org/domains/reserved&maxChars=8000",
    query: { url: qp("string", "Absolute http(s) URL to convert to Markdown", true), maxChars: qp("integer", "Max characters (500-30000)") },
    output: { type: "object", properties: { url: { type: "string" }, title: { type: "string" }, wordCount: { type: "integer" }, markdown: { type: "string" } }, required: ["url", "title", "markdown"] },
    run: (s) => fetchMarkdown(s.get("url") || "https://www.iana.org/domains/reserved", Number(s.get("maxChars") || 12000)),
  },
  "/v1/domain": {
    amt: "2000",
    tag: "Verification",
    desc: "Live domain DNS (A/AAAA/MX/TXT/NS), SPF/DMARC email security, and RDAP registration intel",
    params: "?domain=stripe.com",
    query: { domain: qp("string", "Domain name to inspect (e.g. stripe.com)", true) },
    output: { type: "object", properties: { domain: { type: "string" }, dns: { type: "object" }, emailSecurity: { type: "object" }, rdap: { type: "object" } }, required: ["domain", "dns", "emailSecurity"] },
    run: (s) => fetchDomainIntel(s.get("domain") || "stripe.com"),
  },
  "/v1/github": {
    amt: "1000",
    tag: "Research",
    desc: "GitHub repository search with stars, forks, license, topics, and latest push",
    params: "?q=mcp+server&sort=stars&limit=15",
    query: { q: qp("string", "GitHub search query", true), sort: qp("string", "Sort by stars, forks, or updated"), limit: qp("integer", "Max results (1-30)") },
    output: { type: "object", properties: { totalCount: { type: "integer" }, count: { type: "integer" }, repos: { type: "array", items: { type: "object" } } }, required: ["count", "repos"] },
    run: (s) => fetchGithubRepos(s.get("q") || "mcp server", s.get("sort") || "stars", Number(s.get("limit") || 15)),
  },
  "/v1/arxiv": {
    amt: "1000",
    tag: "Research",
    desc: "arXiv research paper search with abstracts, authors, categories, and PDF links",
    params: "?q=ai+agents&limit=10",
    query: { q: qp("string", "Research topic or keyword query", true), limit: qp("integer", "Max results (1-30)") },
    output: { type: "object", properties: { count: { type: "integer" }, papers: { type: "array", items: { type: "object" } } }, required: ["count", "papers"] },
    run: (s) => fetchArxivPapers(s.get("q") || "ai agents", Number(s.get("limit") || 15)),
  },
  "/v1/fx": {
    amt: "1000",
    tag: "Finance",
    desc: "Live ECB foreign exchange currency rates for any base currency",
    params: "?base=USD&symbols=EUR,GBP,ILS,JPY",
    query: { base: qp("string", "3-letter ISO base currency (e.g. USD)", true), symbols: qp("string", "Comma-separated target currencies") },
    output: { type: "object", properties: { base: { type: "string" }, date: { type: "string" }, rates: { type: "object" } }, required: ["base", "rates"] },
    run: (s) => fetchFxRates(s.get("base") || "USD", s.get("symbols") || "EUR,GBP,ILS,JPY"),
  },
  "/v1/crypto": {
    amt: "1000",
    tag: "Finance",
    desc: "Live cryptocurrency prices, 24h change, and market cap (CoinGecko)",
    params: "?ids=bitcoin,ethereum,solana&vs=usd",
    query: { ids: qp("string", "Comma-separated CoinGecko coin ids", true), vs: qp("string", "Quote currency (e.g. usd, eur)") },
    output: { type: "object", properties: { vs: { type: "string" }, count: { type: "integer" }, prices: { type: "object" } }, required: ["vs", "count", "prices"] },
    run: (s) => fetchCryptoPrices(s.get("ids") || "bitcoin,ethereum,solana", s.get("vs") || "usd"),
  },
  "/v1/npm": {
    amt: "1000",
    tag: "Developer",
    desc: "npm package latest version, license, repository, and weekly download stats",
    params: "?pkg=typescript",
    query: { pkg: qp("string", "npm package name (e.g. typescript or @types/node)", true) },
    output: { type: "object", properties: { name: { type: "string" }, version: { type: "string" }, weeklyDownloads: { type: "integer" } }, required: ["name", "version"] },
    run: (s) => fetchNpmPackage(s.get("pkg") || "typescript"),
  },
  "/v1/pypi": {
    amt: "1000",
    tag: "Developer",
    desc: "PyPI Python package latest version, summary, requires_python, and dependency count",
    params: "?pkg=fastapi",
    query: { pkg: qp("string", "PyPI package name (e.g. fastapi)", true) },
    output: { type: "object", properties: { name: { type: "string" }, version: { type: "string" }, summary: { type: "string" } }, required: ["name", "version"] },
    run: (s) => fetchPypiPackage(s.get("pkg") || "fastapi"),
  },
};

function buildOpenApi(origin) {
  const paths = {};
  for (const [path, r] of Object.entries(ROUTES)) {
    const examples = Object.fromEntries(new URLSearchParams((r.params || "").replace(/^\?/, "")));
    const operationId = path.replace(/^\/v1\//, "").replace(/[^a-zA-Z0-9]+/g, "_");
    const parameters = Object.entries(r.query || {}).map(([name, spec]) => {
      const ex = examples[name];
      const schema = { type: spec.type };
      if (ex !== undefined) schema.example = spec.type === "integer" ? Number(ex) : ex;
      return {
        name,
        in: "query",
        required: Boolean(spec.required),
        description: spec.description,
        schema,
      };
    });
    paths[path] = {
      get: {
        operationId,
        summary: r.desc,
        description: r.desc,
        tags: [r.tag || "Data"],
        "x-payment-info": {
          price: {
            mode: "fixed",
            currency: "USD",
            amount: (Number(r.amt) / 1e6).toFixed(6),
          },
          protocols: [{ x402: {} }],
        },
        parameters,
        responses: {
          "200": {
            description: "Successful response",
            content: {
              "application/json": {
                schema: r.output || { type: "object" },
              },
            },
          },
          "402": {
            description: "Payment Required",
          },
        },
      },
    };
  }
  paths["/sample/hn"] = {
    get: {
      operationId: "sample_hn",
      summary: "Free 2-item Hacker News sample (same shape as /v1/hn)",
      tags: ["Sample"],
      security: [],
      responses: {
        "200": {
          description: "Free sample response",
          content: {
            "application/json": {
              schema: { type: "object", properties: { sample: { type: "boolean" }, count: { type: "integer" }, hits: { type: "array", items: { type: "object" } } } },
            },
          },
        },
      },
    },
  };
  return {
    openapi: "3.1.0",
    info: {
      title: "Agent Data Edge (x402)",
      version: "1.0.0",
      description: "Zero-proxy structured data APIs for AI agents paid per call in Base USDC via x402: remote jobs, Google News, App Store reviews, email DNS validation, SEO audits, Hacker News, SEC EDGAR filings, podcasts, and Israel open data.",
      "x-guidance": "All /v1/* GET endpoints are paid via x402 (Base mainnet USDC, $0.001-$0.005/call) and settle only after upstream data succeeds. Pass query parameters per endpoint schema. Use GET /sample/hn for a free sample.",
      contact: { email: "omerblau@gmail.com" },
    },
    servers: [{ url: origin }],
    paths,
  };
}

function buildMcpTools() {
  const tools = [
    {
      name: "sample_hn",
      description: "Free 2-item Hacker News story sample (same schema as paid /v1/hn endpoint).",
      inputSchema: {
        type: "object",
        properties: {
          q: { type: "string", description: "Optional search query (default: ai agents)" },
          limit: { type: "integer", description: "Max sample items (1-5, default: 2)" },
        },
      },
    },
  ];
  for (const [path, r] of Object.entries(ROUTES)) {
    const name = path.replace(/^\/v1\//, "").replace(/[^a-zA-Z0-9]+/g, "_");
    const properties = {};
    const required = [];
    for (const [param, spec] of Object.entries(r.query || {})) {
      properties[param] = { type: spec.type, description: spec.description };
      if (spec.required) required.push(param);
    }
    tools.push({
      name,
      description: `${r.desc} (Paid via x402 Base USDC: $${(Number(r.amt) / 1e6).toFixed(3)}/call at GET ${path})`,
      inputSchema: {
        type: "object",
        properties,
        ...(required.length ? { required } : {}),
      },
    });
  }
  return tools;
}

async function handleMcpRequest(request, url, env, payTo) {
  const tools = buildMcpTools();
  if (request.method === "GET") {
    return json({
      protocol: "mcp",
      transport: "streamable-http",
      protocolVersion: "2025-03-26",
      endpoint: `${url.origin}/mcp`,
      serverInfo: { name: "x402-agent-data-edge", version: "1.0.0" },
      toolCount: tools.length,
      tools: tools.map((t) => ({ name: t.name, description: t.description })),
    });
  }
  if (request.method !== "POST") return json({ error: "Method Not Allowed" }, 405);

  let rpc;
  try {
    rpc = await request.json();
  } catch {
    return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  }
  const id = rpc?.id ?? null;
  const method = rpc?.method;
  const params = rpc?.params || {};

  if (method === "notifications/initialized") {
    return new Response(null, { status: 202, headers: CORS_HEADERS });
  }
  if (method === "ping") {
    return json({ jsonrpc: "2.0", id, result: {} });
  }
  if (method === "initialize") {
    return json({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "x402-agent-data-edge", version: "1.0.0" },
      },
    });
  }
  if (method === "tools/list") {
    return json({ jsonrpc: "2.0", id, result: { tools } });
  }
  if (method === "tools/call") {
    const toolName = params.name;
    const args = params.arguments || {};
    if (toolName === "sample_hn") {
      try {
        const res = await fetchHn(String(args.q || "ai agents"), Math.min(Math.max(Number(args.limit || 2), 1), 5));
        return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify({ sample: true, ...res }) }] } });
      } catch (e) {
        return json({ jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text: `Upstream failed: ${e.message}` }] } });
      }
    }
    const entry = Object.entries(ROUTES).find(([p]) => p.replace(/^\/v1\//, "").replace(/[^a-zA-Z0-9]+/g, "_") === toolName);
    if (!entry) {
      return json({ jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown tool: ${toolName}` } });
    }
    const [routePath, meta] = entry;
    const rapidSecret = env.RAPIDAPI_SECRET;
    const isRapid = Boolean(rapidSecret && request.headers.get("X-RapidAPI-Proxy-Secret") === rapidSecret);
    if (isRapid) {
      const sp = new URLSearchParams();
      for (const [k, v] of Object.entries(args)) if (v !== undefined && v !== null) sp.set(k, String(v));
      try {
        const data = await meta.run(sp);
        return json({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(data) }] } });
      } catch (e) {
        return json({ jsonrpc: "2.0", id, result: { isError: true, content: [{ type: "text", text: `Upstream failed: ${e.message}` }] } });
      }
    }
    const resourceUrl = `${url.origin}${routePath}`;
    const challenge = build402(resourceUrl, meta, payTo);
    return json({
      jsonrpc: "2.0",
      id,
      result: {
        isError: true,
        content: [
          {
            type: "text",
            text: JSON.stringify({
              error: "Payment Required (x402 Base USDC)",
              endpoint: resourceUrl,
              priceUsd: Number(meta.amt) / 1e6,
              rapidapi: "https://rapidapi.com/OmerBlau/api/agent-data-edge",
              x402: challenge,
            }),
          },
        ],
      },
    });
  }
  return json({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
}

export default {
  async fetch(request, env = {}) {
    const url = new URL(request.url);
    const payTo = env.USDC_PAY_TO || "0x49d445c472e3af8c149D9d36B16C84b7dB30B70b";
    const facilitator = env.X402_FACILITATOR || DEFAULT_FACILITATOR;

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });

    if (url.pathname === "/" || url.pathname === "/health") {
      return json({ ok: true, service: "x402-agent-data-edge", x402Version: 1, network: X402_NETWORK, asset: BASE_USDC, payTo, facilitator, docs: `${url.origin}/llms.txt` });
    }
    if (url.pathname === "/catalog") {
      return json({ service: "x402-agent-data-edge", payTo, routes: Object.keys(ROUTES) });
    }
    if (url.pathname === "/openapi.json") {
      return json(buildOpenApi(url.origin));
    }
    if (url.pathname === "/favicon.ico") {
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="6" fill="#0f172a"/><text x="16" y="21" font-family="sans-serif" font-size="14" font-weight="bold" fill="#38bdf8" text-anchor="middle">x4</text></svg>';
      return new Response(svg, { status: 200, headers: { ...CORS_HEADERS, "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=86400" } });
    }
    if (url.pathname === "/.well-known/x402.json" || url.pathname === "/.well-known/x402") {
      return json({
        x402Version: 1,
        service: "x402-agent-data-edge",
        network: X402_NETWORK,
        asset: BASE_USDC,
        payTo,
        facilitator,
        resources: Object.keys(ROUTES).map((p) => `${url.origin}${p}`),
        freeSampleRoutes: [`${url.origin}/sample/hn`],
        endpoints: Object.entries(ROUTES).map(([path, r]) => ({
          path,
          url: `${url.origin}${path}`,
          method: "GET",
          maxAmountRequired: r.amt,
          priceUsd: Number(r.amt) / 1e6,
          currency: "USDC (6 decimals, Base mainnet)",
          description: r.desc,
          queryParams: r.query,
          exampleQuery: r.params,
        })),
      });
    }
    if (url.pathname === "/.well-known/agent.json") {
      return json({
        name: "Agent Data Edge (x402 + Apify MCP)",
        description: "Zero-proxy structured data APIs for AI agents via x402 Base USDC micropayments and Apify MCP Actors.",
        baseUrl: url.origin,
        payment: { protocol: "x402", x402Version: 1, network: X402_NETWORK, asset: BASE_USDC, payTo },
        discovery: {
          mcp: `${url.origin}/mcp`,
          openapi: `${url.origin}/openapi.json`,
          catalog: `${url.origin}/catalog`,
          x402: `${url.origin}/.well-known/x402.json`,
          llmsTxt: `${url.origin}/llms.txt`,
        },
        apifyActors: APIFY_ACTORS,
      });
    }
    if (url.pathname === "/llms.txt") {
      const lines = [
        "# x402-agent-data-edge",
        "",
        "> Zero-proxy structured data APIs for AI agents. Pay per call in USDC on Base via x402 (no signup, no API key), or use the same data as Apify MCP Actors.",
        "",
        `Base URL: ${url.origin}`,
        `MCP Server (Streamable HTTP): ${url.origin}/mcp`,
        `Payment: x402 v1, scheme=exact, network=${X402_NETWORK}, asset=${BASE_USDC}, payTo=${payTo}`,
        "Flow: GET endpoint -> HTTP 402 with payment requirements -> retry with X-PAYMENT header (x402-fetch / x402-axios clients do this automatically).",
        "",
        "## x402 Paid Endpoints",
        ...Object.entries(ROUTES).map(([p, r]) => `- GET ${p}${r.params} — ${r.desc} ($${(Number(r.amt) / 1e6).toFixed(3)} per call)`),
        "",
        "## Free Sample Route",
        "- GET /sample/hn — Free 2-item Hacker News sample (same shape as /v1/hn)",
        "",
        "## Apify MCP Actors (pay-per-result via Apify account, usable from mcp.apify.com)",
        ...APIFY_ACTORS.map((a) => `- ${a}`),
      ];
      return new Response(lines.join("\n") + "\n", {
        headers: { ...CORS_HEADERS, "Content-Type": "text/plain; charset=utf-8" },
      });
    }
    if (url.pathname === "/mcp") {
      return handleMcpRequest(request, url, env, payTo);
    }
    if (url.pathname === "/sample/hn") {
      try {
        const res = await fetchHn("ai agents", 2);
        return json({ sample: true, paidEndpoint: `${url.origin}/v1/hn`, ...res });
      } catch (e) {
        return json({ error: "Upstream data source failed", detail: e.message }, 502);
      }
    }

    const meta = ROUTES[url.pathname];
    if (!meta) return json({ error: "Not Found", catalog: `${url.origin}/catalog` }, 404);

    const rapidSecret = env.RAPIDAPI_SECRET;
    const isRapid = Boolean(rapidSecret && request.headers.get("X-RapidAPI-Proxy-Secret") === rapidSecret);
    // Canonical resource URL (no query string) so it matches what clients signed and what indexers list.
    const resourceUrl = `${url.origin}${url.pathname}`;
    const challenge = build402(resourceUrl, meta, payTo);
    const challengeV2 = build402V2(resourceUrl, meta, payTo);
    const v2Header = toBase64(JSON.stringify(challengeV2));
    const challengeHeaders = { "PAYMENT-REQUIRED": v2Header };

    let version = 1;
    let reqs = challenge.accepts[0];
    let paymentPayload = null;
    if (!isRapid) {
      const sigV2 = request.headers.get("PAYMENT-SIGNATURE");
      const xPayment = request.headers.get("X-PAYMENT");
      const rawPayment = sigV2 || xPayment;
      if (!rawPayment) return json(challenge, 402, challengeHeaders);
      if (sigV2) {
        version = 2;
        reqs = challengeV2.accepts[0];
      }
      try {
        paymentPayload = decodePayment(rawPayment);
      } catch {
        return json({ ...challenge, error: "Malformed payment header" }, 402, challengeHeaders);
      }
      const verified = await verifyPayment(facilitator, paymentPayload, reqs, version);
      if (!verified.ok) return json({ ...challenge, error: verified.reason }, 402, challengeHeaders);
    }

    // Fetch data BEFORE settling so callers are never charged for an upstream failure.
    let data;
    try {
      data = await meta.run(url.searchParams);
    } catch (e) {
      return json({ error: "Upstream data source failed; you were not charged", detail: e.message }, 502);
    }

    if (isRapid) return json(data);

    const settled = await settlePayment(facilitator, paymentPayload, reqs, version);
    if (!settled.ok) return json({ ...challenge, error: settled.reason }, 402, challengeHeaders);
    const paymentResponse = toBase64(JSON.stringify({ success: true, transaction: settled.tx, network: settled.network, payer: settled.payer }));
    return json(data, 200, { "X-PAYMENT-RESPONSE": paymentResponse, "PAYMENT-RESPONSE": paymentResponse });
  },
};
