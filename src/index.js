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

function buildSampleFromSchema(schema, queryParams = {}) {
  if (!schema || typeof schema !== "object") return {};
  if (schema.type === "string") return "sample";
  if (schema.type === "number" || schema.type === "integer") return 1;
  if (schema.type === "boolean") return true;
  if (schema.type === "array") return [];
  const out = {};
  const props = schema.properties || {};
  for (const [k, v] of Object.entries(props)) {
    if (queryParams[k] !== undefined && (v.type === "string" || !v.type)) {
      out[k] = String(queryParams[k]);
    } else if (v.type === "string") {
      out[k] = k === "domain" ? "stripe.com" : k === "email" ? "support@stripe.com" : k === "url" ? "https://example.com" : `sample_${k}`;
    } else if (v.type === "number" || v.type === "integer") {
      out[k] = 1;
    } else if (v.type === "boolean") {
      out[k] = true;
    } else if (v.type === "array") {
      out[k] = [];
    } else if (v.type === "object") {
      out[k] = buildSampleFromSchema(v, queryParams);
    } else {
      out[k] = null;
    }
  }
  for (const reqKey of schema.required || []) {
    if (out[reqKey] === undefined) out[reqKey] = queryParams[reqKey] || `sample_${reqKey}`;
  }
  return out;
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
  const outputExample = buildSampleFromSchema(outputSchema, exampleQueryParams);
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
          example: outputExample,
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
          output: {
            type: "object",
            properties: {
              type: { type: "string", const: "json" },
              example: outputSchema,
            },
            required: ["type"],
          },
        },
        required: ["input"],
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
      serviceName: "Agent Data Edge",
      tags: ["data", "ai-agent", "mcp", "x402"],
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

const UA = "Mozilla/5.0 (compatible; AgentDataEdge/1.0; +https://github.com/omerblau/x402-agent-data-edge)";

async function fetchWithTimeout(url, init = {}, ms = 7500) {
  const headers = { "User-Agent": UA, ...(init.headers || {}) };
  return fetch(url, { ...init, headers, signal: AbortSignal.timeout(ms) });
}

function assertSafeHttpUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Invalid URL");
  }
  if (!["http:", "https:"].includes(parsed.protocol)) throw new Error("Only http(s) URLs are supported");
  if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|\[::1\])/i.test(parsed.hostname)) {
    throw new Error("Private network hosts are not allowed");
  }
  return parsed;
}

async function fetchJobs(q = "", limit = 25) {
  const max = Math.min(Math.max(Number(limit) || 25, 1), 100);
  const remUrl = `https://remotive.com/api/remote-jobs?limit=50${q ? `&search=${encodeURIComponent(q)}` : ""}`;
  const jobicyUrl = `https://jobicy.com/api/v2/remote-jobs?count=50${q ? `&tag=${encodeURIComponent(q)}` : ""}`;
  const [remRes, jobicyRes, himRes, arbeitRes] = await Promise.allSettled([
    fetchWithTimeout(remUrl),
    fetchWithTimeout(jobicyUrl),
    fetchWithTimeout("https://himalayas.app/jobs/api?limit=50"),
    fetchWithTimeout("https://www.arbeitnow.com/api/job-board-api"),
  ]);

  let fulfilled = 0;
  const raw = [];

  if (remRes.status === "fulfilled" && remRes.value.ok) {
    fulfilled++;
    const d = await remRes.value.json().catch(() => ({}));
    for (const j of d.jobs || []) {
      const tags = Array.isArray(j.tags) ? j.tags.join(" ") : "";
      raw.push({
        source: "remotive",
        company: j.company_name || "",
        title: j.title || "",
        location: j.candidate_required_location || "Remote",
        postedAt: j.publication_date || null,
        applyUrl: j.url || "",
        _preMatched: Boolean(q),
        _haystack: `${j.title || ""} ${j.company_name || ""} ${j.candidate_required_location || ""} ${j.category || ""} ${tags}`.toLowerCase(),
      });
    }
  }
  if (jobicyRes.status === "fulfilled" && jobicyRes.value.ok) {
    fulfilled++;
    const d = await jobicyRes.value.json().catch(() => ({}));
    for (const j of d.jobs || []) {
      const tags = Array.isArray(j.jobIndustry) ? j.jobIndustry.join(" ") : "";
      raw.push({
        source: "jobicy",
        company: j.companyName || "",
        title: decodeHtmlEntities(j.jobTitle || ""),
        location: j.jobGeo || "Remote",
        postedAt: j.pubDate || null,
        applyUrl: j.url || "",
        _preMatched: Boolean(q),
        _haystack: `${j.jobTitle || ""} ${j.companyName || ""} ${j.jobGeo || ""} ${tags}`.toLowerCase(),
      });
    }
  }
  if (himRes.status === "fulfilled" && himRes.value.ok) {
    fulfilled++;
    const d = await himRes.value.json().catch(() => ({}));
    for (const j of d.jobs || []) {
      const loc = Array.isArray(j.locationRestrictions) && j.locationRestrictions.length ? j.locationRestrictions.join(", ") : "Remote";
      const cats = Array.isArray(j.categories) ? j.categories.join(" ") : "";
      raw.push({
        source: "himalayas",
        company: j.companyName || "",
        title: j.title || "",
        location: loc,
        postedAt: j.pubDate ? new Date(j.pubDate * 1000).toISOString() : null,
        applyUrl: j.applicationLink || j.guid || "",
        _preMatched: false,
        _haystack: `${j.title || ""} ${j.companyName || ""} ${loc} ${cats}`.toLowerCase(),
      });
    }
  }
  if (arbeitRes.status === "fulfilled" && arbeitRes.value.ok) {
    fulfilled++;
    const d = await arbeitRes.value.json().catch(() => ({}));
    for (const j of (d.data || []).slice(0, 60)) {
      const tags = Array.isArray(j.tags) ? j.tags.join(" ") : "";
      const loc = j.location || (j.remote ? "Remote" : "");
      raw.push({
        source: "arbeitnow",
        company: j.company_name || "",
        title: j.title || "",
        location: loc,
        postedAt: j.created_at ? new Date(j.created_at * 1000).toISOString() : null,
        applyUrl: j.url || "",
        _preMatched: false,
        _haystack: `${j.title || ""} ${j.company_name || ""} ${loc} ${tags}`.toLowerCase(),
      });
    }
  }

  if (fulfilled === 0) throw new Error("All job upstreams failed");

  const tokens = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const seen = new Set();
  const jobs = [];
  for (const item of raw) {
    const matches = !tokens.length || item._preMatched || tokens.every((t) => item._haystack.includes(t));
    if (!matches) continue;
    const key = item.applyUrl || `${item.company}|${item.title}`.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    jobs.push({
      source: item.source,
      company: item.company,
      title: item.title,
      location: item.location,
      postedAt: item.postedAt,
      applyUrl: item.applyUrl,
    });
    if (jobs.length >= max) break;
  }
  return { count: jobs.length, jobs };
}

function parseRssItems(xml, max, sourceName) {
  const items = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    const b = m[1];
    const title = decodeHtmlEntities((b.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || "").replace(/<!\[CDATA\[|\]\]>/g, "").trim());
    const link = (b.match(/<link>([\s\S]*?)<\/link>/i)?.[1] || "").replace(/<!\[CDATA\[|\]\]>/g, "").trim();
    const pubDate = (b.match(/<pubDate>([\s\S]*?)<\/pubDate>/i)?.[1] || "").trim();
    const publisher = (b.match(/<News:Source>([\s\S]*?)<\/News:Source>/i)?.[1] || b.match(/<source[^>]*>([\s\S]*?)<\/source>/i)?.[1] || sourceName || "").replace(/<!\[CDATA\[|\]\]>/g, "").trim();
    if (title && link) items.push({ title, link, publishedAt: pubDate, source: publisher });
    if (items.length >= max) break;
  }
  return items;
}

async function fetchNews(q = "AI agents", limit = 20) {
  const max = Math.min(Math.max(Number(limit) || 20, 1), 50);

  // Primary: Google News RSS
  try {
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`;
    const res = await fetchWithTimeout(url, { headers: { "Accept-Language": "en-US,en;q=0.9" } });
    if (res.ok) {
      const items = parseRssItems(await res.text(), max, "google-news");
      if (items.length > 0) return { count: items.length, source: "google-news", items };
    }
  } catch {}

  // Fallback 1: Bing News RSS
  try {
    const url = `https://www.bing.com/news/search?q=${encodeURIComponent(q)}&format=rss`;
    const res = await fetchWithTimeout(url, { headers: { "Accept-Language": "en-US,en;q=0.9" } });
    if (res.ok) {
      const items = parseRssItems(await res.text(), max, "bing-news");
      if (items.length > 0) return { count: items.length, source: "bing-news", items };
    }
  } catch {}

  // Fallback 2: Hacker News Algolia search_by_date
  try {
    const res = await fetchWithTimeout(`https://hn.algolia.com/api/v1/search_by_date?query=${encodeURIComponent(q)}&tags=story&hitsPerPage=${max}`);
    if (res.ok) {
      const d = await res.json();
      const items = (d.hits || []).slice(0, max).map((h) => ({
        title: h.title || "",
        link: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`,
        publishedAt: h.created_at || "",
        source: "hackernews",
      })).filter((i) => i.title);
      if (items.length > 0) return { count: items.length, source: "hackernews", items };
    }
  } catch {}

  throw new Error("No news items returned from upstreams");
}

function parseItunesXmlReviews(xml) {
  const reviews = [];
  for (const m of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/gi)) {
    const b = m[1];
    const ratingStr = b.match(/<im:rating>([\s\S]*?)<\/im:rating>/i)?.[1];
    if (!ratingStr) continue;
    const author = decodeHtmlEntities((b.match(/<author>\s*<name>([\s\S]*?)<\/name>/i)?.[1] || "").trim());
    const version = (b.match(/<im:version>([\s\S]*?)<\/im:version>/i)?.[1] || "").trim();
    const title = decodeHtmlEntities((b.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "").trim());
    const content = decodeHtmlEntities((b.match(/<content[^>]*>([\s\S]*?)<\/content>/i)?.[1] || "").replace(/<[^>]+>/g, "").trim());
    const updatedAt = (b.match(/<updated>([\s\S]*?)<\/updated>/i)?.[1] || "").trim() || null;
    reviews.push({ author, rating: Number(ratingStr || 0), version, title, content, updatedAt });
  }
  return reviews;
}

async function fetchAppStoreReviews(appId = "1232780281", country = "us", page = 1) {
  const cleanId = String(appId).trim();
  const cleanCountry = String(country || "us").trim().toLowerCase();
  const p = Math.min(Math.max(Number(page) || 1, 1), 10);

  // Primary: iTunes JSON RSS
  try {
    const url = `https://itunes.apple.com/${encodeURIComponent(cleanCountry)}/rss/customerreviews/page=${p}/id=${encodeURIComponent(cleanId)}/sortby=mostrecent/json`;
    const res = await fetchWithTimeout(url, { headers: { Accept: "application/json" } });
    if (res.ok) {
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
      if (reviews.length > 0) return { appId: cleanId, country: cleanCountry, source: "itunes-rss-json", count: reviews.length, reviews };
    }
  } catch {}

  // Fallback 1: iTunes XML RSS
  try {
    const xmlUrl = `https://itunes.apple.com/${encodeURIComponent(cleanCountry)}/rss/customerreviews/id=${encodeURIComponent(cleanId)}/sortBy=mostRecent/xml`;
    const res = await fetchWithTimeout(xmlUrl);
    if (res.ok) {
      const reviews = parseItunesXmlReviews(await res.text());
      if (reviews.length > 0) return { appId: cleanId, country: cleanCountry, source: "itunes-rss-xml", count: reviews.length, reviews };
    }
  } catch {}

  // Fallback 2: apps.apple.com HTML (serialized-server-data reviews + JSON-LD app metadata) + iTunes Lookup
  let app = null;
  let embeddedReviews = [];
  try {
    const [htmlRes, lookupRes] = await Promise.allSettled([
      fetchWithTimeout(`https://apps.apple.com/${encodeURIComponent(cleanCountry)}/app/id${encodeURIComponent(cleanId)}`),
      fetchWithTimeout(`https://itunes.apple.com/lookup?id=${encodeURIComponent(cleanId)}&country=${encodeURIComponent(cleanCountry)}`),
    ]);
    if (htmlRes.status === "fulfilled" && htmlRes.value.ok) {
      const html = await htmlRes.value.text();
      for (const m of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
        try {
          const obj = JSON.parse(m[1]);
          if (obj["@type"] === "SoftwareApplication") {
            app = {
              name: obj.name || "",
              developer: obj.author?.name || "",
              ratingValue: obj.aggregateRating?.ratingValue ?? null,
              reviewCount: obj.aggregateRating?.reviewCount ?? null,
              category: obj.applicationCategory || "",
              price: obj.offers?.price ?? null,
              description: (obj.description || "").slice(0, 500),
            };
            break;
          }
        } catch {}
      }
      const ssdMatch = html.match(/<script[^>]*id=["']serialized-server-data["'][^>]*>([\s\S]*?)<\/script>/i);
      if (ssdMatch) {
        try {
          const ssd = JSON.parse(ssdMatch[1]);
          const seen = new Set();
          const walk = (node) => {
            if (!node || typeof node !== "object") return;
            if (Array.isArray(node)) {
              for (const item of node) walk(item);
              return;
            }
            if (node.reviewerName && (node.contents || node.title) && typeof node.rating === "number") {
              const key = `${node.reviewerName}|${node.title || ""}|${node.date || ""}`;
              if (!seen.has(key)) {
                seen.add(key);
                embeddedReviews.push({
                  author: node.reviewerName,
                  rating: node.rating,
                  version: "",
                  title: node.title || "",
                  content: node.contents || "",
                  updatedAt: node.date || null,
                });
              }
            }
            for (const v of Object.values(node)) walk(v);
          };
          walk(ssd);
        } catch {}
      }
    }
    if (!app && lookupRes.status === "fulfilled" && lookupRes.value.ok) {
      const ld = await lookupRes.value.json().catch(() => ({}));
      const item = ld.results?.[0];
      if (item) {
        app = {
          name: item.trackName || "",
          developer: item.artistName || "",
          ratingValue: item.averageUserRating ?? null,
          reviewCount: item.userRatingCount ?? null,
          category: item.primaryGenreName || "",
          price: item.price ?? null,
          description: (item.description || "").slice(0, 500),
        };
      }
    }
  } catch {}

  if (embeddedReviews.length > 0 || app) {
    return {
      appId: cleanId,
      country: cleanCountry,
      source: embeddedReviews.length > 0 ? "appstore-web" : "appstore-metadata",
      ...(app ? { app } : {}),
      count: embeddedReviews.length,
      reviews: embeddedReviews,
    };
  }
  throw new Error("App Store upstreams unavailable");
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
  const max = Math.min(Math.max(Number(limit) || 15, 1), 50);

  // Primary: iTunes Podcast Search
  try {
    const res = await fetchWithTimeout(`https://itunes.apple.com/search?term=${encodeURIComponent(q)}&entity=podcast&limit=${max}`);
    if (res.ok) {
      const d = await res.json();
      const podcasts = (d.results || []).map((p) => ({
        podcastId: String(p.trackId || ""),
        title: p.collectionName || "",
        author: p.artistName || "",
        feedUrl: p.feedUrl || "",
        genre: p.primaryGenreName || "",
      })).filter((p) => p.title);
      if (podcasts.length > 0) return { count: podcasts.length, source: "itunes", podcasts };
    }
  } catch {}

  // Fallback: fyyd.de public podcast search API
  try {
    const res = await fetchWithTimeout(`https://api.fyyd.de/0.2/search/podcast?title=${encodeURIComponent(q)}&count=${max}`);
    if (res.ok) {
      const d = await res.json();
      const podcasts = (d.data || []).slice(0, max).map((p) => ({
        podcastId: String(p.id || ""),
        title: p.title || "",
        author: p.author || "",
        feedUrl: p.xmlURL || "",
        genre: "",
      })).filter((p) => p.title);
      if (podcasts.length > 0) return { count: podcasts.length, source: "fyyd", podcasts };
    }
  } catch {}

  throw new Error("Podcast upstreams returned no results");
}

async function fetchIlOpenData(q = "חברות", rows = 10) {
  const r = await fetchWithTimeout(`https://data.gov.il/api/3/action/package_search?q=${encodeURIComponent(q)}&rows=${Math.min(rows, 50)}`);
  if (!r.ok) throw new Error(`data.gov.il returned HTTP ${r.status}`);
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

async function probeUrlExists(url) {
  try {
    const r = await fetchWithTimeout(url, { method: "HEAD" }, 4000);
    return r.ok;
  } catch {
    return false;
  }
}

function extractPageMeta(html, baseUrl) {
  const title = decodeHtmlEntities((html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "").replace(/\s+/g, " ").trim());
  const metaDescription = decodeHtmlEntities(
    (
      html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i)?.[1] ||
      html.match(/<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i)?.[1] ||
      ""
    ).trim()
  );
  const canonical = html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']*)["']/i)?.[1] || baseUrl;
  const ogImage =
    html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']*)["']/i)?.[1] ||
    html.match(/<meta[^>]+content=["']([^"']*)["'][^>]+property=["']og:image["']/i)?.[1] ||
    null;
  const socialLinks = {};
  const patterns = [
    ["linkedin", /https?:\/\/(?:www\.)?linkedin\.com\/company\/[a-z0-9._-]+/i],
    ["x", /https?:\/\/(?:www\.)?(?:x\.com|twitter\.com)\/[a-z0-9_]+/i],
    ["github", /https?:\/\/(?:www\.)?github\.com\/[a-z0-9_.-]+/i],
    ["youtube", /https?:\/\/(?:www\.)?youtube\.com\/(?:@|c\/|channel\/)[a-z0-9_.-]+/i],
  ];
  for (const [k, re] of patterns) {
    const m = html.match(re);
    if (m) socialLinks[k] = m[0];
  }
  return { title, metaDescription, canonical, ogImage, socialLinks };
}

async function fetchTechStack(targetUrl = "https://stripe.com") {
  const normalized = /^https?:\/\//i.test(targetUrl.trim()) ? targetUrl.trim() : `https://${targetUrl.trim()}`;
  const parsed = assertSafeHttpUrl(normalized);
  const origin = parsed.origin;
  const [pageRes, hasRobotsTxt, hasSitemapXml, hasLlmsTxt, nameservers] = await Promise.all([
    fetchWithTimeout(parsed.toString(), { headers: { Accept: "text/html,application/xhtml+xml" } }),
    probeUrlExists(`${origin}/robots.txt`),
    probeUrlExists(`${origin}/sitemap.xml`),
    probeUrlExists(`${origin}/llms.txt`),
    dohQuery(parsed.hostname, "NS").catch(() => []),
  ]);
  const html = await pageRes.text();
  const h = pageRes.headers;
  const server = h.get("server") || null;
  const hostingCdn = [];
  if (h.get("cf-ray") || /cloudflare/i.test(server || "")) hostingCdn.push("Cloudflare");
  if (h.get("x-vercel-id") || /vercel/i.test(server || "")) hostingCdn.push("Vercel");
  if (h.get("x-amz-cf-id") || h.get("x-amz-cf-pop")) hostingCdn.push("AWS CloudFront");
  if (h.get("x-served-by") && /cache-/i.test(h.get("x-served-by") || "")) hostingCdn.push("Fastly");
  if (/netlify/i.test(server || "") || h.get("x-nf-request-id")) hostingCdn.push("Netlify");

  const sigs = [
    ["Next.js", /__NEXT_DATA__|_next\/static/i],
    ["Nuxt.js", /__NUXT__|_nuxt\//i],
    ["React", /react(?:-dom)?(?:\.production)?|data-reactroot/i],
    ["Svelte", /svelte|__sveltekit/i],
    ["Astro", /astro-island|data-astro-/i],
    ["WordPress", /wp-content|wp-includes/i],
    ["Shopify", /cdn\.shopify\.com|Shopify\.theme/i],
    ["Webflow", /webflow\.com|w-mod-js/i],
    ["Tailwind CSS", /tailwindcss|tw-[a-z0-9-]+/i],
    ["Google Tag Manager", /googletagmanager\.com/i],
    ["Google Analytics", /gtag\(|google-analytics\.com/i],
    ["Cloudflare Web Analytics", /cloudflareinsights\.com/i],
    ["Plausible", /plausible\.io/i],
    ["Segment", /cdn\.segment\.com/i],
    ["Stripe", /js\.stripe\.com/i],
    ["Intercom", /widget\.intercom\.io/i],
    ["HubSpot", /js\.hs-scripts\.com|hsforms/i],
  ];
  const technologies = [];
  const poweredBy = h.get("x-powered-by");
  if (poweredBy) technologies.push(poweredBy);
  for (const [name, re] of sigs) {
    if (re.test(html)) technologies.push(name);
  }

  const securityHeaders = {
    hsts: Boolean(h.get("strict-transport-security")),
    csp: Boolean(h.get("content-security-policy")),
    xFrameOptions: Boolean(h.get("x-frame-options")),
    xContentTypeOptions: Boolean(h.get("x-content-type-options")),
    referrerPolicy: Boolean(h.get("referrer-policy")),
    permissionsPolicy: Boolean(h.get("permissions-policy")),
  };
  const presentCount = Object.values(securityHeaders).filter(Boolean).length;
  const securityScore = Math.round((presentCount / 6) * 100);

  return {
    url: pageRes.url || parsed.toString(),
    domain: parsed.hostname,
    statusCode: pageRes.status,
    server,
    hostingCdn,
    technologies,
    securityHeaders,
    securityScore,
    discovery: { hasRobotsTxt, hasSitemapXml, hasLlmsTxt },
    nameservers,
    _meta: extractPageMeta(html, pageRes.url || parsed.toString()),
  };
}

async function fetchCompanyIntel(rawDomain = "stripe.com") {
  const domain = rawDomain.trim().toLowerCase().replace(/^https?:\/\//, "").split("/")[0].replace(/\.$/, "");
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(domain)) throw new Error("Invalid domain");

  const [domainRes, stackRes, hnRes] = await Promise.allSettled([
    fetchDomainIntel(domain),
    fetchTechStack(`https://${domain}`),
    fetchWithTimeout(`https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(domain)}&tags=story&hitsPerPage=3`).then((r) => (r.ok ? r.json() : null)),
  ]);

  if (domainRes.status === "rejected" && stackRes.status === "rejected") {
    throw new Error("Failed to gather domain and website intelligence");
  }

  const dIntel = domainRes.status === "fulfilled" ? domainRes.value : null;
  const stack = stackRes.status === "fulfilled" ? stackRes.value : null;
  const hnData = hnRes.status === "fulfilled" ? hnRes.value : null;
  const meta = stack?._meta || {};

  return {
    domain,
    website: stack
      ? {
          url: stack.url,
          statusCode: stack.statusCode,
          title: meta.title || "",
          metaDescription: meta.metaDescription || "",
          canonical: meta.canonical || stack.url,
          ogImage: meta.ogImage || null,
        }
      : null,
    emailSecurity: dIntel?.emailSecurity || null,
    rdap: dIntel?.rdap || null,
    techStack: stack
      ? {
          server: stack.server,
          hostingCdn: stack.hostingCdn,
          technologies: stack.technologies,
          securityScore: stack.securityScore,
          discovery: stack.discovery,
        }
      : null,
    socialLinks: meta.socialLinks || {},
    hnMentions: hnData
      ? {
          totalHits: hnData.nbHits || 0,
          topStories: (hnData.hits || []).map((h) => ({
            title: h.title,
            points: h.points || 0,
            hnUrl: `https://news.ycombinator.com/item?id=${h.objectID}`,
          })),
        }
      : null,
  };
}

async function fetchWikipediaSummary(q) {
  const searchRes = await fetchWithTimeout(
    `https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(q)}&limit=1&format=json`
  );
  if (!searchRes.ok) return null;
  const sd = await searchRes.json();
  const title = sd?.[1]?.[0];
  if (!title) return null;
  const sumRes = await fetchWithTimeout(
    `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`
  );
  if (!sumRes.ok) return null;
  const s = await sumRes.json();
  return {
    title: s.title || title,
    description: s.description || "",
    extract: s.extract || "",
    url: s.content_urls?.desktop?.page || sd?.[3]?.[0] || "",
  };
}

async function fetchResearchBrief(q = "model context protocol", limit = 5) {
  const capped = Math.min(Math.max(Number(limit) || 5, 1), 15);
  const [wikiRes, newsRes, hnRes, ghRes, arxivRes] = await Promise.allSettled([
    fetchWikipediaSummary(q),
    fetchNews(q, capped),
    fetchHn(q, capped),
    fetchGithubRepos(q, "stars", capped),
    fetchArxivPapers(q, capped),
  ]);

  const wikipedia = wikiRes.status === "fulfilled" ? wikiRes.value : null;
  const news = newsRes.status === "fulfilled" ? newsRes.value.items : [];
  const hackerNews = hnRes.status === "fulfilled" ? hnRes.value.hits : [];
  const github = ghRes.status === "fulfilled" ? ghRes.value.repos : [];
  const arxiv = arxivRes.status === "fulfilled" ? arxivRes.value.papers : [];

  const totalItems = (wikipedia ? 1 : 0) + news.length + hackerNews.length + github.length + arxiv.length;
  if (totalItems === 0) throw new Error("All research sources failed or returned empty");

  return {
    query: q,
    wikipedia,
    news,
    hackerNews,
    github,
    arxiv,
    counts: {
      news: news.length,
      hackerNews: hackerNews.length,
      github: github.length,
      arxiv: arxiv.length,
    },
  };
}

const FREE_EMAIL_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "ymail.com", "outlook.com",
  "hotmail.com", "live.com", "msn.com", "icloud.com", "me.com", "mac.com",
  "proton.me", "protonmail.com", "aol.com", "gmx.com", "zoho.com",
]);
const DISPOSABLE_EMAIL_DOMAINS = new Set([
  "mailinator.com", "guerrillamail.com", "temp-mail.org", "yopmail.com",
  "10minutemail.com", "throwawaymail.com", "trashmail.com", "getnada.com",
]);
const ROLE_PREFIXES = new Set([
  "support", "info", "sales", "admin", "hello", "contact", "noreply", "no-reply", "billing", "team", "help", "office",
]);

function detectMailProvider(mxRecords) {
  const joined = mxRecords.join(" ").toLowerCase();
  if (!joined) return null;
  if (/google\.com|googlemail\.com|aspmx\.l\.google/.test(joined)) return "Google Workspace";
  if (/protection\.outlook\.com|mail\.protection/.test(joined)) return "Microsoft 365";
  if (/protonmail\.ch|proton\.ch/.test(joined)) return "Proton Mail";
  if (/zoho\./.test(joined)) return "Zoho Mail";
  if (/fastmail\.com|messagingengine\.com/.test(joined)) return "Fastmail";
  if (/mimecast\.com/.test(joined)) return "Mimecast";
  if (/pphosted\.com|proofpoint\.com/.test(joined)) return "Proofpoint";
  if (/mx\.cloudflare\.net/.test(joined)) return "Cloudflare Email Routing";
  if (/amazonses\.com/.test(joined)) return "Amazon SES";
  return "Other";
}

async function fetchLeadEnrich(email = "support@stripe.com") {
  const clean = email.trim().toLowerCase();
  const validSyntax = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(clean);
  if (!validSyntax) {
    return {
      email: clean,
      validSyntax: false,
      deliverable: false,
      isFreeProvider: false,
      isDisposable: false,
      isRoleAccount: false,
      domain: null,
      mailProvider: null,
      emailSecurity: null,
      rdap: null,
      company: null,
    };
  }
  const [localPart, domain] = clean.split("@");
  const isFreeProvider = FREE_EMAIL_DOMAINS.has(domain);
  const isDisposable = DISPOSABLE_EMAIL_DOMAINS.has(domain);
  const isRoleAccount = ROLE_PREFIXES.has(localPart);

  const dIntel = await fetchDomainIntel(domain);
  const mailProvider = detectMailProvider(dIntel.dns.mx);
  let company = null;
  if (!isFreeProvider && !isDisposable) {
    try {
      const siteRes = await fetchWithTimeout(`https://${domain}`, { headers: { Accept: "text/html,application/xhtml+xml" } }, 5000);
      if (siteRes.ok) {
        const meta = extractPageMeta(await siteRes.text(), siteRes.url || `https://${domain}`);
        company = {
          url: siteRes.url || `https://${domain}`,
          title: meta.title,
          metaDescription: meta.metaDescription,
          socialLinks: meta.socialLinks,
        };
      }
    } catch {}
  }

  return {
    email: clean,
    validSyntax: true,
    deliverable: dIntel.emailSecurity.hasMx && !isDisposable,
    isFreeProvider,
    isDisposable,
    isRoleAccount,
    domain,
    mailProvider,
    emailSecurity: dIntel.emailSecurity,
    rdap: dIntel.rdap,
    company,
  };
}

const LLAMA_TOKEN_MAP = {
  WETH: ["base:0x4200000000000000000000000000000000000006", "ethereum:0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", "arbitrum:0x82aF49447D8a07e3bd95BD0d56f35241523fBab1"],
  ETH: ["base:0x4200000000000000000000000000000000000006", "ethereum:0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"],
  WBTC: ["ethereum:0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599", "base:0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf"],
  BTC: ["ethereum:0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599", "base:0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf"],
  CBBTC: ["base:0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf", "ethereum:0xcbB7C0000aB88B473b1f5aFd9ef808440eed33Bf"],
  USDC: ["base:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", "ethereum:0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"],
  USDT: ["ethereum:0xdAC17F958D2ee523a2206206994597C13D831ec7"],
  DAI: ["ethereum:0x6B175474E89094C44Da98b954EedeAC495271d0F"],
  AERO: ["base:0x940181a94a35a4569e4529a3cdfb74e38fd98631"],
  DEGEN: ["base:0x4ed4E862860beD51a9570b96d89aF5E1B0Efefed"],
  BRETT: ["base:0x532f27101965dd16442E59d40670FaF5eBB142E4"],
  VIRTUAL: ["base:0x0b3e328455c4059EEb9e3f84b5543F74E24e7E1b"],
  SOL: ["solana:So11111111111111111111111111111111111111112"],
  UNI: ["ethereum:0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984"],
  LINK: ["ethereum:0x514910771AF9Ca656af840dff83E8264EcF986CA"],
  AAVE: ["ethereum:0x7Fc66500c84A76Ad7e9c93437bFc5Ac33E2DDaE9"],
  ARB: ["arbitrum:0x912CE59144191C1204E64559FE8253a0e49E6548"],
  OP: ["optimism:0x4200000000000000000000000000000000000042"],
  PEPE: ["ethereum:0x6982508145454Ce325dDbE47a25d4ec3d2311933"],
  LDO: ["ethereum:0x5A98FcBEA516Cf06857215779Fd812CA3beF1B32"],
  PENDLE: ["ethereum:0x808507121B80c02388fAd14726482e061B8da827"],
};

async function fetchDexToken(q = "WETH base", limit = 10) {
  const clean = q.trim() || "WETH base";
  const max = Math.min(Math.max(Number(limit) || 10, 1), 30);
  const tokens = clean.split(/\s+/).filter(Boolean);
  const knownChains = new Set(["base", "ethereum", "solana", "arbitrum", "optimism", "polygon", "bsc", "avalanche"]);
  const chainHint = tokens.length > 1 && knownChains.has(tokens[tokens.length - 1].toLowerCase()) ? tokens[tokens.length - 1].toLowerCase() : "";
  const term = chainHint ? tokens.slice(0, -1).join(" ") : clean;

  // Primary: DexPaprika
  try {
    let res = await fetchWithTimeout(`https://api.dexpaprika.com/search?query=${encodeURIComponent(term)}`, { headers: { Accept: "application/json" } });
    if (res.ok) {
      let d = await res.json();
      let pools = Array.isArray(d.pools) ? d.pools : [];
      if (pools.length === 0 && term !== clean) {
        res = await fetchWithTimeout(`https://api.dexpaprika.com/search?query=${encodeURIComponent(clean)}`, { headers: { Accept: "application/json" } });
        if (res.ok) {
          d = await res.json();
          pools = Array.isArray(d.pools) ? d.pools : [];
        }
      }
      if (chainHint) {
        const filtered = pools.filter((p) => (p.chain || "").toLowerCase() === chainHint);
        if (filtered.length > 0) pools = filtered;
      }
      const pairs = pools
        .slice()
        .sort((a, b) => (Number(b.volume_usd) || 0) - (Number(a.volume_usd) || 0))
        .slice(0, max)
        .map((p) => ({
          chainId: p.chain || "",
          dexId: p.dex_name || p.dex_id || "",
          pairAddress: p.id || "",
          baseToken: {
            symbol: p.tokens?.[0]?.symbol || "",
            name: p.tokens?.[0]?.name || "",
            address: p.tokens?.[0]?.id || "",
          },
          quoteToken: {
            symbol: p.tokens?.[1]?.symbol || "",
            address: p.tokens?.[1]?.id || "",
          },
          priceUsd: Number(p.price_usd || 0),
          priceChange: {
            m5: p.last_price_change_usd_5m ?? null,
            h1: p.last_price_change_usd_1h ?? null,
            h24: p.last_price_change_usd_24h ?? null,
          },
          volume24h: p.volume_usd ?? null,
          liquidityUsd: null,
          fdv: null,
          url: p.chain && p.id ? `https://dexpaprika.com/${p.chain}/pool/${p.id}` : null,
        }));
      if (pairs.length > 0) return { query: clean, source: "dexpaprika", count: pairs.length, pairs };
    }
  } catch {}

  // Fallback 1: GeckoTerminal
  try {
    const gtUrl = `https://api.geckoterminal.com/api/v2/search/pools?query=${encodeURIComponent(term)}${chainHint ? `&network=${encodeURIComponent(chainHint === "ethereum" ? "eth" : chainHint)}` : ""}`;
    const res = await fetchWithTimeout(gtUrl, { headers: { Accept: "application/json" } });
    if (res.ok) {
      const d = await res.json();
      const pairs = (d.data || []).slice(0, max).map((p) => {
        const a = p.attributes || {};
        const chainId = (p.id || "").split("_")[0] || "";
        return {
          chainId,
          dexId: p.relationships?.dex?.data?.id || "",
          pairAddress: a.address || "",
          baseToken: { symbol: (a.name || "").split("/")[0]?.trim() || "", name: a.name || "", address: "" },
          quoteToken: { symbol: (a.name || "").split("/")[1]?.trim() || "", address: "" },
          priceUsd: Number(a.base_token_price_usd || 0),
          priceChange: a.price_change_percentage || {},
          volume24h: a.volume_usd?.h24 != null ? Number(a.volume_usd.h24) : null,
          liquidityUsd: a.reserve_in_usd != null ? Number(a.reserve_in_usd) : null,
          fdv: a.fdv_usd != null ? Number(a.fdv_usd) : null,
          url: chainId && a.address ? `https://www.geckoterminal.com/${chainId}/pools/${a.address}` : null,
        };
      });
      if (pairs.length > 0) return { query: clean, source: "geckoterminal", count: pairs.length, pairs };
    }
  } catch {}

  // Fallback 2: DexScreener
  try {
    const isAddr = /^0x[a-fA-F0-9]{40}$/.test(clean) || /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(clean);
    const url = isAddr
      ? `https://api.dexscreener.com/latest/dex/tokens/${encodeURIComponent(clean)}`
      : `https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(clean)}`;
    const res = await fetchWithTimeout(url, { headers: { Accept: "application/json" } });
    if (res.ok) {
      const d = await res.json();
      const pairs = (d.pairs || [])
        .slice()
        .sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0))
        .slice(0, max)
        .map((p) => ({
          chainId: p.chainId || "",
          dexId: p.dexId || "",
          pairAddress: p.pairAddress || "",
          baseToken: { symbol: p.baseToken?.symbol || "", name: p.baseToken?.name || "", address: p.baseToken?.address || "" },
          quoteToken: { symbol: p.quoteToken?.symbol || "", address: p.quoteToken?.address || "" },
          priceUsd: Number(p.priceUsd || 0),
          priceChange: p.priceChange || {},
          volume24h: p.volume?.h24 ?? null,
          liquidityUsd: p.liquidity?.usd ?? null,
          fdv: p.fdv ?? null,
          url: p.url || null,
        }));
      if (pairs.length > 0) return { query: clean, source: "dexscreener", count: pairs.length, pairs };
    }
  } catch {}

  // Fallback 3: DeFiLlama coins.llama.fi
  try {
    let keys = [];
    if (/^0x[a-fA-F0-9]{40}$/.test(term)) {
      keys = chainHint ? [`${chainHint}:${term}`] : [`base:${term}`, `ethereum:${term}`, `arbitrum:${term}`, `optimism:${term}`];
    } else if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(term)) {
      keys = [`solana:${term}`];
    } else {
      const mapped = LLAMA_TOKEN_MAP[term.toUpperCase()];
      if (mapped) {
        const filtered = chainHint ? mapped.filter((k) => k.startsWith(`${chainHint}:`)) : mapped;
        keys = filtered.length ? filtered : mapped;
      } else {
        keys = [`coingecko:${term.toLowerCase()}`];
      }
    }
    const keyStr = keys.join(",");
    const [pRes, pctRes] = await Promise.all([
      fetchWithTimeout(`https://coins.llama.fi/prices/current/${keyStr}`, { headers: { Accept: "application/json" } }),
      fetchWithTimeout(`https://coins.llama.fi/percentage/${keyStr}?period=24h`, { headers: { Accept: "application/json" } }),
    ]);
    if (pRes.ok) {
      const pd = await pRes.json();
      const pctd = pctRes.ok ? await pctRes.json().catch(() => ({})) : {};
      const pctCoins = pctd.coins || {};
      const pairs = Object.entries(pd.coins || {})
        .slice(0, max)
        .map(([k, c]) => ({
          chainId: k.split(":")[0] || "",
          dexId: "defillama-dex",
          pairAddress: k.split(":")[1] || "",
          baseToken: { symbol: c.symbol || term.toUpperCase(), name: c.symbol || term, address: k.split(":")[1] || "" },
          quoteToken: { symbol: "USD", address: "" },
          priceUsd: Number(c.price || 0),
          priceChange: { h24: pctCoins[k] ?? null },
          volume24h: null,
          liquidityUsd: null,
          fdv: null,
          confidence: c.confidence ?? null,
          url: null,
        }));
      if (pairs.length > 0) return { query: clean, source: "defillama", count: pairs.length, pairs };
    }
  } catch {}

  throw new Error("No DEX pairs found from upstreams");
}

async function fetchDefiChains(chain = "", limit = 20) {
  const max = Math.min(Math.max(Number(limit) || 20, 1), 100);
  const res = await fetchWithTimeout("https://api.llama.fi/v2/chains", { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`DeFiLlama API returned HTTP ${res.status}`);
  const all = await res.json();
  if (!Array.isArray(all) || all.length === 0) throw new Error("DeFiLlama returned empty chains");
  const totalTvlUsd = all.reduce((acc, c) => acc + (Number(c.tvl) || 0), 0);
  const q = chain.trim().toLowerCase();
  const chains = all
    .filter((c) => !q || (c.name || "").toLowerCase().includes(q) || (c.tokenSymbol || "").toLowerCase().includes(q))
    .sort((a, b) => (Number(b.tvl) || 0) - (Number(a.tvl) || 0))
    .slice(0, max)
    .map((c) => {
      const tvl = Number(c.tvl) || 0;
      return {
        name: c.name || "",
        tokenSymbol: c.tokenSymbol || null,
        chainId: c.chainId ?? null,
        tvlUsd: Math.round(tvl),
        sharePct: totalTvlUsd > 0 ? Number(((tvl / totalTvlUsd) * 100).toFixed(2)) : 0,
      };
    });
  return { totalTvlUsd: Math.round(totalTvlUsd), count: chains.length, chains };
}

const EVM_CHAINS = {
  base: { rpc: "https://base-rpc.publicnode.com", usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", native: "ETH" },
  ethereum: { rpc: "https://ethereum-rpc.publicnode.com", usdc: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", native: "ETH" },
  arbitrum: { rpc: "https://arbitrum-one-rpc.publicnode.com", usdc: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", native: "ETH" },
  optimism: { rpc: "https://optimism-rpc.publicnode.com", usdc: "0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85", native: "ETH" },
};

function formatWeiToEth(hex) {
  const wei = BigInt(hex && hex !== "0x" ? hex : "0x0");
  const whole = wei / 1000000000000000000n;
  const frac = (wei % 1000000000000000000n).toString().padStart(18, "0").slice(0, 6);
  return Number(`${whole}.${frac}`);
}

async function fetchWalletIntel(address = "0x49d445c472e3af8c149D9d36B16C84b7dB30B70b", chainsParam = "base,ethereum") {
  const clean = address.trim();
  if (!/^0x[a-fA-F0-9]{40}$/.test(clean)) throw new Error("Invalid EVM wallet address");
  const requested = chainsParam
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((c) => EVM_CHAINS[c])
    .slice(0, 4);
  const chainsQueried = requested.length ? [...new Set(requested)] : ["base", "ethereum"];
  const padded = clean.toLowerCase().replace(/^0x/, "").padStart(64, "0");

  const settled = await Promise.allSettled(
    chainsQueried.map(async (chainName) => {
      const cfg = EVM_CHAINS[chainName];
      const batch = [
        { jsonrpc: "2.0", id: 1, method: "eth_getBalance", params: [clean, "latest"] },
        { jsonrpc: "2.0", id: 2, method: "eth_getTransactionCount", params: [clean, "latest"] },
        { jsonrpc: "2.0", id: 3, method: "eth_getCode", params: [clean, "latest"] },
        { jsonrpc: "2.0", id: 4, method: "eth_gasPrice", params: [] },
        { jsonrpc: "2.0", id: 5, method: "eth_call", params: [{ to: cfg.usdc, data: `0x70a08231${padded}` }, "latest"] },
      ];
      const r = await fetchWithTimeout(cfg.rpc, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(batch),
      });
      if (!r.ok) throw new Error(`${chainName} RPC HTTP ${r.status}`);
      const arr = await r.json();
      const byId = Object.fromEntries((Array.isArray(arr) ? arr : []).map((x) => [x.id, x.result]));
      const usdcRaw = byId[5] && byId[5] !== "0x" ? BigInt(byId[5]) : 0n;
      const gasWei = BigInt(byId[4] && byId[4] !== "0x" ? byId[4] : "0x0");
      return {
        chain: chainName,
        nativeSymbol: cfg.native,
        nativeBalance: formatWeiToEth(byId[1]),
        usdcBalance: Number((Number(usdcRaw) / 1e6).toFixed(6)),
        txCount: Number(BigInt(byId[2] && byId[2] !== "0x" ? byId[2] : "0x0")),
        isContract: Boolean(byId[3] && byId[3] !== "0x"),
        gasPriceGwei: Number((Number(gasWei) / 1e9).toFixed(4)),
      };
    })
  );

  const chains = settled.filter((s) => s.status === "fulfilled").map((s) => s.value);
  if (chains.length === 0) throw new Error("All EVM chain RPC requests failed");
  const totalUsdc = Number(chains.reduce((acc, c) => acc + c.usdcBalance, 0).toFixed(6));
  return { address: clean, chainsQueried, totalUsdc, chains };
}

async function fetchCryptoSentiment(limit = 5) {
  const maxNews = Math.min(Math.max(Number(limit) || 5, 1), 15);
  const [fngRes, pricesRes, defiRes, newsRes] = await Promise.allSettled([
    fetchWithTimeout("https://api.alternative.me/fng/?limit=7").then((r) => (r.ok ? r.json() : null)),
    fetchCryptoPrices("bitcoin,ethereum,solana,chainlink", "usd"),
    fetchDefiChains("", 5),
    fetchNews("crypto bitcoin ethereum defi", maxNews),
  ]);

  const fngRaw = fngRes.status === "fulfilled" ? fngRes.value : null;
  const fngList = Array.isArray(fngRaw?.data) ? fngRaw.data : [];
  const fearAndGreed = fngList.length
    ? {
        value: Number(fngList[0].value),
        classification: fngList[0].value_classification || "",
        timestamp: fngList[0].timestamp ? new Date(Number(fngList[0].timestamp) * 1000).toISOString() : null,
        history7d: fngList.map((d) => ({
          value: Number(d.value),
          classification: d.value_classification || "",
          date: d.timestamp ? new Date(Number(d.timestamp) * 1000).toISOString().slice(0, 10) : null,
        })),
      }
    : null;
  const prices = pricesRes.status === "fulfilled" ? pricesRes.value.prices : null;
  const defiOverview = defiRes.status === "fulfilled" ? defiRes.value : null;
  const news = newsRes.status === "fulfilled" ? newsRes.value.items : [];

  if (!fearAndGreed && !prices && !defiOverview && news.length === 0) {
    throw new Error("All crypto sentiment upstreams failed");
  }
  return { fearAndGreed, prices, defiOverview, news };
}

const ROLE_EMAIL_PREFIXES = new Set([
  "sales", "support", "info", "press", "media", "security", "dpo", "hello", "hi",
  "contact", "legal", "privacy", "careers", "jobs", "partners", "partnerships",
  "billing", "admin", "team", "help", "office", "abuse", "compliance", "investor",
  "investors", "ir", "marketing", "enterprise", "feedback",
]);

async function fetchContactFinder(rawDomain) {
  const dom = String(rawDomain || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .split("/")[0]
    .split(":")[0];
  if (!dom || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(dom)) {
    throw new Error("Invalid domain parameter");
  }
  const baseUrl = `https://${dom}`;
  assertSafeHttpUrl(baseUrl);
  const paths = ["/", "/contact", "/about", "/privacy"];
  const pages = await Promise.all(
    paths.map(async (p) => {
      const target = `${baseUrl}${p}`;
      try {
        const res = await fetchWithTimeout(target, { redirect: "follow" }, 5500);
        if (!res.ok) return null;
        const ct = (res.headers.get("content-type") || "").toLowerCase();
        if (!ct.includes("html") && !ct.includes("text")) return null;
        const html = (await res.text()).slice(0, 180000);
        const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "").replace(/\s+/g, " ").trim();
        return { path: p, url: res.url || target, status: res.status, title, html };
      } catch {
        return null;
      }
    })
  );
  const livePages = pages.filter(Boolean);
  const emailSet = new Set();
  const phoneSet = new Set();
  const socialSet = new Set();
  const socialHosts = /(linkedin\.com|twitter\.com|x\.com|github\.com|youtube\.com|instagram\.com|facebook\.com|discord\.gg|discord\.com|bsky\.app|tiktok\.com)/i;

  for (const pg of livePages) {
    const html = pg.html;
    // Extract mailto: and plain emails
    for (const m of html.matchAll(/mailto:([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,12})/gi)) {
      emailSet.add(m[1].toLowerCase());
    }
    const stripped = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ");
    for (const m of stripped.matchAll(/\b([a-z0-9._%+-]{2,64}@[a-z0-9.-]+\.[a-z]{2,12})\b/gi)) {
      const e = m[1].toLowerCase();
      if (/\.(png|jpg|jpeg|gif|svg|webp|css|js|woff|woff2|ico)$/i.test(e)) continue;
      if (/@(example\.com|sentry\.io|wixpress\.com|w3\.org|schema\.org)$/i.test(e)) continue;
      emailSet.add(e);
    }
    // Extract tel: links
    for (const m of html.matchAll(/href=["']tel:([^"']+)["']/gi)) {
      const ph = m[1].replace(/[^\d+()\s.-]/g, "").trim();
      if (ph.replace(/\D/g, "").length >= 7) phoneSet.add(ph);
    }
    // Extract social links
    for (const m of html.matchAll(/href=["'](https?:\/\/[^"'#\s>]+)["']/gi)) {
      const u = m[1].replace(/[),.;]+$/, "");
      if (socialHosts.test(u) && !/\/(intent|share|sharer)\b/i.test(u)) {
        socialSet.add(u);
      }
    }
  }

  const allEmails = [...emailSet].slice(0, 30);
  const roleEmails = allEmails.filter((e) => ROLE_EMAIL_PREFIXES.has(e.split("@")[0]));
  const otherEmails = allEmails.filter((e) => !ROLE_EMAIL_PREFIXES.has(e.split("@")[0]));
  return {
    domain: dom,
    pagesCrawled: livePages.length,
    contactPages: livePages.map((p) => ({ path: p.path, url: p.url, title: p.title })),
    roleEmails,
    otherEmails,
    phones: [...phoneSet].slice(0, 15),
    socials: [...socialSet].slice(0, 20),
  };
}

async function fetchX402Check(rawUrl) {
  const target = String(rawUrl || "").trim();
  assertSafeHttpUrl(target);
  const t0 = Date.now();
  const res = await fetchWithTimeout(target, { method: "GET", redirect: "follow" }, 6500);
  const latencyMs = Date.now() - t0;
  const paymentRequiredHeader = res.headers.get("payment-required") || "";
  const corsAllowOrigin = res.headers.get("access-control-allow-origin") || null;
  let bodyJson = null;
  try {
    bodyJson = await res.json();
  } catch {}
  let v2Json = null;
  if (paymentRequiredHeader) {
    try {
      v2Json = JSON.parse(atob(paymentRequiredHeader));
    } catch {}
  }

  const versions = [];
  if (bodyJson?.x402Version === 1 || Array.isArray(bodyJson?.accepts)) versions.push(bodyJson?.x402Version || 1);
  if (v2Json?.x402Version === 2 || Array.isArray(v2Json?.accepts)) {
    if (!versions.includes(v2Json?.x402Version || 2)) versions.push(v2Json?.x402Version || 2);
  }

  const accepts = [];
  for (const a of bodyJson?.accepts || []) {
    const rawAmt = a.maxAmountRequired || a.amount || "0";
    accepts.push({
      version: bodyJson?.x402Version || 1,
      scheme: a.scheme,
      network: a.network,
      asset: a.asset,
      amount: String(rawAmt),
      priceUsd: Number(rawAmt) / 1e6,
      payTo: a.payTo,
    });
  }
  for (const a of v2Json?.accepts || []) {
    const rawAmt = a.amount || a.maxAmountRequired || "0";
    accepts.push({
      version: v2Json?.x402Version || 2,
      scheme: a.scheme,
      network: a.network,
      asset: a.asset,
      amount: String(rawAmt),
      priceUsd: Number(rawAmt) / 1e6,
      payTo: a.payTo,
    });
  }

  const bazaar = v2Json?.extensions?.bazaar || bodyJson?.extensions?.bazaar || null;
  const hasBazaar = Boolean(bazaar);
  const hasInput = Boolean(bazaar?.info?.input);
  const hasOutput = Boolean(bazaar?.info?.output);
  const hasSchema = Boolean(bazaar?.schema);
  const outputSchemaProps = bazaar?.schema?.properties?.output?.properties || null;
  const outputSchemaValid = Boolean(hasSchema && outputSchemaProps && outputSchemaProps.type);
  const isX402 = res.status === 402 && accepts.length > 0;
  const verdict = !isX402 ? "NOT_X402" : hasBazaar && hasInput && outputSchemaValid ? "READY" : "NEEDS_BAZAAR_FIX";

  return {
    url: target,
    httpStatus: res.status,
    latencyMs,
    corsAllowOrigin,
    isX402,
    x402Versions: versions,
    accepts,
    bazaar: {
      present: hasBazaar,
      discoverable: Boolean(bazaar?.discoverable),
      hasInput,
      hasOutput,
      hasSchema,
      outputSchemaValid,
    },
    verdict,
  };
}

const GOPLUS_CHAIN_IDS = {
  ethereum: "1", eth: "1", "1": "1",
  bsc: "56", bnb: "56", "56": "56",
  polygon: "137", matic: "137", pol: "137", "137": "137",
  arbitrum: "42161", arb: "42161", "42161": "42161",
  optimism: "10", op: "10", "10": "10",
  base: "8453", "8453": "8453",
  avalanche: "43114", avax: "43114", "43114": "43114",
};

async function fetchTokenSecurity(chain = "base", address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913") {
  const cleanAddr = String(address || "").trim().toLowerCase();
  if (!/^0x[a-f0-9]{40}$/.test(cleanAddr)) throw new Error("Invalid EVM token contract address");
  const chainKey = String(chain || "base").trim().toLowerCase();
  const chainId = GOPLUS_CHAIN_IDS[chainKey];
  if (!chainId) throw new Error("Unsupported chain; use base, ethereum, arbitrum, optimism, polygon, bsc, or avalanche");

  const r = await fetchWithTimeout(
    `https://api.gopluslabs.io/api/v1/token_security/${chainId}?contract_addresses=${cleanAddr}`,
    { headers: { Accept: "application/json" } },
    7000
  );
  if (!r.ok) throw new Error(`GoPlus HTTP ${r.status}`);
  const j = await r.json();
  const d = j?.result?.[cleanAddr] || Object.values(j?.result || {})[0];
  if (!d) throw new Error("Token contract not found on chain");

  const toBool = (v) => v === "1" || v === 1 || v === true;
  const toPct = (v) => (v !== undefined && v !== null && v !== "" && !Number.isNaN(Number(v)) ? Number((Number(v) * 100).toFixed(2)) : 0);

  const isHoneypot = toBool(d.is_honeypot);
  const cannotBuy = toBool(d.cannot_buy);
  const cannotSellAll = toBool(d.cannot_sell_all);
  const isOpenSource = toBool(d.is_open_source);
  const isProxy = toBool(d.is_proxy);
  const isMintable = toBool(d.is_mintable);
  const isBlacklisted = toBool(d.is_blacklisted);
  const hiddenOwner = toBool(d.hidden_owner);
  const selfDestruct = toBool(d.selfdestruct);
  const trustList = toBool(d.trust_list);
  const buyTaxPct = toPct(d.buy_tax);
  const sellTaxPct = toPct(d.sell_tax);
  const transferTaxPct = toPct(d.transfer_tax);

  const riskFlags = [];
  let riskScore = 0;
  if (isHoneypot) { riskFlags.push("HONEYPOT"); riskScore += 80; }
  if (cannotBuy) { riskFlags.push("CANNOT_BUY"); riskScore += 50; }
  if (cannotSellAll) { riskFlags.push("CANNOT_SELL_ALL"); riskScore += 50; }
  if (!isOpenSource) { riskFlags.push("UNVERIFIED_SOURCE"); riskScore += 25; }
  if (hiddenOwner) { riskFlags.push("HIDDEN_OWNER"); riskScore += 25; }
  if (selfDestruct) { riskFlags.push("SELFDESTRUCT"); riskScore += 30; }
  if (buyTaxPct > 5 || sellTaxPct > 5) { riskFlags.push("HIGH_TAX"); riskScore += 25; }
  if (isMintable && !trustList) { riskFlags.push("MINTABLE"); riskScore += 10; }
  if (isProxy && !trustList) { riskFlags.push("UPGRADEABLE_PROXY"); riskScore += 10; }
  if (isBlacklisted && !trustList) { riskFlags.push("BLACKLIST_FUNCTION"); riskScore += 10; }
  riskScore = Math.min(100, riskScore);
  const verdict = riskScore >= 50 ? "HIGH_RISK" : riskScore >= 20 ? "CAUTION" : "SAFE";

  return {
    chain: chainKey,
    chainId: Number(chainId),
    address: cleanAddr,
    tokenName: d.token_name || "",
    tokenSymbol: d.token_symbol || "",
    holderCount: Number(d.holder_count || 0),
    isOpenSource,
    isHoneypot,
    cannotBuy,
    cannotSellAll,
    isProxy,
    isMintable,
    isBlacklisted,
    trustList,
    inCex: toBool(d.is_in_cex),
    buyTaxPct,
    sellTaxPct,
    transferTaxPct,
    creatorPercent: toPct(d.creator_percent),
    ownerPercent: toPct(d.owner_percent),
    riskScore,
    verdict,
    riskFlags,
  };
}

async function fetchDefiYields(chain = "", symbol = "", stablecoinOnly = false, minTvlUsd = 1000000, limit = 15) {
  const max = Math.min(Math.max(1, Number(limit) || 15), 50);
  const tvlFloor = Math.max(0, Number(minTvlUsd) || 0);
  const chainFilter = String(chain || "").trim().toLowerCase();
  const symFilter = String(symbol || "").trim().toLowerCase();

  const r = await fetchWithTimeout("https://yields.llama.fi/pools", { headers: { Accept: "application/json" } }, 9000);
  if (!r.ok) throw new Error(`DeFiLlama yields HTTP ${r.status}`);
  const j = await r.json();
  const pools = Array.isArray(j?.data) ? j.data : [];

  const filtered = pools
    .filter((p) => {
      if (!p || typeof p.apy !== "number" || p.apy <= 0 || p.apy > 500) return false;
      if ((p.tvlUsd || 0) < tvlFloor) return false;
      if (stablecoinOnly && !p.stablecoin) return false;
      if (chainFilter && String(p.chain || "").toLowerCase() !== chainFilter) return false;
      if (symFilter && !String(p.symbol || "").toLowerCase().includes(symFilter)) return false;
      return true;
    })
    .sort((a, b) => (b.apy || 0) - (a.apy || 0))
    .slice(0, max)
    .map((p) => ({
      poolId: p.pool,
      project: p.project,
      chain: p.chain,
      symbol: p.symbol,
      tvlUsd: Math.round(p.tvlUsd || 0),
      apy: Number((p.apy || 0).toFixed(2)),
      apyBase: p.apyBase !== null && p.apyBase !== undefined ? Number(Number(p.apyBase).toFixed(2)) : null,
      apyReward: p.apyReward !== null && p.apyReward !== undefined ? Number(Number(p.apyReward).toFixed(2)) : null,
      stablecoin: Boolean(p.stablecoin),
      ilRisk: p.ilRisk || "unknown",
      exposure: p.exposure || "",
      poolMeta: p.poolMeta || null,
    }));

  return {
    filters: { chain: chain || "all", symbol: symbol || "all", stablecoinOnly: Boolean(stablecoinOnly), minTvlUsd: tvlFloor },
    count: filtered.length,
    pools: filtered,
  };
}

async function fetchDefiProtocols(chain = "", category = "", query = "", limit = 20) {
  const max = Math.min(Math.max(1, Number(limit) || 20), 50);
  const chainFilter = String(chain || "").trim().toLowerCase();
  const catFilter = String(category || "").trim().toLowerCase();
  const qFilter = String(query || "").trim().toLowerCase();

  const r = await fetchWithTimeout("https://api.llama.fi/protocols", { headers: { Accept: "application/json" } }, 9000);
  if (!r.ok) throw new Error(`DeFiLlama protocols HTTP ${r.status}`);
  const list = await r.json();
  const findChainTvl = (p) => {
    if (!chainFilter || !p.chainTvls) return p.tvl || 0;
    const matchKey = Object.keys(p.chainTvls).find((k) => k.toLowerCase() === chainFilter);
    return matchKey ? Number(p.chainTvls[matchKey] || 0) : 0;
  };
  const items = (Array.isArray(list) ? list : [])
    .filter((p) => {
      if (!p || !(p.tvl > 0)) return false;
      const cat = String(p.category || "").toLowerCase();
      if (!catFilter && cat === "cex") return false;
      if (catFilter && cat !== catFilter) return false;
      if (chainFilter && !(findChainTvl(p) > 0)) return false;
      if (qFilter && !`${p.name || ""} ${p.symbol || ""} ${p.slug || ""}`.toLowerCase().includes(qFilter)) return false;
      return true;
    })
    .sort((a, b) => findChainTvl(b) - findChainTvl(a))
    .slice(0, max)
    .map((p) => ({
      name: p.name,
      slug: p.slug,
      symbol: p.symbol || "",
      category: p.category || "",
      tvlUsd: Math.round(p.tvl || 0),
      ...(chainFilter ? { chainTvlUsd: Math.round(findChainTvl(p)) } : {}),
      change1h: p.change_1h !== null && p.change_1h !== undefined ? Number(Number(p.change_1h).toFixed(2)) : null,
      change1d: p.change_1d !== null && p.change_1d !== undefined ? Number(Number(p.change_1d).toFixed(2)) : null,
      change7d: p.change_7d !== null && p.change_7d !== undefined ? Number(Number(p.change_7d).toFixed(2)) : null,
      chains: (p.chains || []).slice(0, 8),
      url: p.url || "",
    }));

  return {
    filters: { chain: chain || "all", category: category || "all", query: query || "" },
    count: items.length,
    protocols: items,
  };
}

const GAS_CHAINS = {
  base: { rpc: "https://base-rpc.publicnode.com", native: "ETH" },
  ethereum: { rpc: "https://ethereum-rpc.publicnode.com", native: "ETH" },
  arbitrum: { rpc: "https://arbitrum-one-rpc.publicnode.com", native: "ETH" },
  optimism: { rpc: "https://optimism-rpc.publicnode.com", native: "ETH" },
  polygon: { rpc: "https://polygon-bor-rpc.publicnode.com", native: "POL" },
};

async function fetchGasTracker(chainsParam = "base,ethereum,arbitrum,optimism,polygon") {
  const requested = String(chainsParam || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((c) => GAS_CHAINS[c]);
  const list = requested.length ? [...new Set(requested)] : Object.keys(GAS_CHAINS);

  const [pricesRes, ...rpcRes] = await Promise.allSettled([
    fetchCryptoPrices("eth,pol,matic"),
    ...list.map(async (chainName) => {
      const cfg = GAS_CHAINS[chainName];
      const batch = [
        { jsonrpc: "2.0", id: 1, method: "eth_gasPrice", params: [] },
        { jsonrpc: "2.0", id: 2, method: "eth_blockNumber", params: [] },
      ];
      const r = await fetchWithTimeout(cfg.rpc, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(batch),
      }, 5000);
      if (!r.ok) throw new Error(`${chainName} RPC HTTP ${r.status}`);
      const arr = await r.json();
      const byId = Object.fromEntries((Array.isArray(arr) ? arr : []).map((x) => [x.id, x.result]));
      const gasWei = Number(BigInt(byId[1] || "0x0"));
      const gasPriceGwei = Number((gasWei / 1e9).toFixed(4));
      const blockNumber = parseInt(byId[2] || "0x0", 16);
      return { chain: chainName, nativeToken: cfg.native, gasPriceGwei, blockNumber };
    }),
  ]);

  const prices = pricesRes.status === "fulfilled" ? pricesRes.value.prices || {} : {};
  const ethUsd = prices.eth?.price || 0;
  const polUsd = prices.pol?.price || prices.matic?.price || 0;

  const chains = rpcRes
    .filter((r) => r.status === "fulfilled")
    .map((r) => {
      const c = r.value;
      const nativePriceUsd = c.nativeToken === "POL" ? polUsd : ethUsd;
      const costFor = (gasUnits) => Number(((c.gasPriceGwei * 1e-9) * gasUnits * nativePriceUsd).toFixed(6));
      return {
        ...c,
        nativePriceUsd,
        estTransferUsd: nativePriceUsd ? costFor(21000) : null,
        estErc20Usd: nativePriceUsd ? costFor(65000) : null,
        estSwapUsd: nativePriceUsd ? costFor(150000) : null,
      };
    });

  if (!chains.length) throw new Error("All EVM gas RPCs failed");
  const withCost = chains.filter((c) => typeof c.estSwapUsd === "number");
  const cheapestChain = withCost.length ? withCost.reduce((a, b) => (a.estSwapUsd <= b.estSwapUsd ? a : b)).chain : chains[0].chain;

  return {
    timestamp: new Date().toISOString(),
    cheapestChain,
    count: chains.length,
    chains,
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
    desc: "Live cryptocurrency prices (Coinbase public exchange rates)",
    params: "?ids=bitcoin,ethereum,solana&vs=usd",
    query: { ids: qp("string", "Comma-separated coin ids or tickers", true), vs: qp("string", "Quote currency (e.g. usd, eur)") },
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
  "/v1/tech-stack": {
    amt: "5000",
    tag: "Intelligence",
    desc: "Website tech stack, CDN/hosting, security headers score, robots/sitemap/llms.txt & DNS NS audit",
    params: "?url=https://stripe.com",
    query: { url: qp("string", "Absolute http(s) URL or domain to inspect", true) },
    output: { type: "object", properties: { url: { type: "string" }, domain: { type: "string" }, technologies: { type: "array" }, securityScore: { type: "integer" } }, required: ["url", "domain", "technologies", "securityScore"] },
    run: async (s) => {
      const res = await fetchTechStack(s.get("url") || "https://stripe.com");
      const { _meta, ...clean } = res;
      return clean;
    },
  },
  "/v1/company-intel": {
    amt: "10000",
    tag: "Intelligence",
    desc: "Composite company intelligence: website metadata, tech stack, DNS/SPF/DMARC, RDAP, social links & HN mentions",
    params: "?domain=stripe.com",
    query: { domain: qp("string", "Company domain (e.g. stripe.com)", true) },
    output: { type: "object", properties: { domain: { type: "string" }, website: { type: "object" }, emailSecurity: { type: "object" }, techStack: { type: "object" } }, required: ["domain"] },
    run: (s) => fetchCompanyIntel(s.get("domain") || "stripe.com"),
  },
  "/v1/research-brief": {
    amt: "10000",
    tag: "Research",
    desc: "Multi-source research brief combining Wikipedia, live news, Hacker News, GitHub repos & arXiv papers",
    params: "?q=model+context+protocol&limit=5",
    query: { q: qp("string", "Research topic or entity", true), limit: qp("integer", "Max items per source (1-15)") },
    output: { type: "object", properties: { query: { type: "string" }, wikipedia: { type: "object" }, news: { type: "array" }, counts: { type: "object" } }, required: ["query", "counts"] },
    run: (s) => fetchResearchBrief(s.get("q") || "model context protocol", Number(s.get("limit") || 5)),
  },
  "/v1/lead-enrich": {
    amt: "10000",
    tag: "Verification",
    desc: "B2B lead email enrichment: deliverability, MX mail provider, role/free/disposable flags, SPF/DMARC & company site",
    params: "?email=support@stripe.com",
    query: { email: qp("string", "Email address to enrich", true) },
    output: { type: "object", properties: { email: { type: "string" }, validSyntax: { type: "boolean" }, deliverable: { type: "boolean" }, mailProvider: { type: "string" } }, required: ["email", "validSyntax", "deliverable"] },
    run: (s) => fetchLeadEnrich(s.get("email") || "support@stripe.com"),
  },
  "/v1/dex-token": {
    amt: "5000",
    tag: "Crypto",
    desc: "Live DEX token pairs, USD price, 24h volume & price changes across Base, Ethereum & Solana (DexPaprika/GeckoTerminal)",
    params: "?q=WETH+base&limit=10",
    query: { q: qp("string", "Token symbol, pair query, or contract address", true), limit: qp("integer", "Max pairs (1-30)") },
    output: { type: "object", properties: { query: { type: "string" }, count: { type: "integer" }, pairs: { type: "array", items: { type: "object" } } }, required: ["query", "count", "pairs"] },
    run: (s) => fetchDexToken(s.get("q") || "WETH base", Number(s.get("limit") || 10)),
  },
  "/v1/defi-chains": {
    amt: "3000",
    tag: "Crypto",
    desc: "Live DeFi Total Value Locked (TVL) and market share rankings across blockchains (DeFiLlama)",
    params: "?limit=20",
    query: { chain: qp("string", "Optional chain name or token filter"), limit: qp("integer", "Max chains (1-100)") },
    output: { type: "object", properties: { totalTvlUsd: { type: "integer" }, count: { type: "integer" }, chains: { type: "array", items: { type: "object" } } }, required: ["totalTvlUsd", "count", "chains"] },
    run: (s) => fetchDefiChains(s.get("chain") || "", Number(s.get("limit") || 20)),
  },
  "/v1/wallet-intel": {
    amt: "5000",
    tag: "Crypto",
    desc: "Multi-chain EVM wallet inspector: ETH & USDC balances, nonce, contract detection & gas price (Base/ETH/ARB/OP)",
    params: "?address=0x49d445c472e3af8c149D9d36B16C84b7dB30B70b&chains=base,ethereum",
    query: { address: qp("string", "0x EVM wallet or contract address", true), chains: qp("string", "Comma-separated chains: base,ethereum,arbitrum,optimism") },
    output: { type: "object", properties: { address: { type: "string" }, totalUsdc: { type: "number" }, chains: { type: "array", items: { type: "object" } } }, required: ["address", "totalUsdc", "chains"] },
    run: (s) => fetchWalletIntel(s.get("address") || "0x49d445c472e3af8c149D9d36B16C84b7dB30B70b", s.get("chains") || "base,ethereum"),
  },
  "/v1/crypto-sentiment": {
    amt: "3000",
    tag: "Crypto",
    desc: "Crypto market regime: Fear & Greed Index (7d), BTC/ETH/SOL spot prices, top DeFi TVL chains & live crypto news",
    params: "?limit=5",
    query: { limit: qp("integer", "Max news items (1-15)") },
    output: { type: "object", properties: { fearAndGreed: { type: "object" }, prices: { type: "object" }, defiOverview: { type: "object" }, news: { type: "array" } }, required: ["news"] },
    run: (s) => fetchCryptoSentiment(Number(s.get("limit") || 5)),
  },
  "/v1/contact-finder": {
    amt: "10000",
    tag: "Leads",
    desc: "Company contact finder: crawls homepage, /contact, /about & /privacy for public role emails, phones & social profiles",
    params: "?domain=stripe.com",
    query: { domain: qp("string", "Company domain (e.g. stripe.com)", true) },
    output: { type: "object", properties: { domain: { type: "string" }, pagesCrawled: { type: "integer" }, roleEmails: { type: "array" }, otherEmails: { type: "array" }, phones: { type: "array" }, socials: { type: "array" } }, required: ["domain", "roleEmails", "socials"] },
    run: (s) => fetchContactFinder(s.get("domain") || "stripe.com"),
  },
  "/v1/x402-check": {
    amt: "2000",
    tag: "Agent Infra",
    desc: "Pre-payment x402 endpoint auditor: inspects HTTP 402 challenge, v1/v2 networks, USDC price, payTo, CORS & Bazaar v2 schema validity",
    params: "?url=https://x402-agent-data-edge.omerblau.workers.dev/v1/hn",
    query: { url: qp("string", "Full https:// URL of an x402 endpoint to inspect", true) },
    output: { type: "object", properties: { url: { type: "string" }, httpStatus: { type: "integer" }, isX402: { type: "boolean" }, accepts: { type: "array" }, bazaar: { type: "object" }, verdict: { type: "string" } }, required: ["url", "httpStatus", "isX402", "verdict"] },
    run: (s) => fetchX402Check(s.get("url") || "https://x402-agent-data-edge.omerblau.workers.dev/v1/hn"),
  },
  "/v1/token-security": {
    amt: "5000",
    tag: "Crypto",
    desc: "Pre-trade EVM token security & honeypot check (GoPlus): buy/sell tax, open-source, proxy, mintable, holder count & risk verdict",
    params: "?chain=base&address=0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    query: { chain: qp("string", "Chain: base, ethereum, arbitrum, optimism, polygon, bsc, avalanche"), address: qp("string", "0x token contract address", true) },
    output: { type: "object", properties: { chain: { type: "string" }, address: { type: "string" }, tokenSymbol: { type: "string" }, isHoneypot: { type: "boolean" }, riskScore: { type: "integer" }, verdict: { type: "string" } }, required: ["chain", "address", "isHoneypot", "riskScore", "verdict"] },
    run: (s) => fetchTokenSecurity(s.get("chain") || "base", s.get("address") || "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"),
  },
  "/v1/defi-yields": {
    amt: "5000",
    tag: "Crypto",
    desc: "Live DeFi yield & stablecoin APY screener (DeFiLlama): filter pools by chain, token symbol, stablecoin-only & min TVL",
    params: "?chain=Base&stablecoin=true&minTvl=5000000&limit=10",
    query: { chain: qp("string", "Optional chain filter (e.g. Base, Ethereum, Arbitrum)"), symbol: qp("string", "Optional token symbol substring (e.g. USDC, ETH)"), stablecoin: qp("string", "Set 'true' for stablecoin pools only"), minTvl: qp("integer", "Minimum TVL in USD (default 1000000)"), limit: qp("integer", "Max pools (1-50)") },
    output: { type: "object", properties: { count: { type: "integer" }, pools: { type: "array", items: { type: "object" } } }, required: ["count", "pools"] },
    run: (s) => fetchDefiYields(s.get("chain") || "", s.get("symbol") || "", ["true", "1", "yes"].includes((s.get("stablecoin") || "").toLowerCase()), Number(s.get("minTvl") || 1000000), Number(s.get("limit") || 15)),
  },
  "/v1/defi-protocols": {
    amt: "5000",
    tag: "Crypto",
    desc: "Live DeFi protocols TVL & 1h/1d/7d momentum leaderboard (DeFiLlama), filterable by chain, category & name",
    params: "?chain=Base&limit=15",
    query: { chain: qp("string", "Optional chain filter (e.g. Base, Ethereum, Solana)"), category: qp("string", "Optional category (e.g. Dexs, Lending, Bridge)"), q: qp("string", "Optional name/symbol filter"), limit: qp("integer", "Max protocols (1-50)") },
    output: { type: "object", properties: { count: { type: "integer" }, protocols: { type: "array", items: { type: "object" } } }, required: ["count", "protocols"] },
    run: (s) => fetchDefiProtocols(s.get("chain") || "", s.get("category") || "", s.get("q") || "", Number(s.get("limit") || 20)),
  },
  "/v1/gas-tracker": {
    amt: "2000",
    tag: "Crypto",
    desc: "Live multi-chain EVM gas oracle (Base, Ethereum, Arbitrum, Optimism, Polygon) with Gwei & estimated USD transfer/swap costs",
    params: "?chains=base,ethereum,arbitrum,optimism,polygon",
    query: { chains: qp("string", "Comma-separated chains: base,ethereum,arbitrum,optimism,polygon") },
    output: { type: "object", properties: { cheapestChain: { type: "string" }, count: { type: "integer" }, chains: { type: "array", items: { type: "object" } } }, required: ["cheapestChain", "count", "chains"] },
    run: (s) => fetchGasTracker(s.get("chains") || "base,ethereum,arbitrum,optimism,polygon"),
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
      description: "Zero-proxy structured data, intelligence, research & enrichment APIs for AI agents paid per call in Base USDC via x402.",
      "x-guidance": "All /v1/* GET endpoints are paid via x402 (Base mainnet USDC, $0.001-$0.010/call) and settle only after upstream data succeeds. Pass query parameters per endpoint schema. Use GET /sample/hn for a free sample.",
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

function escapeHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function buildLandingHtml(origin) {
  const routeEntries = Object.entries(ROUTES);
  const routeCount = routeEntries.length;
  const toolCount = routeCount + 1;
  const rows = routeEntries
    .map(([path, r]) => {
      const price = `$${(Number(r.amt) / 1e6).toFixed(3)}`;
      return `<tr><td><code>${escapeHtml(path)}</code></td><td>${escapeHtml(r.tag)}</td><td>${escapeHtml(price)}</td><td>${escapeHtml(r.desc)}</td><td><code>${escapeHtml(r.params || "")}</code></td></tr>`;
    })
    .join("");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Agent Data Edge — ${routeCount} x402 APIs &amp; ${toolCount}-Tool Hosted MCP Server</title>
<style>
  body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:1040px;margin:0 auto;padding:2rem 1.25rem;background:#0b1120;color:#e2e8f0;line-height:1.55}
  a{color:#38bdf8;text-decoration:none}a:hover{text-decoration:underline}
  h1,h2{color:#f8fafc;margin-top:1.75rem}
  .badges{display:flex;flex-wrap:wrap;gap:.75rem;align-items:center;margin:1rem 0}
  pre{background:#111827;border:1px solid #1e293b;border-radius:8px;padding:1rem;overflow-x:auto}
  code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.9em;color:#7dd3fc}
  table{width:100%;border-collapse:collapse;margin-top:1rem;font-size:.92rem}
  th,td{border-bottom:1px solid #1e293b;padding:.55rem .5rem;text-align:left;vertical-align:top}
  th{color:#94a3b8;font-weight:600}
  .links{display:flex;flex-wrap:wrap;gap:1rem;margin:1rem 0}
  .pill{background:#1e293b;padding:.4rem .8rem;border-radius:6px;display:inline-block}
</style>
</head>
<body>
  <h1>Agent Data Edge — ${routeCount} x402 APIs &amp; ${toolCount}-Tool Hosted MCP Server</h1>
  <p>Zero-proxy structured data, DeFi/DEX/wallet analytics, company intelligence, contact finder, x402 auditor, SEO audits, research briefs, and B2B lead enrichment for AI agents. Pay per call in Base USDC via <strong>x402</strong> (no signup, no API key) or use <strong>RapidAPI</strong>.</p>
  <div class="badges">
    <a href="https://glama.ai/mcp/connectors/io.github.omerblau/x402-agent-data-edge"><img src="https://glama.ai/mcp/connectors/io.github.omerblau/x402-agent-data-edge/badges/score.svg" alt="Agent Data Edge MCP connector on Glama"></a>
    <a href="https://allmcps.com/mcp/x402-agent-data-edge-api-cloudflare-worker"><img src="https://allmcps.com/api/badge/x402-agent-data-edge-api-cloudflare-worker" alt="AllMCPs Verified"></a>
    <a href="https://mcpservers.org/servers/omerblau/x402-agent-data-edge"><img src="https://mcpservers.org/badge.svg" alt="Listed on mcpservers.org"></a>
    <a href="https://m8ven.ai/mcp/omerblau/agent-data-actors?s=readme"><img src="https://m8ven.ai/badge/mcp/omerblau/agent-data-actors" alt="M8ven Score"></a>
  </div>
  <div class="links">
    <a class="pill" href="https://glama.ai/mcp/connectors/io.github.omerblau/x402-agent-data-edge">Glama MCP Connector</a>
    <a class="pill" href="https://rapidapi.com/OmerBlau/api/agent-data-edge">RapidAPI Hub (Free + Pro)</a>
    <a class="pill" href="https://payapi.market/mcp">PayAPI Market</a>
    <a class="pill" href="https://www.x402scan.com/server/d4c0cd92-9093-4ccb-aad2-5c3b923bd4d4">x402scan Explorer</a>
    <a class="pill" href="https://402index.io">402index.io Directory</a>
    <a class="pill" href="https://github.com/omerblau/x402-agent-data-edge">GitHub Repo</a>
    <a class="pill" href="${escapeHtml(origin)}/openapi.json">OpenAPI 3.1</a>
    <a class="pill" href="${escapeHtml(origin)}/.well-known/mcp/server-card.json">MCP Server Card</a>
    <a class="pill" href="${escapeHtml(origin)}/llms.txt">llms.txt</a>
    <a class="pill" href="${escapeHtml(origin)}/sample/hn">Free Sample (/sample/hn)</a>
  </div>
  <h2>Hosted MCP Server (Streamable HTTP — ${toolCount} Tools)</h2>
  <pre><code>{
  "mcpServers": {
    "agent-data-edge": {
      "url": "${escapeHtml(origin)}/mcp"
    }
  }
}</code></pre>
  <h2>All ${routeCount} Paid Endpoints (Base Mainnet USDC)</h2>
  <table>
    <thead><tr><th>Endpoint</th><th>Category</th><th>Price</th><th>Description</th><th>Example</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>
  <h2>Free Browser &amp; Automation Tools</h2>
  <p>Chrome Extensions: <a href="https://chromewebstore.google.com/detail/ifhjeogjdlpplkjnojiiipiffcdmhmif">SEO &amp; Sitemap X-Ray</a> · <a href="https://chromewebstore.google.com/detail/mldhbbdhaglafgdipciljkcffmamklkj">Page2LLM (Markdown &amp; Token Counter)</a> · <a href="https://chromewebstore.google.com/detail/kgdghkdiegiflicompnimigkilppdngk">TechStack &amp; AI Readiness X-Ray</a> · <a href="https://chromewebstore.google.com/detail/dlimkkgnbjegkicaajpcffmlcdklicpp">Email &amp; Domain Trust X-Ray</a> · <a href="https://github.com/omerblau/agent-data-actors">9 Apify MCP Actors &amp; 5 n8n Templates</a></p>
</body>
</html>`;
}

export default {
  async fetch(request, env = {}) {
    const url = new URL(request.url);
    const payTo = env.USDC_PAY_TO || "0x49d445c472e3af8c149D9d36B16C84b7dB30B70b";
    const facilitator = env.X402_FACILITATOR || DEFAULT_FACILITATOR;

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });

    if (url.pathname === "/" && (request.headers.get("Accept") || "").includes("text/html")) {
      return new Response(buildLandingHtml(url.origin), {
        status: 200,
        headers: { ...CORS_HEADERS, "Content-Type": "text/html; charset=utf-8" },
      });
    }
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
    if (url.pathname === "/.well-known/402index-verify.txt") {
      return new Response("1bfe65a632d970d84601b88704ec484910a8cd2649f4bb690e0e6aa8385d95d7", {
        status: 200,
        headers: { ...CORS_HEADERS, "Content-Type": "text/plain; charset=utf-8" },
      });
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
    if (url.pathname === "/.well-known/mcp/server-card.json" || url.pathname === "/.well-known/mcp.json") {
      const tools = buildMcpTools();
      return json({
        serverInfo: {
          name: "Agent Data Edge MCP Server",
          version: "1.3.0",
          description: "26 real-time web, SEO, B2B lead enrichment, SEC EDGAR, and Base DeFi tools via Streamable HTTP MCP (free sample_hn + 25 x402 Base USDC / RapidAPI routes).",
          homepage: url.origin,
          repository: "https://github.com/omerblau/x402-agent-data-edge",
          registryId: "io.github.omerblau/x402-agent-data-edge",
        },
        transport: {
          type: "streamable-http",
          endpoint: `${url.origin}/mcp`,
        },
        authentication: {
          required: false,
          methods: ["none", "x402-base-usdc", "rapidapi-proxy-secret"],
        },
        capabilities: {
          tools: { listChanged: false },
        },
        toolCount: tools.length,
        tools,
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
          mcpServerCard: `${url.origin}/.well-known/mcp/server-card.json`,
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
