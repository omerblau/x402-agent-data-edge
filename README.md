# x402-agent-data-edge (Hosted MCP Server + x402 Edge API)

[![AllMCPs Verified](https://allmcps.com/api/badge/x402-agent-data-edge-api-cloudflare-worker)](https://allmcps.com/mcp/x402-agent-data-edge-api-cloudflare-worker?verify=d2224164-41d3-48bc-af4e-bcc41381f490)
[![Listed on mcpservers.org](https://mcpservers.org/badge.svg)](https://mcpservers.org/servers/omerblau/x402-agent-data-edge)
[![Agent Data Edge MCP connector](https://glama.ai/mcp/connectors/io.github.omerblau/x402-agent-data-edge/badges/score.svg)](https://glama.ai/mcp/connectors/io.github.omerblau/x402-agent-data-edge)
[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-omerblau-x402-agent-data-edge-ad82866d/badge.svg)](https://www.tensorblock.co/mcp/servers/github-omerblau-x402-agent-data-edge-ad82866d)


Cloudflare Worker hosting a **Streamable HTTP MCP server (`/mcp`)**, an interactive HTML catalog (`/`), and **31 x402 (Base Mainnet USDC) / RapidAPI** data, crypto/DeFi, token security, yields, intelligence, research, and enrichment endpoints for AI agents, plus links to our **Apify Store MCP Actors** and **Chrome Web Store Extensions**.

## Hosted MCP Server (`Streamable HTTP`)
- **Endpoint:** `https://x402-agent-data-edge.omerblau.workers.dev/mcp`
- **Protocol:** JSON-RPC 2.0 (`initialize`, `tools/list`, `tools/call`, `ping`)
- **MCP Tools (32):** `sample_hn` (free sample) + all 31 `/v1/*` tools below
- **Official MCP Registry:** `io.github.omerblau/x402-agent-data-edge`
- **mcpservers.org Listing:** https://mcpservers.org/servers/omerblau/x402-agent-data-edge
- **AllMCPs Listing (Ownership Verified):** https://allmcps.com/mcp/x402-agent-data-edge-api-cloudflare-worker
- **RapidAPI Hub (Free + Pro `$4.99/mo`):** https://rapidapi.com/OmerBlau/api/agent-data-edge
- **PayAPI Market (Settlement-Verified Agent Catalog):** https://payapi.market/mcp
- **x402scan Directory:** https://www.x402scan.com/server/d4c0cd92-9093-4ccb-aad2-5c3b923bd4d4
- **402index.io Directory (Verified):** https://402index.io

```json
{
  "mcpServers": {
    "agent-data-edge": {
      "url": "https://x402-agent-data-edge.omerblau.workers.dev/mcp"
    }
  }
}
```

## Live Discovery Endpoints
- `GET /mcp` (MCP server info) & `POST /mcp` (Streamable HTTP JSON-RPC)
- `GET /.well-known/mcp/server-card.json` (MCP Server Card)
- `GET /openapi.json`
- `GET /health`
- `GET /catalog`
- `GET /.well-known/x402.json`
- `GET /.well-known/agent.json`
- `GET /llms.txt`

## Paid Data & Intelligence Endpoints (`x402` Base USDC)
| Endpoint | Description | Price (micro-USDC) | PayAPI Market |
|---|---|---|---|
| `/v1/company-intel` | Composite company intelligence: website, tech stack, DNS/SPF/DMARC, RDAP, social links & HN mentions | `10000` (`$0.010`) | Pending verification |
| `/v1/research-brief` | Multi-source research brief: Wikipedia + live news + Hacker News + GitHub + arXiv | `10000` (`$0.010`) | Pending verification |
| `/v1/lead-enrich` | B2B lead email enrichment: deliverability, mail provider, role/free/disposable flags, SPF/DMARC & company site | `10000` (`$0.010`) | Pending verification |
| `/v1/tech-stack` | Website tech stack, CDN/hosting, security headers score, robots/sitemap/llms.txt & DNS NS audit | `5000` (`$0.005`) | Pending verification |
| `/v1/jobs` | Live tech & remote jobs (Remotive + Jobicy + Himalayas + Arbeitnow) | `5000` (`$0.005`) | Re-test requested |
| `/v1/il-opendata` | Israel `data.gov.il` CKAN search | `5000` (`$0.005`) | [Verified](https://payapi.market/api/agent-data-edge-v1-il-opendata) |
| `/v1/markdown` | URL → clean LLM-ready Markdown & metadata reader | `2000` (`$0.002`) | [Verified](https://payapi.market/api/agent-data-edge-v1-markdown) |
| `/v1/domain` | Live DNS (A/AAAA/MX/TXT/NS), SPF/DMARC & RDAP intel | `2000` (`$0.002`) | [Verified](https://payapi.market/api/agent-data-edge-v1-domain) |
| `/v1/seo` | Live webpage SEO metadata & H1 audit | `2000` (`$0.002`) | [Verified](https://payapi.market/api/agent-data-edge-v1-seo) |
| `/v1/sec` | SEC EDGAR full-text filings & Form D search | `2000` (`$0.002`) | [Verified](https://payapi.market/api/agent-data-edge-v1-sec) |
| `/v1/news` | Structured news RSS & trend articles | `2000` (`$0.002`) | Re-test requested |
| `/v1/appstore` | Apple App Store customer reviews, ratings & app metadata | `2000` (`$0.002`) | Re-test requested |
| `/v1/validate-email` | Email syntax + Cloudflare DNS MX check | `1000` (`$0.001`) | [Verified](https://payapi.market/api/agent-data-edge-v1-validate-email) |
| `/v1/hn` | Hacker News Algolia story & trend search | `1000` (`$0.001`) | [Verified](https://payapi.market/api/agent-data-edge-v1-hn) |
| `/v1/github` | GitHub repository search (stars, forks, license, topics) | `1000` (`$0.001`) | [Verified](https://payapi.market/api/agent-data-edge-v1-github) |
| `/v1/arxiv` | arXiv research paper search with abstracts & PDF links | `1000` (`$0.001`) | [Verified](https://payapi.market/api/agent-data-edge-v1-arxiv) |
| `/v1/fx` | Live ECB foreign exchange currency rates | `1000` (`$0.001`) | [Verified](https://payapi.market/api/agent-data-edge-v1-fx) |
| `/v1/crypto` | Live crypto prices (Coinbase public exchange rates) | `1000` (`$0.001`) | [Verified](https://payapi.market/api/agent-data-edge-v1-crypto) |
| `/v1/npm` | npm package latest version, license & weekly downloads | `1000` (`$0.001`) | [Verified](https://payapi.market/api/agent-data-edge-v1-npm) |
| `/v1/pypi` | PyPI Python package version, summary & dependencies | `1000` (`$0.001`) | [Verified](https://payapi.market/api/agent-data-edge-v1-pypi) |
| `/v1/podcasts` | Podcast directory & RSS feed search | `1000` (`$0.001`) | Re-test requested |
| `/v1/dex-token` | Live DEX token pairs, USD price, 24h volume & price changes (DexPaprika/GeckoTerminal) | `5000` (`$0.005`) | Pending verification |
| `/v1/defi-chains` | Live DeFi Total Value Locked (TVL) & chain market share (DeFiLlama) | `3000` (`$0.003`) | Pending verification |
| `/v1/wallet-intel` | Multi-chain EVM wallet inspector: ETH/USDC balances, nonce, contract check & gas (Base/ETH/ARB/OP) | `5000` (`$0.005`) | Pending verification |
| `/v1/crypto-sentiment` | Crypto market regime: Fear & Greed Index (7d), BTC/ETH/SOL prices, top DeFi TVL & news | `3000` (`$0.003`) | Pending verification |
| `/v1/contact-finder` | Company contact finder: crawls homepage, /contact, /about & /privacy for public role emails, phones & socials | `10000` (`$0.010`) | Pending verification |
| `/v1/x402-check` | Pre-payment x402 endpoint auditor: HTTP 402 challenge, v1/v2 networks, USDC price, payTo & Bazaar v2 validity | `2000` (`$0.002`) | Pending verification |
| `/v1/token-security` | Pre-trade EVM token security & honeypot check (GoPlus): taxes, open-source, proxy, mintable & risk verdict | `5000` (`$0.005`) | Pending verification |
| `/v1/defi-yields` | Live DeFi yield & stablecoin APY screener (DeFiLlama) filtered by chain, token & min TVL | `5000` (`$0.005`) | Pending verification |
| `/v1/defi-protocols` | Live DeFi protocols TVL & 1h/1d/7d momentum leaderboard (DeFiLlama) | `5000` (`$0.005`) | Pending verification |
| `/v1/gas-tracker` | Live multi-chain EVM gas oracle (Base/ETH/ARB/OP/POL) with Gwei & estimated USD swap costs | `2000` (`$0.002`) | Pending verification |

## Apify Store MCP Actors (`omerblau`)
- [ats-remote-jobs-mcp](https://apify.com/omerblau/ats-remote-jobs-mcp)
- [google-news-rss-mcp](https://apify.com/omerblau/google-news-rss-mcp)
- [il-opendata-mcp](https://apify.com/omerblau/il-opendata-mcp)
- [apple-app-store-mcp](https://apify.com/omerblau/apple-app-store-mcp)
- [bulk-email-dns-validator-mcp](https://apify.com/omerblau/bulk-email-dns-validator-mcp)
- [website-seo-sitemap-audit-mcp](https://apify.com/omerblau/website-seo-sitemap-audit-mcp)
- [hackernews-research-mcp](https://apify.com/omerblau/hackernews-research-mcp)
- [sec-edgar-filings-mcp](https://apify.com/omerblau/sec-edgar-filings-mcp)
- [podcast-rss-episodes-mcp](https://apify.com/omerblau/podcast-rss-episodes-mcp)

## Published Chrome Web Store Extensions (Free Local Tools)
- [SEO & Sitemap X-Ray](https://chromewebstore.google.com/detail/ifhjeogjdlpplkjnojiiipiffcdmhmif) — Instant technical SEO & sitemap auditor
- [Page2LLM](https://chromewebstore.google.com/detail/mldhbbdhaglafgdipciljkcffmamklkj) — Copy any webpage as clean Markdown with LLM token counter
- [TechStack & AI Readiness X-Ray](https://chromewebstore.google.com/detail/kgdghkdiegiflicompnimigkilppdngk) — 1-click frameworks, CDN, analytics & `llms.txt` detector
- [Email & Domain Trust X-Ray](https://chromewebstore.google.com/detail/dlimkkgnbjegkicaajpcffmlcdklicpp) — 1-click MX, SPF, DMARC & disposable email deliverability checker
