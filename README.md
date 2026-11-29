# x402-agent-data-edge (Cloudflare Worker + Apify MCP Catalog)

Edge API gateway serving **9 x402 (Base Mainnet USDC) / RapidAPI** endpoints for AI agents, plus links to our **Apify Store MCP Actors**.

## Live Discovery Endpoints
- `GET /health`
- `GET /catalog`
- `GET /.well-known/x402.json`
- `GET /.well-known/agent.json`
- `GET /llms.txt`

## Paid Data Endpoints (`x402` Base USDC)
| Endpoint | Description | Price (micro-USDC) |
|---|---|---|
| `/v1/jobs` | Live tech & remote jobs (Remotive + Arbeitnow) | `5000` (`$0.005`) |
| `/v1/news` | Google News RSS structured articles | `2000` (`$0.002`) |
| `/v1/il-opendata` | Israel `data.gov.il` CKAN search | `5000` (`$0.005`) |
| `/v1/appstore` | Apple App Store customer reviews & ratings | `2000` (`$0.002`) |
| `/v1/validate-email` | Email syntax + Cloudflare DNS MX check | `1000` (`$0.001`) |
| `/v1/seo` | Live webpage SEO metadata & H1 audit | `2000` (`$0.002`) |
| `/v1/hn` | Hacker News Algolia story & trend search | `1000` (`$0.001`) |
| `/v1/sec` | SEC EDGAR full-text filings & Form D search | `2000` (`$0.002`) |
| `/v1/podcasts` | Apple Podcasts directory & RSS feed search | `1000` (`$0.001`) |

## Apify Store MCP Actors (`omerblau`)
- [ats-remote-jobs-mcp](https://apify.com/omerblau/ats-remote-jobs-mcp) (Live)
- [google-news-rss-mcp](https://apify.com/omerblau/google-news-rss-mcp) (Live)
- [il-opendata-mcp](https://apify.com/omerblau/il-opendata-mcp) (Live)
- [apple-app-store-mcp](https://apify.com/omerblau/apple-app-store-mcp) (Live)
- [bulk-email-dns-validator-mcp](https://apify.com/omerblau/bulk-email-dns-validator-mcp) (Live)
- [website-seo-sitemap-audit-mcp](https://github.com/omerblau/website-seo-sitemap-audit-mcp) (Repo)
- [hackernews-research-mcp](https://github.com/omerblau/hackernews-research-mcp) (Repo)
- [sec-edgar-filings-mcp](https://github.com/omerblau/sec-edgar-filings-mcp) (Repo)
- [podcast-rss-episodes-mcp](https://github.com/omerblau/podcast-rss-episodes-mcp) (Repo)
