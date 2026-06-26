// Where the backend lives. For local dev this is localhost; for a deployed build,
// change it to your public server URL (e.g. "https://tweak-backend.onrender.com").
const BACKEND_URL = "http://localhost:3000";

const messagesEl = document.getElementById("messages");
const promptEl = document.getElementById("prompt");
const sendBtn = document.getElementById("send");
const wishlistBtn = document.getElementById("wishlistBtn");
const wishCountEl = document.getElementById("wishCount");
const wishlistEl = document.getElementById("wishlist");
const wlGridEl = document.getElementById("wlGrid");
const wlEmptyEl = document.getElementById("wlEmpty");
const wlCloseEl = document.getElementById("wlClose");
const wlSummaryEl = document.getElementById("wlSummary");
const wlBoardEl = document.getElementById("wlBoard");
const wlCopyEl = document.getElementById("wlCopy");
const toastEl = document.getElementById("toast");
const nowViewingEl = document.getElementById("nowViewing");
const nvImg = document.getElementById("nvImg");
const nvName = document.getElementById("nvName");
const nvPrice = document.getElementById("nvPrice");
const nvHeart = document.getElementById("nvHeart");

// The product on the page the user is currently looking at (for one-tap saving).
let currentItem = null;

// Remembers the last product so the refine chips can re-run against it.
let lastContext = null;

// ---------------------------------------------------------------------------
// Toast + confetti
// ---------------------------------------------------------------------------
let toastTimer;
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { toastEl.classList.remove("show"); }, 1900);
}

function burstHearts(x, y) {
  const glyphs = ["✦", "✧", "·", "✦", "✧"];
  for (let i = 0; i < 6; i++) {
    const el = document.createElement("div");
    el.className = "confetti-heart";
    el.textContent = glyphs[i % glyphs.length];
    el.style.left = x + "px";
    el.style.top = y + "px";
    el.style.setProperty("--dx", (Math.random() * 90 - 45).toFixed(0) + "px");
    el.style.setProperty("--rot", (Math.random() * 60 - 30).toFixed(0) + "deg");
    document.body.appendChild(el);
    setTimeout(function () { el.remove(); }, 900);
  }
}

// ---------------------------------------------------------------------------
// Wishlist (persisted in chrome.storage.local)
// ---------------------------------------------------------------------------
let savedItems = [];
let savedLinks = new Set();

async function loadWishlist() {
  try {
    const r = await chrome.storage.local.get("tweak_wishlist");
    savedItems = r.tweak_wishlist || [];
  } catch (e) { savedItems = []; }
  savedLinks = new Set(savedItems.map(function (p) { return p.link; }));
  updateWishCount();
}

async function persistWishlist() {
  try { await chrome.storage.local.set({ tweak_wishlist: savedItems }); } catch (e) {}
  updateWishCount();
}

function updateWishCount() {
  wishCountEl.textContent = savedItems.length;
  wishlistBtn.querySelector(".heart").textContent = savedItems.length ? "♥" : "♡";
}

function isSaved(product) { return savedLinks.has(product.link); }

function toggleSave(product, heartEl) {
  if (isSaved(product)) {
    savedItems = savedItems.filter(function (p) { return p.link !== product.link; });
    savedLinks.delete(product.link);
    if (heartEl) { heartEl.classList.remove("saved"); heartEl.textContent = "♡"; }
  } else {
    savedItems.unshift(product);
    savedLinks.add(product.link);
    if (heartEl) {
      heartEl.classList.add("saved", "pop");
      heartEl.textContent = "♥";
      setTimeout(function () { heartEl.classList.remove("pop"); }, 400);
      const r = heartEl.getBoundingClientRect();
      burstHearts(r.left + r.width / 2, r.top + r.height / 2);
    }
  }
  persistWishlist();
  updateNvHeart();
  if (!wishlistEl.classList.contains("hidden")) renderWishlist();
}

function priceNum(p) {
  const m = String(p || "").replace(/,/g, "").match(/(\d+(\.\d+)?)/);
  return m ? parseFloat(m[1]) : 0;
}

// ---------------------------------------------------------------------------
// Messaging + hero
// ---------------------------------------------------------------------------
function addMessage(text, who) {
  clearHero();
  const div = document.createElement("div");
  div.className = "msg " + who;
  div.textContent = text;
  messagesEl.appendChild(div);
  messagesEl.scrollTop = messagesEl.scrollHeight;
  return div;
}

const STARTERS = [
  { label: "shorter", text: "a similar one but shorter" },
  { label: "another colour", text: "the same but in a different color" },
  { label: "more elevated", text: "something similar but dressier" },
  { label: "in linen", text: "a similar one but in linen" },
  { label: "less expensive", text: "the same look but less expensive" }
];

function showHero() {
  if (document.querySelector(".hero")) return;
  const hero = document.createElement("div");
  hero.className = "hero";
  hero.innerHTML =
    '<div class="hero-eyebrow">your personal edit</div>' +
    "<h1>find it, but make it <i>yours</i></h1>" +
    "<p>open any clothing page, then tell me one thing to change.</p>";
  const chips = document.createElement("div");
  chips.className = "starter-chips";
  STARTERS.forEach(function (s) {
    const chip = document.createElement("button");
    chip.className = "chip";
    chip.textContent = s.label;
    chip.addEventListener("click", function () { runRequest(s.text); });
    chips.appendChild(chip);
  });
  hero.appendChild(chips);
  messagesEl.appendChild(hero);
}

function clearHero() {
  const hero = document.querySelector(".hero");
  if (hero) hero.remove();
}

// ---------------------------------------------------------------------------
// Page reader (runs INSIDE the shopping page)
// ---------------------------------------------------------------------------
function extractProductFromPage() {
  const blocks = [...document.querySelectorAll('script[type="application/ld+json"]')];
  let name = null, category = null, image = null, price = null, brand = null;
  let foundProduct = false;

  function readProduct(item) {
    foundProduct = true;
    if (item.name && !name) name = item.name;
    if (item.category && !category) category = item.category;
    if (!image && item.image) {
      image = Array.isArray(item.image) ? item.image[0] : item.image;
      if (image && typeof image === "object") image = image.url || null;
    }
    if (!brand && item.brand) brand = typeof item.brand === "object" ? item.brand.name : item.brand;
    if (!price && item.offers) {
      const offer = Array.isArray(item.offers) ? item.offers[0] : item.offers;
      if (offer && offer.price) price = (offer.priceCurrency ? offer.priceCurrency + " " : "") + offer.price;
    }
  }

  for (const block of blocks) {
    let parsed;
    try { parsed = JSON.parse(block.textContent); } catch (e) { continue; }
    const items = Array.isArray(parsed) ? parsed : (parsed["@graph"] || [parsed]);
    for (const item of items) {
      const type = item["@type"];
      const isProduct = type === "Product" || (Array.isArray(type) && type.includes("Product"));
      if (isProduct) readProduct(item);
      if (type === "BreadcrumbList" && Array.isArray(item.itemListElement)) {
        const crumbs = item.itemListElement;
        const last = crumbs[crumbs.length - 1];
        if (last && last.item && last.item.name && !name) name = last.item.name;
        if (crumbs.length >= 2) {
          const prev = crumbs[crumbs.length - 2];
          if (prev && prev.item && prev.item.name && !category) category = prev.item.name;
        }
      }
    }
  }

  function meta(sel) { const el = document.querySelector(sel); return el ? el.content : null; }
  if (!name) name = meta('meta[property="og:title"]') || document.title;
  if (!image) image = meta('meta[property="og:image"]');
  if (!price) {
    const pm = meta('meta[property="product:price:amount"]') || meta('meta[property="og:price:amount"]');
    if (pm) { const cur = meta('meta[property="product:price:currency"]'); price = (cur ? cur + " " : "") + pm; }
  }
  const description = meta('meta[name="description"]') || meta('meta[property="og:description"]');

  const ogType = meta('meta[property="og:type"]');
  if ((ogType && /product/i.test(ogType)) || price) foundProduct = true;

  return { name, category, description, image, price, brand, isProductPage: foundProduct };
}

async function readActiveTabProduct() {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    if (!tab || !tab.id) return null;
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: extractProductFromPage
    });
    const product = results && results[0] ? results[0].result : null;
    if (product) product.url = tab.url;
    return product;
  } catch (e) {
    console.error("[Tweak] Could not read the page:", e);
    return null;
  }
}

// ---------------------------------------------------------------------------
// "You're viewing" bar — save the current page's product to the wishlist,
// so you can collect items across different brands/sites in one place.
// ---------------------------------------------------------------------------
function hostnameOf(u) {
  try { return new URL(u).hostname.replace(/^www\./, ""); } catch (e) { return ""; }
}

function updateNvHeart() {
  if (!currentItem) return;
  const saved = savedLinks.has(currentItem.link);
  nvHeart.classList.toggle("saved", saved);
  nvHeart.textContent = saved ? "♥" : "♡";
}

async function refreshNowViewing() {
  const product = await readActiveTabProduct();
  if (!product || !product.isProductPage || !product.name || !product.image || !product.url) {
    nowViewingEl.classList.add("hidden");
    currentItem = null;
    return;
  }
  currentItem = {
    title: product.name,
    price: product.price || "",
    thumbnail: product.image,
    link: product.url,
    source: product.brand || hostnameOf(product.url),
    savedFrom: "page"
  };
  nvImg.src = currentItem.thumbnail;
  nvName.textContent = currentItem.title;
  nvPrice.textContent = currentItem.price;
  updateNvHeart();
  nowViewingEl.classList.remove("hidden");
}

nvHeart.addEventListener("click", function () {
  if (currentItem) toggleSave(currentItem, nvHeart);
});

// ---------------------------------------------------------------------------
// Product cards
// ---------------------------------------------------------------------------
function makeProductCard(product) {
  const card = document.createElement("a");
  card.className = "card";
  card.href = product.link;
  card.target = "_blank";

  const imgwrap = document.createElement("div");
  imgwrap.className = "imgwrap";
  const img = document.createElement("img");
  img.src = product.thumbnail;
  img.alt = product.title;
  img.loading = "lazy";
  imgwrap.appendChild(img);

  const heart = document.createElement("button");
  heart.className = "heart-btn" + (isSaved(product) ? " saved" : "");
  heart.textContent = isSaved(product) ? "♥" : "♡";
  heart.title = "Save to wishlist";
  heart.addEventListener("click", function (e) {
    e.preventDefault();
    e.stopPropagation();
    toggleSave(product, heart);
  });
  imgwrap.appendChild(heart);

  if (typeof product.visualMatch === "number") {
    const badge = document.createElement("div");
    badge.className = "match-badge";
    badge.textContent = product.visualMatch + "% match";
    imgwrap.appendChild(badge);
  }

  card.appendChild(imgwrap);

  const title = document.createElement("div");
  title.className = "card-title";
  title.textContent = product.title;
  card.appendChild(title);

  const price = document.createElement("div");
  price.className = "card-price";
  price.textContent = product.price || "";
  card.appendChild(price);

  if (product.source) {
    const src = document.createElement("div");
    src.className = "card-source";
    src.textContent = product.source;
    card.appendChild(src);
  }
  if (product.reason) {
    const why = document.createElement("div");
    why.className = "card-why";
    why.textContent = product.reason;
    card.appendChild(why);
  }
  return card;
}

function makeSkeleton(n) {
  const grid = document.createElement("div");
  grid.className = "grid";
  for (let i = 0; i < n; i++) {
    const sk = document.createElement("div");
    sk.className = "card skeleton";
    sk.innerHTML = '<div class="sk-img"></div><div class="sk-line"></div><div class="sk-line short"></div>';
    grid.appendChild(sk);
  }
  return grid;
}

function makeRefineChips(baseText) {
  const wrap = document.createElement("div");
  wrap.className = "chips";
  const refinements = [
    { label: "less expensive", suffix: " but less expensive" },
    { label: "more so", suffix: " — even more" },
    { label: "another colour", suffix: " in a different color" },
    { label: "more elevated", suffix: " but dressier" }
  ];
  refinements.forEach(function (r) {
    const chip = document.createElement("button");
    chip.className = "chip";
    chip.textContent = r.label;
    chip.addEventListener("click", function () { runRequest(baseText + r.suffix); });
    wrap.appendChild(chip);
  });
  return wrap;
}

// ---------------------------------------------------------------------------
// Wishlist view + sharing
// ---------------------------------------------------------------------------
function renderWishlist() {
  wlGridEl.innerHTML = "";
  const has = savedItems.length > 0;
  wlEmptyEl.style.display = has ? "none" : "block";
  wlSummaryEl.style.display = has ? "block" : "none";
  if (has) {
    const total = savedItems.reduce(function (s, p) { return s + priceNum(p.price); }, 0);
    wlSummaryEl.textContent =
      savedItems.length + " piece" + (savedItems.length > 1 ? "s" : "") +
      (total > 0 ? " · $" + total.toFixed(2) : "");
  }
  savedItems.forEach(function (p) { wlGridEl.appendChild(makeProductCard(p)); });
}

function openWishlist() { renderWishlist(); wishlistEl.classList.remove("hidden"); }
function closeWishlist() { wishlistEl.classList.add("hidden"); }

async function copyWishlist() {
  if (!savedItems.length) { toast("Nothing saved yet."); return; }
  const body = savedItems.map(function (p) {
    return "— " + p.title + (p.price ? ", " + p.price : "") + "\n  " + p.link;
  }).join("\n\n");
  try {
    await navigator.clipboard.writeText("My Tweak edit\n\n" + body);
    toast("Copied to clipboard.");
  } catch (e) { toast("Couldn't copy."); }
}

// --- canvas helpers for the shareable board ---
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function wrapText(ctx, text, x, y, maxW, lh, maxLines) {
  const words = String(text || "").split(" ");
  let line = "", lines = 0;
  for (let n = 0; n < words.length; n++) {
    const test = line + words[n] + " ";
    if (ctx.measureText(test).width > maxW && line) {
      ctx.fillText(line.trim(), x, y);
      line = words[n] + " "; y += lh; lines++;
      if (lines >= maxLines - 1) {
        let rest = words.slice(n).join(" ");
        while (rest.length && ctx.measureText(rest + "…").width > maxW) rest = rest.slice(0, -1);
        ctx.fillText(rest + "…", x, y);
        return;
      }
    } else { line = test; }
  }
  ctx.fillText(line.trim(), x, y);
}

function loadImg(url) {
  return new Promise(function (resolve) {
    if (!url) return resolve(null);
    const img = new Image();
    img.crossOrigin = "anonymous"; // non-CORS images fail to load instead of tainting the canvas
    img.onload = function () { resolve(img); };
    img.onerror = function () { resolve(null); };
    img.src = url;
    setTimeout(function () { resolve(img.complete && img.naturalWidth ? img : null); }, 4000);
  });
}

async function saveBoard() {
  if (!savedItems.length) { toast("Nothing saved yet."); return; }
  toast("Creating your board…");
  try { await document.fonts.ready; } catch (e) {}

  const cols = 2, cw = 300, ch = 360, gap = 22, top = 120;
  const rows = Math.ceil(savedItems.length / cols);
  const W = cols * cw + gap * (cols + 1);
  const H = top + rows * ch + gap * (rows + 1) + 24;

  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d");

  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, "#f6f1e9"); g.addColorStop(1, "#ece3d5");
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);

  ctx.textAlign = "left";
  ctx.fillStyle = "#2f2b24";
  ctx.font = "600 48px 'Cormorant Garamond', Georgia, serif";
  ctx.fillText("My Tweak Edit", gap + 4, 70);
  ctx.fillStyle = "#8c8174";
  ctx.font = "400 20px Jost, sans-serif";
  ctx.fillText(savedItems.length + " piece" + (savedItems.length > 1 ? "s" : ""), gap + 6, 100);

  const imgs = await Promise.all(savedItems.map(function (p) { return loadImg(p.thumbnail); }));

  savedItems.forEach(function (p, i) {
    const col = i % cols, row = Math.floor(i / cols);
    const x = gap + col * (cw + gap);
    const y = top + gap + row * (ch + gap);

    ctx.save();
    ctx.shadowColor = "rgba(82,64,42,.16)";
    ctx.shadowBlur = 20; ctx.shadowOffsetY = 6;
    roundRect(ctx, x, y, cw, ch, 12); ctx.fillStyle = "#fffdf8"; ctx.fill();
    ctx.restore();

    const iw = cw - 32, ih = 230, ix = x + 16, iy = y + 16;
    ctx.save();
    roundRect(ctx, ix, iy, iw, ih, 8); ctx.clip();
    ctx.fillStyle = "#f3ece0"; ctx.fillRect(ix, iy, iw, ih);
    const im = imgs[i];
    if (im && im.naturalWidth) {
      const r = Math.min(iw / im.naturalWidth, ih / im.naturalHeight);
      const dw = im.naturalWidth * r, dh = im.naturalHeight * r;
      ctx.drawImage(im, ix + (iw - dw) / 2, iy + (ih - dh) / 2, dw, dh);
    } else {
      ctx.fillStyle = "#cbbca6"; ctx.font = "italic 22px 'Cormorant Garamond', serif"; ctx.textAlign = "center";
      ctx.fillText("Tweak", ix + iw / 2, iy + ih / 2 + 8); ctx.textAlign = "left";
    }
    ctx.restore();

    ctx.fillStyle = "#2f2b24";
    ctx.font = "400 18px Jost, sans-serif";
    wrapText(ctx, p.title, x + 16, iy + ih + 32, cw - 32, 23, 2);

    ctx.fillStyle = "#9c7a52";
    ctx.font = "500 20px Jost, sans-serif";
    ctx.fillText(p.price || "", x + 16, y + ch - 18);
  });

  try {
    const url = canvas.toDataURL("image/png");
    const a = document.createElement("a");
    a.href = url; a.download = "my-tweak-wishlist.png";
    document.body.appendChild(a); a.click(); a.remove();
    toast("Board saved.");
  } catch (e) {
    console.error(e);
    toast("Couldn't create the image — try Copy links.");
  }
}

// ---------------------------------------------------------------------------
// Main request flow
// ---------------------------------------------------------------------------
async function runRequest(text) {
  if (!text) return;
  closeWishlist();

  addMessage(text, "user");
  const thinking = addMessage("Curating your alternatives…", "bot");
  const skeleton = makeSkeleton(4);
  messagesEl.appendChild(skeleton);
  messagesEl.scrollTop = messagesEl.scrollHeight;

  const product = lastContext && lastContext.product
    ? lastContext.product
    : await readActiveTabProduct();

  try {
    const response = await fetch(BACKEND_URL + "/parse", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: text, product: product })
    });
    const data = await response.json();
    skeleton.remove();

    if (!response.ok) {
      thinking.textContent = "Something went wrong — " + (data.error || "please try again") + ".";
      return;
    }

    const intent = data.intent;
    let summary = "";
    if (product && product.name) summary += "From this page: " + product.name + "\n";
    summary += "Looking for: " + intent.searchQuery;
    if (intent.keep && intent.keep.length) summary += "  (keeping " + intent.keep.join(", ") + ")";
    if (data.meta && !data.meta.ranked) summary += "\nNo exact matches — showing the closest.";
    thinking.textContent = summary;

    if (data.products && data.products.length > 0) {
      const grid = document.createElement("div");
      grid.className = "grid";
      data.products.forEach(function (p) { grid.appendChild(makeProductCard(p)); });
      messagesEl.appendChild(grid);

      lastContext = { product: product };
      messagesEl.appendChild(makeRefineChips(text));
    } else {
      addMessage("No matches found — try rephrasing your request.", "bot");
    }
    messagesEl.scrollTop = messagesEl.scrollHeight;
  } catch (err) {
    skeleton.remove();
    thinking.textContent = "Couldn't reach the server — is the backend running on port 3000?";
    console.error(err);
  }
}

function handleSend() {
  const text = promptEl.value.trim();
  if (!text) return;
  promptEl.value = "";
  runRequest(text);
}

// ---------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------
sendBtn.addEventListener("click", handleSend);
promptEl.addEventListener("keydown", function (e) { if (e.key === "Enter") handleSend(); });
wishlistBtn.addEventListener("click", openWishlist);
wlCloseEl.addEventListener("click", closeWishlist);
wlBoardEl.addEventListener("click", saveBoard);
wlCopyEl.addEventListener("click", copyWishlist);

// Keep the "you're viewing" bar in sync as the user browses across sites.
try {
  chrome.tabs.onActivated.addListener(function () { refreshNowViewing(); });
  chrome.tabs.onUpdated.addListener(function (tabId, info, tab) {
    if (info.status === "complete" && tab && tab.active) refreshNowViewing();
  });
} catch (e) { /* chrome.tabs unavailable outside the extension */ }

loadWishlist().then(refreshNowViewing);
showHero();
refreshNowViewing();
