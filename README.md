# Tweak

A Chrome extension that finds a similar clothing item with **one feature changed**. You're shopping, you like an item but want it shorter / cropped / longer-sleeved / in a different style — open Tweak, say what you'd change in plain language, and it surfaces real alternatives that keep what you liked and change what you didn't.

<!-- DEMO: Record a 20-30s screen capture of using it on a real product page, save it as docs/demo.gif, and it will show here. A GIF/video near the top is the single most important part of this README. -->
![Tweak demo](docs/demo.gif)

## What it does

1. You open the side panel on a clothing product page and type a request, e.g. *"I like this but I want it cropped."*
2. The extension reads the product you're viewing directly from the page (name, category, description).
3. A backend service sends that product plus your request to an LLM, which produces a structured search query that keeps the item's defining attributes and applies your one change.
4. The backend searches a shopping catalog with that query and returns real, in-stock alternatives — shown as clickable cards with image, price, and link.

## How it's built

Tweak is a small full-stack application:

- **Frontend** — a Chrome extension (Manifest V3, vanilla JS). A side-panel chat UI, plus an on-demand page reader that extracts the current product from the page's structured data.
- **Backend** — a Node.js / Express service that holds API credentials, interprets the request with the Anthropic API (Claude), and queries a product-search API (SerpApi / Google Shopping).

```
Extension (side panel)
   reads current product from the page (JSON-LD / meta tags)
        |
        v  HTTP
Backend (Express)
   - asks Claude to turn {product + change} into a search query
   - searches the shopping catalog
        |
        v
Extension renders the alternatives as product cards
```

## Design decisions

A few choices that shaped the project:

**A backend proxy instead of calling APIs from the extension.** API keys can't live in client-side extension code — anyone who installs it can read them. So credentials stay server-side and the extension only ever talks to the backend. This is also what makes it genuinely full-stack rather than a frontend calling third-party APIs directly.

**Lease search, don't build a catalog.** Matching against a universe of products is the hard, expensive part of this problem (companies in this space maintain catalogs of hundreds of millions of items). Rather than attempt that, Tweak queries an existing shopping-search API. The interesting work is in *interpreting the request*, not in owning the inventory.

**An LLM for interpretation, with guaranteed-structured output.** Turning "I like this but cropped" into a good search query — keeping material, neckline, and silhouette while changing length — is exactly what language models are good at. To make the output reliably machine-readable, the request prefills the model's reply with an opening brace so it must return JSON, and the server defensively extracts the JSON object before parsing.

**Standards-based page reading.** The extractor reads schema.org structured data (`Product` / `BreadcrumbList`) and standard meta tags rather than site-specific selectors, so it works across many retailers without per-site code, degrading gracefully when a site exposes less.

**Privacy posture.** The extension reads a page only when the user explicitly sends a request — never silently in the background.

## Limitations and future work

This is a working prototype, not a finished product. Known limits:

- **Color and visual matching.** Tweak matches on text attributes (type, material, silhouette). It does not match on color or visual appearance — color often isn't in a page's structured data, and true visual similarity requires image-embedding search, which is out of scope here. This is the natural next direction.
- **Page-reading coverage.** It works on retailers that expose clean structured data; heavily-scripted sites that hide product data behind client rendering return less. A production version would add per-retailer adapters.
- **Permissions.** The dev build requests broad host access for reliable page reading; a production build would narrow this to specific retailer domains.
- **Single feature change.** The model is built around changing one attribute at a time.

## Running it locally

Requirements: Node.js 18+, a Chrome browser, an Anthropic API key, and a SerpApi key.

**Backend**
```bash
cd backend
npm install
# create a .env file with your keys:
#   ANTHROPIC_API_KEY=...
#   SERPAPI_API_KEY=...
node server.js
```
The server runs on `http://localhost:3000`.

**Extension**
1. Go to `chrome://extensions`, enable Developer mode.
2. Click "Load unpacked" and select the project folder.
3. With the backend running, open a clothing product page, click the Tweak icon, and type a request.

> Note: API keys are never committed. The `.env` file is gitignored and must be created locally.

## Tech

JavaScript, Chrome Extensions (Manifest V3), Node.js, Express, Anthropic API, SerpApi.

<!-- Built by Erica Ma -->
