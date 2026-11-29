import test from "node:test";
import assert from "node:assert/strict";
import worker from "./src/index.js";

test("Cloudflare Worker handles /health, 402 x402 challenge, and RapidAPI-authorized /v1/news", async () => {
  const env = {
    USDC_PAY_TO: "0x49d445c472e3af8c149D9d36B16C84b7dB30B70b",
    RAPIDAPI_SECRET: "test-secret-123",
  };

  const h = await worker.fetch(new Request("https://edge.example.com/health"), env);
  assert.equal(h.status, 200);
  const hj = await h.json();
  assert.equal(hj.payTo, env.USDC_PAY_TO);

  const unpaid = await worker.fetch(new Request("https://edge.example.com/v1/jobs?q=engineer"), env);
  assert.equal(unpaid.status, 402);
  const p = await unpaid.json();
  assert.equal(p.accepts[0].network, "eip155:8453");
  assert.equal(p.accepts[0].payTo, env.USDC_PAY_TO);

  const authNews = await worker.fetch(
    new Request("https://edge.example.com/v1/news?q=AI&limit=3", {
      headers: { "X-RapidAPI-Proxy-Secret": "test-secret-123" },
    }),
    env
  );
  assert.equal(authNews.status, 200);
  const nj = await authNews.json();
  assert.ok(nj.count > 0, "Expected live Google News articles");
});
