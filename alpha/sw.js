// Versionen kommer från adressen (sw.js?v=26.9.1), satt av update.js utifrån
// APP_VERSION i version.js. Cachenamnet innehåller även scope, så att alpha
// (/alpha/) och den publicerade appen inte rensar varandras cacher.
const CACHE_PREFIX = "skyttelogg-shell-";
const CACHE_VERSION = new URL(self.location.href).searchParams.get("v") || "dev";
const SCOPE = self.registration.scope;
const CACHE_NAME = `${CACHE_PREFIX}${CACHE_VERSION}|${SCOPE}`;
const SHELL_FILES = [
  "./index.html",
  "./style.css",
  "./version.js",
  "./app.js",
  "./update.js",
  "./config.js",
  "./manifest.json",
  "./privacy.html",
  "./CHANGELOG.md",
  "./fonts/ArchivoVariable.woff2",
  "./icons/icon-192.png",
  "./icons/icon-512.png"
];

// Hela versionen hämtas på en gång. Misslyckas en fil avbryts installationen
// och den gamla versionen ligger kvar, så att filer från två versioner aldrig
// blandas. Versionen i adressen går förbi gamla kopior hos GitHub Pages.
// När sw.js ändras kör webbläsaren den nya koden även under det gamla numret.
// Då avbryts installationen före hämtningen; update.js begär rätt version.
self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const version = await fetch(`./version.js?v=${encodeURIComponent(CACHE_VERSION)}`, { cache: "no-store" });
    if (!version.ok || !(await version.text()).includes(`APP_VERSION = "${CACHE_VERSION}"`)) {
      throw new Error(`Servern har inte version ${CACHE_VERSION}`);
    }
    const files = await Promise.all(SHELL_FILES.map(async file => {
      const res = await fetch(`${file}?v=${encodeURIComponent(CACHE_VERSION)}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
      // Innehållet läses direkt. Olästa svar kan hålla anslutningen upptagen, och
      // över HTTP/1.1 räcker de då inte till resten av filerna.
      await res.clone().arrayBuffer();
      return [file, res];
    }));
    const cache = await caches.open(CACHE_NAME);
    await Promise.all(files.map(([file, res]) => cache.put(file, res)));
    await self.skipWaiting();
  })());
});

// Rensar äldre versioner för samma scope. Äldre cachenamn utan scope rensas
// bara av rotversionen.
self.addEventListener("activate", event => {
  const isRootScope = !/\/(alpha|beta)\/$/.test(SCOPE);
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.filter(k => {
        if (!k.startsWith(CACHE_PREFIX) || k === CACHE_NAME) return false;
        if (k.includes("|")) return k.endsWith("|" + SCOPE);
        return isRootScope;
      }).map(k => caches.delete(k)))
    )
  );
  self.clients.claim();
});

// Cache först: appen startar lika snabbt utan täckning som med. Allt utanför
// listan, adresser med frågedel och andra ursprung går direkt till nätet.
const SHELL_URLS = new Set(SHELL_FILES.map(file => new URL(file, SCOPE).href));

self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  url.hash = "";
  const key = url.href === SCOPE ? new URL("./index.html", SCOPE).href : url.href;
  if (!SHELL_URLS.has(key)) return;
  event.respondWith(
    caches.open(CACHE_NAME)
      .then(cache => cache.match(key))
      .then(hit => hit || fetch(event.request))
  );
});
