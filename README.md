# Tweak

A Chrome extension that finds a similar clothing item with **one feature changed**. You're shopping, you like an item but want it shorter / cropped / longer-sleeved / in a different style — open Tweak, say what you'd change in plain language, and it surfaces real alternatives that keep what you liked and change what you didn't.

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
   reads current product from the page (JSON-LD / OG tags: name, image, price, brand)
        |
        v  HTTP
Backend (Express)
   1. Claude reads the product + photo (vision) and the request ->
      structured intent { keep, change, searchQuery, altQueries }
   2. searches the catalog with several query variants, merges + de-dupes
      into a wide candidate pool (~40 items)
   3. Claude re-ranks the pool against "keep X, change Y", returning the
      best matches each with a one-line reason and a similar price band
        |
        v
Extension renders the ranked alternatives as cards (with "why it matches",
plus refine chips: cheaper / different color / dressier)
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

- **Color and visual matching.** Tweak reads the product *photo* with Claude's vision to pick up color, pattern, and fabric, and — when a Voyage AI key is present — also runs a **visual/color re-ranking** pass: it embeds the original image and every candidate thumbnail with `voyage-multimodal-3` and blends that visual similarity with the LLM rank (for a color *change*, it matches toward the target color as text instead of the original image). Each card shows a "✨ N% match" visual score. This still re-ranks a keyword-retrieved candidate set rather than searching a full image index, so it's bounded by what the shopping API surfaces — a dedicated vector catalog would be the next step up.
- **Page-reading coverage.** It works on retailers that expose clean structured data (JSON-LD / Open Graph: name, image, price, brand); heavily-scripted sites that hide product data behind client rendering return less. A production version would add per-retailer adapters.
- **Permissions.** The dev build requests broad host access for reliable page reading; a production build would narrow this to specific retailer domains.
- **Single feature change.** The model is built around changing one attribute at a time.

## Running it locally

Requirements: Node.js 18+, a Chrome browser, an Anthropic API key, and a SerpApi key.
Optionally a Voyage AI key to enable visual/color search (the app runs fine without it).

**Backend**
```bash
cd backend
npm install
# create a .env file with your keys:
#   ANTHROPIC_API_KEY=...
#   SERPAPI_API_KEY=...
#   VOYAGE_API_KEY=...   # optional — enables visual/color search
npm start          # (or: node server.js)
```
The server runs on `http://localhost:3000`. **Keep this terminal open while using the
extension** — the side panel talks to this server, so if it isn't running you'll see
"couldn't reach the server." To confirm it's up, open `http://localhost:3000` in a
browser; you should see "Tweak backend is running ✓".

**Extension**
1. Go to `chrome://extensions`, enable Developer mode.
2. Click "Load unpacked" and select the project folder.
3. With the backend running, open a clothing product page, click the Tweak icon, and type a request.

> Note: API keys are never committed. The `.env` file is gitignored and must be created locally.

> **Enabling visual/color search.** Add a `VOYAGE_API_KEY` to `.env` to turn on the
> image-embedding pass. Voyage's free tier throttles image requests heavily — add a
> payment method in the [Voyage dashboard](https://dashboard.voyageai.com/) to lift it
> (the voyage-3 series includes 200M free tokens, so normal use stays free). On startup
> the server prints whether visual search is `ON` or `OFF`.

## Tech

JavaScript, Chrome Extensions (Manifest V3), Node.js, Express, Anthropic API, SerpApi.

<!-- Built by Erica Ma -->
