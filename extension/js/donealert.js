// A long job finished: a short sound, the tab title flips, and the toolbar icon shows a mark until you come back.
// No system notification on purpose: that needs the "notifications" permission, a new install warning.
export function doneAlert(ok, what) {
  try {
    const ac = new AudioContext();
    (ok ? [660, 880] : [440, 330]).forEach((f, i) => {
      const o = ac.createOscillator(); const g = ac.createGain();
      o.frequency.value = f; o.connect(g); g.connect(ac.destination);
      const t = ac.currentTime + i * 0.18; g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.2, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
      o.start(t); o.stop(t + 0.17);
    });
    setTimeout(() => ac.close(), 800);
  } catch { /* no sound available */ }
  if (!document.hidden) return;
  const old = document.title;
  document.title = `${ok ? '✅' : '❌'} ${what} · ${old}`;
  chrome.action?.setBadgeBackgroundColor?.({ color: ok ? '#2e844a' : '#c23934' });
  chrome.action?.setBadgeText?.({ text: ok ? '✓' : '✗' });
  const back = () => { if (document.hidden) return; document.title = old; chrome.action?.setBadgeText?.({ text: '' }); document.removeEventListener('visibilitychange', back); };
  document.addEventListener('visibilitychange', back);
}
