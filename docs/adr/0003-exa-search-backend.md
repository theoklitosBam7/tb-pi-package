# Use the Exa Search API for web_search

`web_search` scraped DuckDuckGo's HTML page and fell back to its Lite page. In December 2026, DuckDuckGo answered most of these requests with an anti-bot challenge (HTTP 202 with `anomaly-modal`). The block did not depend on headers, request method, or network. These pages are not an API, and DuckDuckGo blocks automated clients on purpose. The tool also reported a block as "No results found.", so an agent could conclude that no sources existed. See issue #72.

We decided to replace DuckDuckGo with the [Exa Search API](https://exa.ai/docs/reference/search). The tool sends one `POST https://api.exa.ai/search` request with `type: "auto"` and highlights limited to 500 characters per result (`highlights.maxCharacters`). Exa treats that limit as a soft budget, so the tool also cuts each snippet to 500 characters. It maps each result to the existing title, URL, and snippet. The request goes through `guardedRequest` with `allowedHosts: ["api.exa.ai"]`, so it keeps the destination checks, the 1 MiB cap, the deadline, and cancellation. `guardedRequest` can now send a JSON `POST` with extra headers. It refuses redirects for such a request, because a redirect would drop the body or send it and the key to another URL.

The tool needs `EXA_API_KEY` and fails with a clear error without it. It does not fall back to DuckDuckGo, because that fallback is blocked and would hide the real failure. Exa's keyless MCP mode hit its free rate limit on the first call, so we did not use it. HTTP 401, 402, and 429 become specific errors. Only a successful empty response returns "No results found."

We compared Exa with Tavily, the Brave Search API, Serper, and a self-hosted SearXNG. We chose Exa because its free monthly allowance needs no card and its results include page highlights. Brave needs a card, Serper's free allowance does not renew, and SearXNG queries other engines that can block it too.

**Consequences:** Search now depends on a third-party account, its allowance, and its rate limits. Queries go to Exa, and the key must stay out of output and logs. `web_fetch` does not change.
