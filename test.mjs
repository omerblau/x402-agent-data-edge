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
});
