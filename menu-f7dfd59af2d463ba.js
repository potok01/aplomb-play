// The menu, and the dialogs that connect friends. The game waits for `chosenSession`.
(() => {
  const $ = (id) => document.getElementById(id);
  const [menu, message, link, canvas] = ["menu", "message", "link", "game"].map($);
  const controls = [...menu.querySelectorAll("button, input")];

  let choose;
  const chosen = new Promise((resolve) => (choose = resolve));

  function say(text, isError = false) {
    message.textContent = text;
    message.classList.toggle("error", isError);
  }

  /** Runs one of the menu's choices. The menu comes back if it fails. */
  async function start(session, prepare, waiting) {
    for (const control of controls) control.disabled = true;
    say(waiting ?? "");
    try {
      await prepare?.();
    } catch (error) {
      say(error.message, true);
      for (const control of controls) control.disabled = false;
      return;
    }
    if (session !== "solo") aplombKeepRunning();
    say("Loading the game…");
    choose(session);
  }

  $("solo").onclick = () => start("solo");

  $("host").onclick = () => {
    $("invite").hidden = false;
    prepareInvite();
    start("host");
  };

  $("join").onsubmit = (event) => {
    event.preventDefault();
    if (!link.value.trim()) return say("Paste the link your friend sent you.", true);
    const lost = () => {
      document.exitPointerLock?.();
      $("lost").hidden = false;
    };
    const join = async () => {
      try {
        await aplombPeers.join(link.value, showReply, lost);
      } finally {
        $("reply-dialog").close();
      }
    };
    start("join", join, "Joining…");
  };
  // A fresh page is the simplest way to a fresh game.
  $("leave").onclick = () => location.assign(location.pathname);

  /** Copies what is in the box, or selects it for the player to copy where that is not allowed. */
  async function copy(box, status, done) {
    try {
      await navigator.clipboard.writeText(box.value);
      status.textContent = done;
    } catch {
      box.focus();
      box.select();
      status.textContent = "Copy the text in the box.";
    }
  }

  // Inviting. The next friend's link is made in advance: browsers only let a page copy something
  // right after a click.
  const inviteDialog = $("invite-dialog");
  const inviteStatus = $("invite-status");
  let nextLink;

  async function prepareInvite() {
    nextLink = undefined;
    $("copy-link").disabled = true;
    try {
      nextLink = await aplombPeers.invite((connected) => {
        inviteStatus.textContent = connected
          ? "Connected. They are loading the game."
          : "Could not reach them. Send a new link.";
      });
    } catch (error) {
      console.warn("no invite:", error);
      inviteStatus.textContent = "Could not make a link.";
    }
    $("copy-link").disabled = false;
  }

  function openInvite() {
    document.exitPointerLock?.();
    if (!inviteDialog.open) inviteDialog.showModal();
  }
  $("invite").onclick = openInvite;
  $("copy-link").onclick = () => {
    if (!nextLink) return prepareInvite();
    $("invite-link").value = nextLink;
    copy($("invite-link"), inviteStatus, "Copied. Now send it.");
    prepareInvite();
  };

  async function acceptReply(text) {
    if (!text.trim()) return;
    $("their-reply").value = "";
    inviteStatus.textContent = "Connecting…";
    try {
      await aplombPeers.accept(text);
    } catch (error) {
      inviteStatus.textContent = error.message;
    }
  }
  $("their-reply").oninput = () => acceptReply($("their-reply").value);
  $("paste-reply").onclick = async () => {
    try {
      acceptReply(await navigator.clipboard.readText());
    } catch {
      $("their-reply").focus();
      inviteStatus.textContent = "Paste it in the box.";
    }
  };
  // Pasted without opening the dialog first.
  addEventListener("paste", (event) => {
    const text = event.clipboardData.getData("text");
    if ($("invite").hidden || inviteDialog.open || !aplombPeers.isReply(text)) return;
    openInvite();
    acceptReply(text);
  });

  // Joining: the host has to paste our reply.
  function showReply(reply, cancel) {
    $("own-reply").value = reply;
    $("reply-status").textContent = "";
    $("copy-reply").onclick = () =>
      copy($("own-reply"), $("reply-status"), "Copied. Waiting for them…");
    $("cancel-join").onclick = cancel;
    $("reply-dialog").oncancel = (event) => event.preventDefault();
    $("reply-dialog").showModal();
  }

  $("close-invite").onclick = () => inviteDialog.close();
  inviteDialog.onclose = () => canvas.focus();

  // Invited with a link: only the button is left to press. What follows the # stays in the
  // browser, and is taken off the address so that a reload does not join again.
  function readAddress() {
    if (!location.hash.includes("join=") || menu.hidden || $("solo").disabled) return;
    link.value = location.href;
    history.replaceState(null, "", location.pathname + location.search);
    say("You are invited. Press Join.");
  }
  addEventListener("hashchange", readAddress);
  readAddress();

  window.aplombMenu = {
    async chosenSession() {
      const session = await chosen;
      menu.hidden = true;
      canvas.focus();
      return session;
    },
  };
})();
