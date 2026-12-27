// Service workern håller en hel version i taget. Appen startar alltid från
// den. En ny version hämtas i bakgrunden, och när den är klar visas en rad med
// "Starta om". Den som inte trycker får den nya versionen vid nästa start.
// Egen fil, så att uppdateringen fungerar även om app.js har kraschat.
if ("serviceWorker" in navigator) {
  const sw = navigator.serviceWorker;
  const CHECK_MS = 60 * 60 * 1000; // högst en kontroll i timmen
  const CALM_MS = 3000;            // utan tryck så här länge innan raden visas
  const bar = document.getElementById("updateBar");
  let checkedAt = 0;
  let touchedAt = 0;
  let calmTimer = 0;

  // Versionen som svarar på sidans anrop. I alpha kan det vara den publicerade
  // appens service worker, eftersom dess område omfattar alpha/. Den räknas inte.
  const activeVersion = () => {
    const url = sw.controller && new URL(sw.controller.scriptURL);
    const own = url && url.pathname === new URL("sw.js", location.href).pathname;
    return (own && url.searchParams.get("v")) || APP_VERSION;
  };

  const install = v =>
    sw.register("sw.js?v=" + encodeURIComponent(v), { updateViaCache: "none" }).catch(() => {});

  const check = async () => {
    checkedAt = Date.now();
    try {
      const res = await fetch("version.js?t=" + Date.now(), { cache: "no-store" });
      const m = res.ok && (await res.text()).match(/APP_VERSION = "([\d.]+)"/);
      if (m && m[1] !== activeVersion()) install(m[1]);
    } catch (e) { checkedAt = 0; /* utan nät: nästa gång appen visas */ }
  };

  // Medan ett pass fylls i är raden osynlig men behåller sin plats, så att
  // formuläret inte flyttar sig under fingret. Av samma skäl väntar den på en
  // stund utan tryck innan den visas första gången.
  const render = () => {
    clearTimeout(calmTimer);
    if (activeVersion() === APP_VERSION) return;
    const filling = typeof formStarted === "function" && formStarted();
    bar.classList.toggle("update-bar--waiting", filling);
    if (!bar.classList.contains("hidden") || filling) return;
    const left = touchedAt + CALM_MS - Date.now();
    if (left > 0) calmTimer = setTimeout(render, left);
    else bar.classList.remove("hidden");
  };

  document.getElementById("updateBtn").addEventListener("click", () => location.reload());
  document.addEventListener("pointerdown", () => { touchedAt = Date.now(); }, { passive: true });
  document.addEventListener("input", render);
  document.addEventListener("formchange", render); // skickas av app.js
  sw.addEventListener("controllerchange", render);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    render();
    if (checkedAt && Date.now() - checkedAt < CHECK_MS) return;
    check();
  });

  setTimeout(async () => {
    await install(APP_VERSION);
    check();
  }, 3000);
}
