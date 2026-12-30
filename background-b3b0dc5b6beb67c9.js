// Browsers stop drawing hidden tabs, and with that the game loop. When others are playing with
// us, the world must keep going: a worker's timer, which is not paused, takes over meanwhile.
(() => {
  const request = window.requestAnimationFrame.bind(window);
  const cancel = window.cancelAnimationFrame.bind(window);
  const waiting = new Map();

  window.requestAnimationFrame = (callback) => {
    const id = request((time) => {
      if (waiting.delete(id)) callback(time);
    });
    waiting.set(id, callback);
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    waiting.delete(id);
    cancel(id);
  };

  // Ticks only once the last one was handled. On a slow computer they would otherwise pile up,
  // and everyone would see the world further and further in the past.
  const TIMER = `
    let ready = true;
    onmessage = () => (ready = true);
    setInterval(() => {
      if (ready) postMessage(0);
      ready = false;
    }, 1000 / 64);
  `;

  window.aplombKeepRunning = () => {
    const worker = new Worker(URL.createObjectURL(new Blob([TIMER])));
    worker.onmessage = () => {
      if (document.hidden) {
        const due = [...waiting];
        waiting.clear();
        for (const [id, callback] of due) {
          cancel(id);
          callback(performance.now());
        }
      }
      worker.postMessage(0);
    };
  };
})();
