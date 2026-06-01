const messagesEl = document.getElementById("messages");
const promptEl = document.getElementById("prompt");
const sendBtn = document.getElementById("send");

function addMessage(text, who) {
  const div = document.createElement("div");
  div.className = "msg " + who;
  div.textContent = text;
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  return div;
}

// Runs INSIDE the shopping page (injected by executeScript). Self-contained.
function extractProductFromPage() {
  const blocks = [...document.querySelectorAll('script[type="application/ld+json"]')];
  let name = null;
  let category = null;
  for (const block of blocks) {
    let parsed;
    try { parsed = JSON.parse(block.textContent); } catch (e) { continue; }
    const items = Array.isArray(parsed) ? parsed : [parsed];
    for (const item of items) {
      if (item["@type"] === "Product" && item.name) {
        name = item.name;
        if (item.category) category = item.category;
      }
      if (item["@type"] === "BreadcrumbList" && Array.isArray(item.itemListElement)) {
        const crumbs = item.itemListElement;
        const last = crumbs[crumbs.length - 1];
        if (last && last.item && last.item.name && !name) name = last.item.name;
        if (crumbs.length >= 2) {
          const prev = crumbs[crumbs.length - 2];
          if (prev && prev.item && prev.item.name) category = prev.item.name;
        }
      }
    }
  }
  if (!name) name = document.title;
  const metaDesc = document.querySelector('meta[name="description"]');
  const description = metaDesc ? metaDesc.content : null;
  return { name: name, category: category, description: description };
}

async function readActiveTabProduct() {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    console.log("[StyleSwap] active tab:", tab ? tab.url : "(none)");
    if (!tab || !tab.id) {
      console.log("[StyleSwap] no usable tab id");
      return null;
    }
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: extractProductFromPage
    });
    console.log("[StyleSwap] executeScript results:", results);
    const product = results && results[0] ? results[0].result : null;
    console.log("[StyleSwap] extracted product:", product);
    return product;
  } catch (e) {
    console.error("[StyleSwap] Could not read the page:", e);
    return null;
  }
}

function makeProductCard(product) {
  const card = document.createElement("a");
  card.className = "card";
  card.href = product.link;
  card.target = "_blank";

  const img = document.createElement("img");
  img.src = product.thumbnail;
  img.alt = product.title;

  const title = document.createElement("div");
  title.className = "card-title";
  title.textContent = product.title;

  const price = document.createElement("div");
  price.className = "card-price";
  price.textContent = product.price || "";

  card.appendChild(img);
  card.appendChild(title);
  card.appendChild(price);
  return card;
}

async function handleSend() {
  const text = promptEl.value.trim();
  if (!text) return;

  addMessage(text, "user");
  promptEl.value = "";
  const thinking = addMessage("Reading the page and searching...", "bot");

  const product = await readActiveTabProduct();

  try {
    const response = await fetch("http://localhost:3000/parse", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: text, product: product })
    });

    const data = await response.json();

    if (!response.ok) {
      thinking.textContent = "Error: " + (data.error || "request failed");
      return;
    }

    const intent = data.intent;
    let summary = "";
    if (product && product.name) {
      summary += "Read from page: " + product.name + "\n";
    }
    summary += "Looking for: " + intent.searchQuery +
      "  (keeping " + intent.keep.join(", ") + ")";
    thinking.textContent = summary;

    if (data.products && data.products.length > 0) {
      const grid = document.createElement("div");
      grid.className = "grid";
      data.products.forEach(function (p) {
        grid.appendChild(makeProductCard(p));
      });
      messagesEl.appendChild(grid);
    } else {
      addMessage("No products found for that search.", "bot");
    }
    messagesEl.scrollTop = messagesEl.scrollHeight;
  } catch (err) {
    thinking.textContent = "Couldn't reach the server - is it running on port 3000?";
    console.error(err);
  }
}

sendBtn.addEventListener("click", handleSend);
promptEl.addEventListener("keydown", function (e) {
  if (e.key === "Enter") handleSend();
});
