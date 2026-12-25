// The offscreen document also plays the alert sounds, so they are heard with the Quotex tab hidden or never clicked.
chrome.runtime.onMessage.addListener((m) => {
  if (m && m.to === 'sound') window.QXSound.play(m.kind, m.volume);
  return false;
});
