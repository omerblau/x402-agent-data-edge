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
