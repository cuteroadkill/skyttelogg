// Service workern håller en hel version i taget. Appen startar alltid från
// den, och en ny version hämtas i bakgrunden och används vid nästa start.
// Egen fil, så att uppdateringen fungerar även om app.js har kraschat.
if ("serviceWorker" in navigator) {
  const install = v => navigator.serviceWorker
    .register("sw.js?v=" + encodeURIComponent(v), { updateViaCache: "none" }).catch(() => {});
  const check = async () => {
    await install(APP_VERSION);
    try {
      const res = await fetch("version.js?t=" + Date.now(), { cache: "no-store" });
      const m = res.ok && (await res.text()).match(/APP_VERSION = "([\d.]+)"/);
      if (m && m[1] !== APP_VERSION) install(m[1]);
    } catch (e) { /* utan nät: nästa gång */ }
  };
  setTimeout(check, 3000);
}
