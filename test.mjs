import test from "node:test";
import assert from "node:assert/strict";
import worker from "./src/index.js";

test("Cloudflare Worker handles /health, 402 x402 challenge, and new /v1/appstore + /v1/validate-email", async () => {
  const env = {
    USDC_PAY_TO: "0x49d445c472e3af8c149D9d36B16C84b7dB30B70b",
    RAPIDAPI_SECRET: "test-secret-123",
  };

  const h = await worker.fetch(new Request("https://edge.example.com/health"), env);
  assert.equal(h.status, 200);

  const unpaid = await worker.fetch(new Request("https://edge.example.com/v1/appstore?appId=1232780281"), env);
  assert.equal(unpaid.status, 402);
  const unpaidJson = await unpaid.json();
  assert.equal(unpaidJson.extensions?.bazaar?.info?.input?.queryParams?.appId, "1232780281");

  const emailRes = await worker.fetch(
    new Request("https://edge.example.com/v1/validate-email?email=test@gmail.com", {
      headers: { "X-RapidAPI-Proxy-Secret": "test-secret-123" },
    }),
    env
  );
  assert.equal(emailRes.status, 200);
  const ej = await emailRes.json();
  assert.equal(ej.hasMx, true);

  for (const r of ["/v1/seo", "/v1/hn", "/v1/sec", "/v1/podcasts"]) {
    const res = await worker.fetch(new Request(`https://edge.example.com${r}`), env);
    assert.equal(res.status, 402);
  }
  const hnRes = await worker.fetch(
    new Request("https://edge.example.com/v1/hn?q=ai&limit=2", {
      headers: { "X-RapidAPI-Proxy-Secret": "test-secret-123" },
    }),
    env
  );
  assert.equal(hnRes.status, 200);
  const hj = await hnRes.json();
  assert.ok(hj.count > 0);

  const x402Manifest = await worker.fetch(new Request("https://edge.example.com/.well-known/x402.json"), env);
  assert.equal(x402Manifest.status, 200);
  const xm = await x402Manifest.json();
  assert.equal(xm.endpoints.length, 31);

  const htmlHome = await worker.fetch(new Request("https://edge.example.com/", { headers: { Accept: "text/html" } }), env);
  assert.equal(htmlHome.status, 200);
  const htmlBody = await htmlHome.text();
  assert.ok(htmlBody.includes("allmcps.com/mcp/x402-agent-data-edge-api-cloudflare-worker"));
  assert.ok(htmlBody.includes("/v1/dex-token"));

  const agentCard = await worker.fetch(new Request("https://edge.example.com/.well-known/agent.json"), env);
  assert.equal(agentCard.status, 200);
  const ac = await agentCard.json();
  assert.equal(ac.apifyActors.length, 9);

  const mcpCard = await worker.fetch(new Request("https://edge.example.com/.well-known/mcp/server-card.json"), env);
  assert.equal(mcpCard.status, 200);
  const mc = await mcpCard.json();
  assert.equal(mc.toolCount, 32);
  assert.equal(mc.transport.type, "streamable-http");

  const llms = await worker.fetch(new Request("https://edge.example.com/llms.txt"), env);
  assert.equal(llms.status, 200);
  const llmsText = await llms.text();
  assert.ok(llmsText.includes("/v1/hn"));

  const openapi = await worker.fetch(new Request("https://edge.example.com/openapi.json"), env);
  assert.equal(openapi.status, 200);
  const oa = await openapi.json();
  assert.equal(oa.openapi, "3.1.0");
  assert.ok(oa.info["x-guidance"]);
  assert.equal(oa.paths["/v1/jobs"].get["x-payment-info"].price.amount, "0.005000");
  assert.ok(oa.paths["/v1/jobs"].get.parameters.length >= 2);
  assert.ok(oa.paths["/v1/jobs"].get.responses["200"].content["application/json"].schema);
  assert.deepEqual(oa.paths["/sample/hn"].get.security, []);

  // Verify fixed /v1/jobs?q=typescript returns non-empty results
  const jobsRes = await worker.fetch(
    new Request("https://edge.example.com/v1/jobs?q=typescript&limit=5", {
      headers: { "X-RapidAPI-Proxy-Secret": "test-secret-123" },
    }),
    env
  );
  assert.equal(jobsRes.status, 200);
  const jobsJson = await jobsRes.json();
  assert.ok(jobsJson.count > 0, "Expected /v1/jobs?q=typescript to return jobs");

  // Verify new composite routes
  const leadRes = await worker.fetch(
    new Request("https://edge.example.com/v1/lead-enrich?email=support@stripe.com", {
      headers: { "X-RapidAPI-Proxy-Secret": "test-secret-123" },
    }),
    env
  );
  assert.equal(leadRes.status, 200);
  const lj = await leadRes.json();
  assert.equal(lj.deliverable, true);
  assert.equal(lj.isRoleAccount, true);

  // Verify /v1/contact-finder, /v1/x402-check, and new DeFi routes return valid 402 + Bazaar v2 schema
  for (const p of [
    "/v1/contact-finder?domain=stripe.com",
    "/v1/x402-check?url=https://example.com",
    "/v1/token-security?chain=base&address=0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    "/v1/defi-yields?chain=Base&stablecoin=true",
    "/v1/defi-protocols?chain=Base",
    "/v1/gas-tracker?chains=base,ethereum",
  ]) {
    const r = await worker.fetch(new Request(`https://edge.example.com${p}`), env);
    assert.equal(r.status, 402);
    const b = await r.json();
    assert.equal(b.extensions?.bazaar?.schema?.properties?.output?.properties?.type?.const, "json");
  }
});
