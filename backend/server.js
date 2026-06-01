// server.js -- the Style Swap backend

require('dotenv').config();

const express = require('express');
const cors = require('cors');

const app = express();
const PORT = 3000;

app.use(cors());
app.use(express.json());

const SYSTEM_PROMPT = `You convert a shopper's request into structured JSON for finding a similar clothing item with ONE feature changed.
You may be given the product the shopper is currently viewing (its name, category, and description) along with their requested change.
Ignore brand-specific or proprietary style names (for example "Cinque" or "The Effortless") and focus on descriptive attributes: garment type, material, color, pattern, neckline, sleeve style, and fit.
Return ONLY a JSON object, with no explanation and no markdown, in exactly this shape:
{
  "item": "the type of clothing, e.g. linen top",
  "keep": ["the specific descriptive attributes you are preserving, e.g. linen, scoopneck, sleeveless"],
  "change": { "attribute": "the feature to change, e.g. length", "direction": "how, e.g. cropped" },
  "searchQuery": "a shopping search phrase"
}
CRITICAL: the searchQuery MUST literally contain the kept descriptive attributes from the product (material, pattern, neckline, sleeve style, color when known), plus the requested change. Do not output a generic query.
For example, for a "sleeveless linen scoopneck top" with the change "cropped", a good searchQuery is "cropped sleeveless linen scoopneck top" -- NOT "cropped top".
Translate the change into how shoppers search (shorter length -> "cropped", etc.). Keep the searchQuery under 8 words.
Never respond with prose, apologies, or questions. If information is missing or ambiguous, make your best reasonable guess and still return the JSON object.`;

async function parseRequest(userText, product) {
  let userContent = userText;
  if (product && product.name) {
    userContent =
      'The shopper is viewing this product.\n' +
      'Name: ' + product.name + '\n' +
      (product.category ? 'Category: ' + product.category + '\n' : '') +
      (product.description ? 'Description: ' + product.description + '\n' : '') +
      'Their request: ' + userText;
  }

  const response = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': process.env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({
      model: 'claude-haiku-4-5-20251001',
      max_tokens: 300,
      system: SYSTEM_PROMPT,
      messages: [
        { role: 'user', content: userContent },
        { role: 'assistant', content: '{' }
      ]
    })
  });

  const data = await response.json();
  if (!response.ok) {
    throw new Error('Claude API error: ' + JSON.stringify(data));
  }

  // We prefilled the assistant turn with "{", so Claude's text continues from there.
  let raw = '{' + data.content[0].text;

  // Defensive: keep only the outermost JSON object in case of stray text.
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start === -1 || end === -1) {
    throw new Error('Claude did not return JSON. Raw output: ' + raw);
  }
  raw = raw.slice(start, end + 1);
  return JSON.parse(raw);
}

async function searchProducts(query) {
  const params = new URLSearchParams({
    engine: 'google_shopping',
    q: query,
    api_key: process.env.SERPAPI_API_KEY
  });

  const response = await fetch('https://serpapi.com/search?' + params.toString());
  const data = await response.json();
  if (!response.ok) {
    throw new Error('SerpApi error: ' + JSON.stringify(data));
  }

  const results = (data.shopping_results || []).slice(0, 8).map(function (p) {
    return {
      title: p.title,
      price: p.price,
      thumbnail: p.thumbnail,
      link: p.product_link || p.link
    };
  });

  return results;
}

app.post('/parse', async (req, res) => {
  const userText = req.body.text;
  const product = req.body.product;
  if (!userText) {
    return res.status(400).json({ error: "Missing 'text' in request body" });
  }

  try {
    const intent = await parseRequest(userText, product);
    const products = await searchProducts(intent.searchQuery);
    res.json({ intent: intent, products: products });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Something went wrong.', details: err.message });
  }
});

app.listen(PORT, function () {
  console.log('Style Swap backend running at http://localhost:' + PORT);
});
