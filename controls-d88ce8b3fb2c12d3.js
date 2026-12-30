// What only a page can do for the game: capture the mouse, fill a phone's screen, and keep
// browser shortcuts from interrupting play.
(() => {
  const canvas = document.getElementById("game");

  // Phones: use the whole screen, whichever way up they are held. Where unsupported (iPhone) it just stays put.
  async function fillScreen() {
    if (document.fullscreenElement) return;
    try {
      await document.documentElement.requestFullscreen({ navigationUI: "hide" });
    } catch {}
  }

  canvas.addEventListener("click", async (event) => {
    canvas.focus();
    if (event.pointerType === "touch") return fillScreen();
    if (document.pointerLockElement) return;
    try {
      // Raw input: no OS mouse acceleration.
      await canvas.requestPointerLock({ unadjustedMovement: true });
    } catch (error) {
      // Unsupported here, or clicked again too soon after pressing Esc.
      if (error.name === "NotSupportedError") {
        canvas.requestPointerLock()?.catch?.(() => {});
      }
    }
  });
  canvas.addEventListener("contextmenu", (event) => event.preventDefault());

  // Only while the game has focus, so the menu works as usual. F5, F11 and F12 are left alone.
  const taken = new Set(["F1", "F3", "F4", "F6", "F7", "Space", "Tab", "Quote", "Slash",
    "AltLeft", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);
  canvas.addEventListener("keydown", (event) => {
    if (taken.has(event.code) && !event.ctrlKey && !event.metaKey) event.preventDefault();
    // Ctrl pressed out of habit must not open a save or bookmark dialog mid-game.
    if (event.ctrlKey && /^(Key[ASDECFGQ]|Space)$/.test(event.code) && document.pointerLockElement) {
      event.preventDefault();
    }
  });
})();
