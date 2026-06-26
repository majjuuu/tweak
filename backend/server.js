// server.js -- the Tweak backend

require('dotenv').config();

const express = require('express');
const cors = require('cors');

const app = express();
const PORT = process.env.PORT || 3000; // hosts (Render/Railway/etc.) assign a port via env

app.use(cors());
app.use(express.json({ limit: '1mb' }));

// The parse step does the hard reasoning (infer current attribute value, pick a
// clearly-different target, emit guardrail terms) and needs a stronger model.
// Ranking is comparison against an explicit rubric, where Haiku is fine + cheap.
const PARSE_MODEL = 'claude-sonnet-4-6';
const RANK_MODEL = 'claude-haiku-4-5-20251001';

// Multimodal embeddings (image + text in one space) for visual/color re-ranking.
const VOYAGE_MODEL = 'voyage-multimodal-3';
const VISUAL_WEIGHT = 0.5; // blend weight of visual similarity vs. the LLM rank

// ---------------------------------------------------------------------------
// Small Anthropic helper
// ---------------------------------------------------------------------------

// Calls the Claude Messages API and returns the assistant's text.
// `prefill` (optional) seeds the assistant turn so the reply must continue from it.
async function callClaude({ system, content, prefill, maxTokens = 400, model = RANK_MODEL }) {
  const messages = [{ role: 'user', content: content }];
  if (prefill) messages.push({ role: 'assistant', content: prefill });

  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({
      model: model,
      max_tokens: maxTokens,
      system: system,
      messages: messages
    })
  });

  const data = await response.json();
  if (!response.ok) {
    throw new Error('Claude API error: ' + JSON.stringify(data));
  }
  const text = (prefill || '') + data.content[0].text;
  return text;
}

// Calls Claude forcing a specific tool, and returns the tool's input object.
// Guarantees the result shape regardless of model (no prefill / parsing needed).
async function callClaudeTool({ system, content, tool, model, maxTokens = 600 }) {
  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({
      model: model,
      max_tokens: maxTokens,
      system: system,
      messages: [{ role: 'user', content: content }],
      tools: [tool],
      tool_choice: { type: 'tool', name: tool.name }
    })
  });

  const data = await response.json();
  if (!response.ok) {
    throw new Error('Claude API error: ' + JSON.stringify(data));
  }
  const block = (data.content || []).find(function (b) { return b.type === 'tool_use'; });
  if (!block) throw new Error('Model did not call the tool: ' + JSON.stringify(data));
  return block.input;
}

// Pulls the first balanced JSON value (object or array) out of model output.
function extractJson(raw, open, close) {
  const start = raw.indexOf(open);
  const end = raw.lastIndexOf(close);
  if (start === -1 || end === -1 || end < start) {
    throw new Error('No JSON found in model output: ' + raw.slice(0, 200));
  }
  return JSON.parse(raw.slice(start, end + 1));
}

// ---------------------------------------------------------------------------
// Step 1 -- interpret the shopper's request (vision-aware)
// ---------------------------------------------------------------------------

const PARSE_SYSTEM = `You convert a shopper's request into structured JSON for finding a similar clothing item with ONE feature changed.
You may be given the product the shopper is currently viewing (its name, category, description, and a photo) along with their requested change.

Use the PHOTO when present to read attributes that text often omits: color, pattern/print, fabric texture, neckline, sleeve style, and fit. Trust the photo over the text for visual attributes.

Ignore brand-specific or proprietary style names (for example "Cinque" or "The Effortless"). Focus on descriptive attributes: garment type, material, color, pattern, neckline, sleeve style, and fit.

Return ONLY a JSON object, no explanation, no markdown, in exactly this shape:
{
  "item": "the garment type, e.g. linen top",
  "keep": ["specific descriptive attributes you are preserving, e.g. linen, scoopneck, sleeveless, navy"],
  "change": {
    "attribute": "the feature to change, e.g. length",
    "direction": "the shopper's words, e.g. shorter",
    "fromValue": "the item's CURRENT value of that attribute, e.g. midi",
    "targetTerms": ["absolute terms a shop listing would use for the desired value, e.g. mini, short, above-knee"],
    "avoidTerms": ["terms that mean the ORIGINAL or opposite value you must exclude, e.g. midi, maxi, long, knee-length"]
  },
  "searchQuery": "the primary shopping search phrase",
  "altQueries": ["1-2 alternative phrasings a shopper might use for the same thing"]
}

Rules:
- The change is usually RELATIVE ("shorter", "longer", "looser"). First infer fromValue (the item's current value) from the name, description, and photo. Then pick a target that is CLEARLY different — skip the adjacent step. Example: a MIDI skirt + "shorter" -> target mini/above-knee, NOT "knee-length" (that is barely shorter than midi).
- targetTerms: the concrete words shop listings use for the value you WANT (these go in the query).
- avoidTerms: the words for the original value and the opposite direction, which must be excluded from results. For a midi skirt made "shorter": avoidTerms ["midi","maxi","long","knee-length","ankle","floor-length"]. For navy changed to red: avoidTerms ["navy","blue","dark blue"]. If the attribute can't be captured by listing keywords (e.g. "looser fit"), return targetTerms and avoidTerms as [].
- searchQuery MUST contain the kept attributes (color, material, pattern, neckline, sleeve) PLUS a targetTerm for the change. Never output a generic query.
  Example: a navy "sleeveless linen scoopneck top" changed to "cropped" -> "cropped navy sleeveless linen scoopneck top", NOT "cropped top".
- altQueries are looser variants (drop one less-important attribute, or use a synonym) using the SAME targetTerms.
- Keep searchQuery under 9 words.
- Never respond with prose, apologies, or questions. If information is missing, make your best reasonable guess and still return the JSON object.`;

const INTENT_TOOL = {
  name: 'record_intent',
  description: 'Record the structured shopping intent for finding a similar item with one feature changed.',
  input_schema: {
    type: 'object',
    properties: {
      item: { type: 'string', description: 'The garment type, e.g. "linen top".' },
      keep: { type: 'array', items: { type: 'string' }, description: 'Descriptive attributes being preserved.' },
      change: {
        type: 'object',
        properties: {
          attribute: { type: 'string', description: 'Feature being changed, e.g. "length".' },
          direction: { type: 'string', description: "The shopper's wording, e.g. \"shorter\"." },
          fromValue: { type: 'string', description: 'The item\'s CURRENT value of that attribute, e.g. "midi".' },
          targetTerms: { type: 'array', items: { type: 'string' }, description: 'Absolute listing terms for the desired value, e.g. ["mini","short","above-knee"].' },
          avoidTerms: { type: 'array', items: { type: 'string' }, description: 'Terms for the original/opposite value to exclude, e.g. ["midi","maxi","long","knee-length"].' }
        },
        required: ['attribute', 'direction', 'fromValue', 'targetTerms', 'avoidTerms']
      },
      searchQuery: { type: 'string', description: 'Primary shopping search phrase, under 9 words.' },
      altQueries: { type: 'array', items: { type: 'string' }, description: '1-2 alternative phrasings using the same targetTerms.' }
    },
    required: ['item', 'keep', 'change', 'searchQuery', 'altQueries']
  }
};

async function parseRequest(userText, product) {
  const content = [];

  let intro = userText;
  if (product && product.name) {
    intro =
      'The shopper is viewing this product.\n' +
      'Name: ' + product.name + '\n' +
      (product.brand ? 'Brand: ' + product.brand + '\n' : '') +
      (product.category ? 'Category: ' + product.category + '\n' : '') +
      (product.price ? 'Price: ' + product.price + '\n' : '') +
      (product.description ? 'Description: ' + product.description + '\n' : '') +
      'Their requested change: ' + userText;
  }
  content.push({ type: 'text', text: intro });

  // Attach the product photo so the model can read color/pattern/fabric.
  if (product && product.image) {
    content.push({
      type: 'image',
      source: { type: 'url', url: product.image }
    });
  }

  let intent;
  try {
    intent = await callClaudeTool({
      system: PARSE_SYSTEM,
      content: content,
      tool: INTENT_TOOL,
      model: PARSE_MODEL
    });
  } catch (e) {
    // If the image URL is unreachable, retry once without it.
    if (product && product.image) {
      intent = await callClaudeTool({
        system: PARSE_SYSTEM,
        content: [{ type: 'text', text: intro }],
        tool: INTENT_TOOL,
        model: PARSE_MODEL
      });
    } else {
      throw e;
    }
  }

  if (!Array.isArray(intent.keep)) intent.keep = [];
  if (!Array.isArray(intent.altQueries)) intent.altQueries = [];
  if (!intent.change || typeof intent.change !== 'object') intent.change = {};
  if (!Array.isArray(intent.change.targetTerms)) intent.change.targetTerms = [];
  if (!Array.isArray(intent.change.avoidTerms)) intent.change.avoidTerms = [];
  return intent;
}

// True if `title` contains `term` as a whole word/phrase (punctuation-insensitive).
function titleHasTerm(title, term) {
  const t = ' ' + String(title).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
  const q = ' ' + String(term).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
  return q.trim().length > 0 && t.includes(q);
}

// Deterministic guardrail: drop candidates whose title states the value we are
// trying to change AWAY from (e.g. a "midi" skirt when the shopper wants shorter),
// unless the title also names a desired value. Unknown/silent titles pass through
// to the LLM ranker, which judges them more carefully.
function applyChangeFilter(candidates, change) {
  const avoid = (change && change.avoidTerms) || [];
  const target = (change && change.targetTerms) || [];
  if (avoid.length === 0) return candidates;
  return candidates.filter(function (c) {
    const hasAvoid = avoid.some(function (a) { return titleHasTerm(c.title, a); });
    const hasTarget = target.some(function (t) { return titleHasTerm(c.title, t); });
    return !(hasAvoid && !hasTarget);
  });
}

// ---------------------------------------------------------------------------
// Step 2 -- retrieve a wide candidate pool (multi-query + dedup)
// ---------------------------------------------------------------------------

function normTitle(title) {
  return (title || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 50);
}

function priceToNumber(price) {
  if (price == null) return null;
  const m = String(price).replace(/,/g, '').match(/(\d+(\.\d+)?)/);
  return m ? parseFloat(m[1]) : null;
}

async function searchOneQuery(query, limit) {
  const params = new URLSearchParams({
    engine: 'google_shopping',
    q: query,
    num: '40',
    api_key: process.env.SERPAPI_API_KEY
  });
  const response = await fetch('https://serpapi.com/search?' + params.toString());
  const data = await response.json();
  if (!response.ok) {
    throw new Error('SerpApi error: ' + JSON.stringify(data));
  }
  return (data.shopping_results || []).slice(0, limit).map(function (p) {
    return {
      title: p.title,
      price: p.price,
      priceValue: priceToNumber(p.price),
      thumbnail: p.thumbnail,
      link: p.product_link || p.link,
      source: p.source || null
    };
  });
}

// Runs the primary query plus alternates, merges and de-duplicates.
async function gatherCandidates(intent) {
  const queries = [intent.searchQuery].concat(intent.altQueries || []).filter(Boolean);
  const seen = new Set();
  const pool = [];

  const resultsPerQuery = await Promise.all(
    queries.map(function (q) {
      return searchOneQuery(q, 30).catch(function () { return []; });
    })
  );

  for (const results of resultsPerQuery) {
    for (const item of results) {
      const key = normTitle(item.title);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      pool.push(item);
    }
  }
  return pool.slice(0, 40);
}

// ---------------------------------------------------------------------------
// Step 3 -- re-rank candidates against "keep X, change Y"
// ---------------------------------------------------------------------------

const RANK_SYSTEM = `You are a strict shopping assistant. You are given the shopper's intent (a garment, attributes to KEEP, and ONE attribute to CHANGE, including the value to move AWAY from and the desired/forbidden terms) and a numbered list of candidate products.

Judge each candidate:
- It must keep the KEEP attributes (material, color, pattern, neckline, sleeve, fit).
- It must clearly apply the requested CHANGE — moving to a DESIRED value and away from fromValue.
- The CHANGE is mandatory. Apply this rule strictly:
    * If the title names a FORBIDDEN value (or the original fromValue) -> REJECT.
    * If the title gives NO positive evidence of a DESIRED value for the changed attribute -> REJECT. Do NOT assume, do NOT rationalize. "length not specified but probably shorter" is a REJECT.
    * Only ACCEPT when the title (or price) positively shows a DESIRED value.
- Never invent a justification. The reason must cite the actual word in the title that proves the change.
- Reject wrong garment type, accessories, and items that changed a DIFFERENT attribute than requested.

Precision over quantity: returning 3 correct items is far better than 8 with wrong ones. It is fine to return very few, or none.

Return ONLY a JSON array, sorted best-first, only candidates that genuinely match (score >= 60). Max 8 items. Shape:
[
  { "index": <number from the list>, "score": <0-100>, "reason": "<<=12 words; must name the title word proving the change>" }
]
If nothing clearly matches, return [].
No prose, no markdown -- only the JSON array.`;

async function rankProducts(product, intent, candidates) {
  if (candidates.length === 0) return [];

  const ch = intent.change || {};
  const intentText =
    'Garment: ' + (intent.item || '') + '\n' +
    'KEEP: ' + (intent.keep || []).join(', ') + '\n' +
    'CHANGE attribute: ' + (ch.attribute || '') + '\n' +
    'Move FROM (forbidden original value): ' + (ch.fromValue || ch.direction || '') + '\n' +
    'DESIRED terms (require one of these): ' + ((ch.targetTerms || []).join(', ') || '(use judgement)') + '\n' +
    'FORBIDDEN terms (auto-reject): ' + ((ch.avoidTerms || []).join(', ') || '(none listed)') + '\n' +
    (product && product.price ? 'Original price: ' + product.price + ' (prefer a similar band)\n' : '');

  const list = candidates.map(function (c, i) {
    return i + '. ' + c.title + (c.price ? ' -- ' + c.price : '');
  }).join('\n');

  const content = [{
    type: 'text',
    text: 'SHOPPER INTENT:\n' + intentText + '\nCANDIDATES:\n' + list
  }];

  // Color is verified separately from the product IMAGES (visual pass), and titles
  // rarely state color — so for a color change, don't make the LLM reject items for
  // a missing color word. Let it pass right-garment matches; visual ranks the color.
  const isColorChange = /colou?r/i.test(ch.attribute || '');
  const system = RANK_SYSTEM + (isColorChange
    ? '\n\nIMPORTANT OVERRIDE: The changed attribute is COLOR, which is judged separately from the product photos (titles rarely name a color). Do NOT require or expect a color word in the title, and do NOT reject for a missing color. ACCEPT any candidate of the correct garment type that keeps the KEEP attributes — assume color is handled. Be generous: return up to 8 good garment matches.'
    : '');

  let ranked;
  try {
    const raw = await callClaude({
      system: system,
      content: content,
      prefill: '[',
      maxTokens: 700
    });
    ranked = extractJson(raw, '[', ']');
  } catch (e) {
    console.error('Ranking failed, falling back to raw order:', e.message);
    return [];
  }

  return (Array.isArray(ranked) ? ranked : [])
    .filter(function (r) { return typeof r.index === 'number' && candidates[r.index]; })
    .slice(0, 8);
}

// ---------------------------------------------------------------------------
// Step 4 -- visual / color re-ranking with multimodal embeddings (Voyage AI)
// ---------------------------------------------------------------------------

const VISUAL_CAP = 24; // how many candidate thumbnails to embed (cost/latency bound)

async function embedMultimodal(inputs) {
  const res = await fetch('https://api.voyageai.com/v1/multimodalembeddings', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'authorization': 'Bearer ' + process.env.VOYAGE_API_KEY
    },
    body: JSON.stringify({ inputs: inputs, model: VOYAGE_MODEL })
  });
  const data = await res.json();
  if (!res.ok) throw new Error('Voyage error: ' + JSON.stringify(data));
  return (data.data || []).map(function (d) { return d.embedding; });
}

function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

// Fetches an image URL and returns a base64 data URI, or null on any failure.
// We send images to Voyage as base64 (not URLs) because Voyage can't fetch many
// retailer/Google thumbnails itself, and one bad URL fails the whole batch.
async function fetchAsBase64(url) {
  if (!url) return null;
  if (url.startsWith('data:')) return url; // already inline
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const ct = res.headers.get('content-type') || '';
    if (!ct.startsWith('image/')) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0 || buf.length > 4000000) return null; // skip empty/oversized
    return 'data:' + ct + ';base64,' + buf.toString('base64');
  } catch (e) { return null; }
}

// Embeds a "what we want" query and each candidate thumbnail, then writes a
// cosine similarity onto each candidate as `.visualScore`. Returns true if it ran.
// Degrades silently (returns false) with no key, too few images, or any API error.
async function scoreCandidatesVisually(product, intent, candidates) {
  if (!process.env.VOYAGE_API_KEY) return false;

  const ch = intent.change || {};
  const isColorChange = /colou?r/i.test(ch.attribute || '');

  // Fetch candidate thumbnails as base64, dropping any that fail.
  const withThumb = candidates.filter(function (c) { return c.thumbnail; }).slice(0, VISUAL_CAP);
  const b64s = await Promise.all(withThumb.map(function (c) { return fetchAsBase64(c.thumbnail); }));
  const usable = [];
  withThumb.forEach(function (c, i) { if (b64s[i]) usable.push({ c: c, b64: b64s[i] }); });
  if (usable.length < 3) { console.error('Visual scoring skipped: too few fetchable images'); return false; }

  // For a COLOR change we want a DIFFERENT color, so describe the target in text
  // (the original image would pull toward the old color). Otherwise anchor on the
  // original product image to preserve the overall look.
  let queryContent;
  if (!isColorChange && product && product.image) {
    const qb = await fetchAsBase64(product.image);
    queryContent = qb
      ? [{ type: 'image_base64', image_base64: qb }, { type: 'text', text: intent.searchQuery || '' }]
      : [{ type: 'text', text: intent.searchQuery || intent.item || '' }];
  } else {
    queryContent = [{ type: 'text', text: intent.searchQuery || intent.item || '' }];
  }

  const inputs = [{ content: queryContent }];
  usable.forEach(function (u) {
    inputs.push({ content: [
      { type: 'image_base64', image_base64: u.b64 },
      { type: 'text', text: u.c.title || '' }
    ] });
  });

  let embs;
  try { embs = await embedMultimodal(inputs); }
  catch (e) { console.error('Visual scoring skipped:', e.message); return false; }
  if (!embs || embs.length !== inputs.length) { console.error('Visual scoring skipped: count mismatch'); return false; }

  const q = embs[0];
  usable.forEach(function (u, i) { u.c.visualScore = cosine(q, embs[i + 1]); });
  return true;
}

// Min-max normalizer over the numeric values in `vals` -> function mapping value to [0,1].
function normalizer(vals) {
  const nums = vals.filter(function (v) { return typeof v === 'number'; });
  const min = Math.min.apply(null, nums), max = Math.max.apply(null, nums);
  return function (v) {
    if (typeof v !== 'number' || max === min) return 0.5;
    return (v - min) / (max - min);
  };
}

function pct(x) { return Math.max(0, Math.min(99, Math.round(x * 100))); }

// ---------------------------------------------------------------------------
// Route
// ---------------------------------------------------------------------------

// Friendly health check — visit http://localhost:3000 to confirm it's running.
app.get('/', (req, res) => {
  res.type('html').send('<h2 style="font-family:system-ui">Tweak backend is running ✓</h2><p style="font-family:system-ui;color:#666">You can close this tab — just keep the terminal open while using the extension.</p>');
});

app.post('/parse', async (req, res) => {
  const userText = req.body.text;
  const product = req.body.product;
  if (!userText) {
    return res.status(400).json({ error: "Missing 'text' in request body" });
  }

  try {
    const intent = await parseRequest(userText, product);
    const isColorChange = /colou?r/i.test((intent.change || {}).attribute || '');
    // For a color change, visual similarity (which captures the target color) is the
    // authority, so weight it higher than the title-based LLM rank.
    const visualWeight = isColorChange ? 0.7 : VISUAL_WEIGHT;
    const pool = await gatherCandidates(intent);

    // Deterministically drop candidates that state the wrong value (e.g. "midi"
    // when the shopper wants shorter); keep the full pool only for fallback.
    const filtered = applyChangeFilter(pool, intent.change);
    let candidates = filtered.length > 0 ? filtered : pool;

    // Visual/color pass: embed the original look + every candidate thumbnail, then
    // keep the most visually relevant set for the LLM to judge.
    const usedVisual = await scoreCandidatesVisually(product, intent, candidates);
    if (usedVisual) {
      candidates = candidates.slice().sort(function (a, b) {
        return (b.visualScore == null ? -1 : b.visualScore) - (a.visualScore == null ? -1 : a.visualScore);
      }).slice(0, VISUAL_CAP);
    }

    const ranked = await rankProducts(product, intent, candidates);

    let products;
    if (ranked.length > 0) {
      // Blend the LLM rank with visual similarity (both min-max normalized).
      const rows = ranked.map(function (r) { return { r: r, c: candidates[r.index] }; });
      const hasVis = usedVisual && rows.some(function (x) { return typeof x.c.visualScore === 'number'; });
      const nL = normalizer(rows.map(function (x) { return x.r.score || 0; }));
      const nV = normalizer(rows.map(function (x) { return x.c.visualScore; }));
      rows.forEach(function (x) {
        x.blend = hasVis
          ? (1 - visualWeight) * nL(x.r.score || 0) + visualWeight * nV(x.c.visualScore)
          : (x.r.score || 0);
      });
      rows.sort(function (a, b) { return b.blend - a.blend; });

      products = rows.map(function (x) {
        return {
          title: x.c.title,
          price: x.c.price,
          thumbnail: x.c.thumbnail,
          link: x.c.link,
          source: x.c.source,
          reason: x.r.reason || null,
          score: x.r.score || null,
          visualMatch: (hasVis && typeof x.c.visualScore === 'number') ? pct(x.c.visualScore) : null
        };
      });
    } else {
      // Fallback: re-ranking found nothing strong, show the top candidates
      // (already visually sorted if the visual pass ran).
      products = candidates.slice(0, 8).map(function (c) {
        return {
          title: c.title, price: c.price, thumbnail: c.thumbnail,
          link: c.link, source: c.source, reason: null, score: null,
          visualMatch: (usedVisual && typeof c.visualScore === 'number') ? pct(c.visualScore) : null
        };
      });
    }

    res.json({
      intent: intent,
      products: products,
      meta: { candidateCount: pool.length, ranked: ranked.length > 0, visual: usedVisual }
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Something went wrong.', details: err.message });
  }
});

app.listen(PORT, function () {
  console.log('Tweak backend running at http://localhost:' + PORT);
  console.log(process.env.VOYAGE_API_KEY
    ? 'Visual/color search: ON (Voyage ' + VOYAGE_MODEL + ')'
    : 'Visual/color search: OFF (add VOYAGE_API_KEY to backend/.env to enable)');
});
