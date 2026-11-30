# Provibe Signal Worker

A small Cloudflare Worker that records which AI bots (GPTBot, ChatGPT-User, ClaudeBot, PerplexityBot and others)
read your site. It passes every request through and reports AI bots to Provibe Signal after the response is sent.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/piyush2you/provibe-signal-worker)

## Settings

| Name | Type | Value |
| --- | --- | --- |
| `SITE_KEY` | variable | Your site key (`sk_...`) |
| `SITE_SECRET` | secret | Your site secret (`ss_...`) |
| `INGEST_URL` | variable | Shown in Provibe Signal |
| `INJECT_SCRIPT` | variable | `true` also adds the visit tracking tag |

After deploying, add a route such as `example.com/*` (the DNS record must be proxied) and set its failure mode to
**Fail open**.

## What is sent

For AI bots only: page path without the query string, user agent, IP address (used to verify the bot), status code
and time. Nothing is sent about other visitors unless `INJECT_SCRIPT` is on.
