import test from "node:test";
import assert from "node:assert/strict";
import worker from "./src/index.js";

test("x402 v1 challenge uses Base mainnet short name + mainnet facilitator, and settles only after data succeeds", async () => {
  const env = { USDC_PAY_TO: "0x49d445c472e3af8c149D9d36B16C84b7dB30B70b", X402_FACILITATOR: "https://fac.test" };

  const unpaid = await worker.fetch(new Request("https://edge.example.com/v1/hn?q=ai"), env);
  assert.equal(unpaid.status, 402);
  assert.equal(unpaid.headers.get("Access-Control-Allow-Origin"), "*");
  const ch = await unpaid.json();
  assert.equal(ch.x402Version, 1);
  assert.equal(ch.accepts[0].network, "base");
  assert.equal(ch.accepts[0].resource, "https://edge.example.com/v1/hn");
  assert.ok(ch.accepts[0].outputSchema.input.queryParams.q);

  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init) => {
    const u = typeof input === "string" ? input : input.url;
    if (u.startsWith("https://fac.test/")) {
      const body = JSON.parse(init.body);
      calls.push({ op: u.split("/").pop(), body });
      if (u.endsWith("/verify")) return Response.json({ isValid: true, payer: "0xabc" });
      return Response.json({ success: true, transaction: "0xtx", network: "base", payer: "0xabc" });
    }
    if (u.includes("hn.algolia.com")) return Response.json({ hits: [{ objectID: "1", title: "t", points: 1 }] });
    return realFetch(input, init);
  };
  try {
    const header = btoa(JSON.stringify({ x402Version: 1, scheme: "exact", network: "base", payload: {} }));
    const paid = await worker.fetch(new Request("https://edge.example.com/v1/hn?q=ai", { headers: { "X-PAYMENT": header } }), env);
    assert.equal(paid.status, 200);
    assert.deepEqual(calls.map((c) => c.op), ["verify", "settle"]);
    assert.equal(calls[0].body.x402Version, 1);
    const pr = JSON.parse(atob(paid.headers.get("X-PAYMENT-RESPONSE")));
    assert.equal(pr.transaction, "0xtx");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("x402 v2 PAYMENT-REQUIRED / PAYMENT-SIGNATURE dual support + /sample/hn", async () => {
  const env = { USDC_PAY_TO: "0x49d445c472e3af8c149D9d36B16C84b7dB30B70b", X402_FACILITATOR: "https://fac.test" };

  const unpaid = await worker.fetch(new Request("https://edge.example.com/v1/hn?q=ai"), env);
  assert.equal(unpaid.status, 402);
  const reqHeader = unpaid.headers.get("PAYMENT-REQUIRED");
  assert.ok(reqHeader, "missing PAYMENT-REQUIRED header");
  const v2 = JSON.parse(atob(reqHeader));
  assert.equal(v2.x402Version, 2);
  assert.equal(v2.accepts[0].network, "eip155:8453");
  assert.equal(v2.accepts[0].amount, "1000");

  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init) => {
    const u = typeof input === "string" ? input : input.url;
    if (u.startsWith("https://fac.test/")) {
      const body = JSON.parse(init.body);
      calls.push({ op: u.split("/").pop(), body });
      if (u.endsWith("/verify")) return Response.json({ isValid: true, payer: "0xabc" });
      return Response.json({ success: true, transaction: "0xtxv2", network: "eip155:8453", payer: "0xabc" });
    }
    if (u.includes("hn.algolia.com")) return Response.json({ hits: [{ objectID: "1", title: "t", points: 1 }] });
    return realFetch(input, init);
  };
  try {
    const sample = await worker.fetch(new Request("https://edge.example.com/sample/hn"), env);
    assert.equal(sample.status, 200);
    const sampleJson = await sample.json();
    assert.equal(sampleJson.sample, true);

    const headerV2 = btoa(JSON.stringify({ x402Version: 2, scheme: "exact", network: "eip155:8453", payload: {} }));
    const paid = await worker.fetch(new Request("https://edge.example.com/v1/hn?q=ai", { headers: { "PAYMENT-SIGNATURE": headerV2 } }), env);
    assert.equal(paid.status, 200);
    assert.deepEqual(calls.map((c) => c.op), ["verify", "settle"]);
    assert.equal(calls[0].body.x402Version, 2);
    assert.equal(calls[0].body.paymentRequirements.network, "eip155:8453");
    const pr = JSON.parse(atob(paid.headers.get("PAYMENT-RESPONSE")));
    assert.equal(pr.transaction, "0xtxv2");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("all 31 routes including Unicode /v1/il-opendata return valid 402 + PAYMENT-REQUIRED + Bazaar example input", async () => {
  const env = { USDC_PAY_TO: "0x49d445c472e3af8c149D9d36B16C84b7dB30B70b" };
  const routes = [
    "/v1/jobs", "/v1/news", "/v1/il-opendata", "/v1/appstore", "/v1/validate-email",
    "/v1/seo", "/v1/hn", "/v1/sec", "/v1/podcasts",
    "/v1/markdown", "/v1/domain", "/v1/github", "/v1/arxiv",
    "/v1/fx", "/v1/crypto", "/v1/npm", "/v1/pypi",
    "/v1/tech-stack", "/v1/company-intel", "/v1/research-brief", "/v1/lead-enrich",
    "/v1/dex-token", "/v1/defi-chains", "/v1/wallet-intel", "/v1/crypto-sentiment",
    "/v1/contact-finder", "/v1/x402-check",
    "/v1/token-security", "/v1/defi-yields", "/v1/defi-protocols", "/v1/gas-tracker",
  ];
  for (const path of routes) {
    const res = await worker.fetch(new Request(`https://edge.example.com${path}`), env);
    assert.equal(res.status, 402, `${path} did not return 402`);
    const body = await res.json();
    assert.ok(Object.keys(body.extensions?.bazaar?.info?.input?.queryParams || {}).length > 0, `${path} missing bazaar example queryParams`);
    const hdr = res.headers.get("PAYMENT-REQUIRED");
    assert.ok(hdr, `${path} missing PAYMENT-REQUIRED header`);
    const decoded = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(hdr), (c) => c.charCodeAt(0))));
    assert.equal(decoded.x402Version, 2);
  }
});

test("hosted Streamable HTTP MCP endpoint /mcp handles initialize, tools/list, and tools/call", async () => {
  const env = { USDC_PAY_TO: "0x49d445c472e3af8c149D9d36B16C84b7dB30B70b" };
  const getRes = await worker.fetch(new Request("https://edge.example.com/mcp"), env);
  assert.equal(getRes.status, 200);
  const info = await getRes.json();
  assert.equal(info.protocol, "mcp");
  assert.equal(info.toolCount, 32);

  const initRes = await worker.fetch(new Request("https://edge.example.com/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
  }), env);
  assert.equal(initRes.status, 200);
  const initJson = await initRes.json();
  assert.equal(initJson.result.serverInfo.name, "x402-agent-data-edge");

  const listRes = await worker.fetch(new Request("https://edge.example.com/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
  }), env);
  const listJson = await listRes.json();
  assert.equal(listJson.result.tools.length, 32);
  assert.ok(listJson.result.tools.some((t) => t.name === "token_security"));
  assert.ok(listJson.result.tools.some((t) => t.name === "defi_yields"));
  assert.ok(listJson.result.tools.some((t) => t.name === "gas_tracker"));
  assert.ok(listJson.result.tools.some((t) => t.name === "sample_hn"));
  assert.ok(listJson.result.tools.some((t) => t.name === "fx"));
  assert.ok(listJson.result.tools.some((t) => t.name === "pypi"));
  assert.ok(listJson.result.tools.some((t) => t.name === "company_intel"));
  assert.ok(listJson.result.tools.some((t) => t.name === "lead_enrich"));
  assert.ok(listJson.result.tools.some((t) => t.name === "dex_token"));
  assert.ok(listJson.result.tools.some((t) => t.name === "wallet_intel"));
});

test("news and podcasts fallbacks succeed when primary upstreams return 403", async () => {
  const env = { USDC_PAY_TO: "0x49d445c472e3af8c149D9d36B16C84b7dB30B70b", RAPIDAPI_SECRET: "sec" };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const u = typeof input === "string" ? input : input.url;
    if (u.includes("news.google.com")) return new Response("Forbidden", { status: 403 });
    if (u.includes("bing.com/news")) {
      return new Response(`<rss><channel><item><title>AI Agents Surge</title><link>https://example.com/ai</link><pubDate>Sat, 26 Dec 2026 12:00:00 GMT</pubDate></item></channel></rss>`, { status: 200 });
    }
    if (u.includes("itunes.apple.com/search")) return new Response("Forbidden", { status: 403 });
    if (u.includes("api.fyyd.de")) {
      return Response.json({ status: 1, data: [{ id: 42, title: "Founder Pod", author: "Host", xmlURL: "https://example.com/feed.xml" }] });
    }
    return realFetch(input);
  };
  try {
    const newsRes = await worker.fetch(new Request("https://edge.example.com/v1/news?q=ai", { headers: { "X-RapidAPI-Proxy-Secret": "sec" } }), env);
    assert.equal(newsRes.status, 200);
    const nj = await newsRes.json();
    assert.equal(nj.count, 1);
    assert.equal(nj.source, "bing-news");

    const podRes = await worker.fetch(new Request("https://edge.example.com/v1/podcasts?q=founder", { headers: { "X-RapidAPI-Proxy-Secret": "sec" } }), env);
    assert.equal(podRes.status, 200);
    const pj = await podRes.json();
    assert.equal(pj.count, 1);
    assert.equal(pj.source, "fyyd");
  } finally {
    globalThis.fetch = realFetch;
  }
});
