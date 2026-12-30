// Connects friends' browsers directly to each other. Lightyear cannot: it has no WebRTC, the
// only way into a browser. The game reads and writes packets here; see
// crates/client/connection/src/peers.rs.
//
// No service introduces them: the players do. The host sends a friend an invite, a link that says
// how to reach the host's browser. The friend's page makes a reply that says the same of theirs,
// and the host pastes it. Each invite is for one friend. menu.js has the dialogs.
(() => {
  const { INVITE, REPLY, write, read } = aplombCodes;
  // Tell our own address as seen from outside. No relay: connections are direct or not at all.
  const RTC_CONFIG = {
    iceServers: [{ urls: ["stun:stun.l.google.com:19302", "stun:stun.cloudflare.com:3478"] }],
  };

  const GAME = "aplomb";
  // Change together with anything that alters what crosses the network, so that a page left
  // open since an older version says so instead of joining a broken game.
  const VERSION = "11";
  const HOST = 0;
  const MAX_INVITES = 8;
  // How long to look for our own addresses, how long a guest waits for the host to paste their
  // reply, and how long the host then tries: a phone's page sleeps while its owner is in a chat.
  // Looking takes longest while the game is still loading: after 4 seconds an address seen from
  // outside will do, after 12 any address, and after 30 it gives up.
  const GATHER_MS = [[4_000, " typ srflx"], [12_000, "a=candidate:"], [30_000, ""]];
  const REPLY_MS = 15 * 60_000;
  const CONNECT_MS = 3 * 60_000;
  // Browsers give up on an address after 10 to 15 seconds. Told it again, they go on.
  const REMIND_MS = 5_000;
  // Lost packets are superseded by newer ones, so drop rather than queue.
  const MAX_QUEUED_BYTES = 256 * 1024;

  const NO_ROUTE =
    "Could not reach the host. Some networks block direct connections: try different Wi-Fi, " +
    "or mobile data.";

  const events = [];
  const channels = new Map();
  let ownName = "";

  const nameOf = (id) => `friend-${id}`;

  /**
   * One end of a direct connection. The channel is like UDP: nothing is resent, and nothing
   * waits for a lost packet. `onClose` runs once, whether or not it ever opened.
   */
  function newConnection({ onOpen, onPacket, onClose }) {
    const connection = new RTCPeerConnection(RTC_CONFIG);
    const channel = connection.createDataChannel("game", {
      negotiated: true,
      id: 0,
      ordered: false,
      maxRetransmits: 0,
    });
    channel.binaryType = "arraybuffer";
    let closed = false;
    let deadline, reminder;
    const close = () => {
      if (closed) return;
      closed = true;
      clearTimeout(deadline);
      clearInterval(reminder);
      removeEventListener("pagehide", close);
      connection.close();
      onClose();
    };
    channel.onopen = () => {
      clearTimeout(deadline);
      clearInterval(reminder);
      onOpen(channel);
    };
    channel.onmessage = ({ data }) => onPacket(new Uint8Array(data));
    channel.onclose = close;
    connection.onconnectionstatechange = () => {
      // Before it opens this only means that the other side is not there yet.
      if (connection.connectionState === "failed" && channel.readyState === "open") close();
    };
    // Tell the other side straight away instead of leaving it to time out.
    addEventListener("pagehide", close);
    /** Tries to get through to the other side for as long as `patience`. */
    const reach = (candidates, patience) => {
      const remind = () => {
        for (const candidate of candidates) {
          connection.addIceCandidate({ candidate, sdpMid: "0", sdpMLineIndex: 0 }).catch(() => {});
        }
      };
      remind();
      if (closed || channel.readyState === "open") return;
      reminder = setInterval(remind, REMIND_MS);
      deadline = setTimeout(close, patience);
    };
    return { connection, reach, close };
  }

  /** Our half of the introduction, as a code: `kind` is an invite or the reply to one. */
  async function describe(connection, kind, id) {
    await connection.setLocalDescription();
    await new Promise((resolve) => {
      const enough = [];
      const check = () => {
        const { sdp } = connection.localDescription;
        if (connection.iceGatheringState === "complete" || enough.some((e) => sdp.includes(e))) resolve();
      };
      connection.onicegatheringstatechange = connection.onicecandidate = check;
      for (const [ms, address] of GATHER_MS) setTimeout(() => { enough.push(address); check(); }, ms);
      check();
    });
    const { sdp } = connection.localDescription;
    return write({ kind, game: GAME, version: VERSION, id, player: 0, sdp });
  }

  /** Friends who got an invite, by the invite's number, until they connect. */
  const invited = new Map();
  let count = HOST;

  /**
   * Makes an invite for one friend: a link. `onEnd` hears whether they connected, unless the
   * invite never gets a reply.
   */
  async function invite(onEnd) {
    const [id] = crypto.getRandomValues(new Uint32Array(1));
    const number = ++count;
    let open = false;
    let joined = false;
    const peer = newConnection({
      onOpen(channel) {
        open = true;
        invited.delete(id);
        channels.set(number, channel);
        onEnd(true);
      },
      onPacket(packet) {
        // They speak first, once their game has loaded.
        if (!joined) events.push({ peer: number, name: nameOf(id) });
        joined = true;
        events.push({ peer: number, packet });
      },
      onClose() {
        channels.delete(number);
        if (joined) events.push({ peer: number });
        if (invited.delete(id) && !open) onEnd(false);
      },
    });
    const code = await describe(peer.connection, INVITE, id);
    invited.set(id, { peer, answered: false });
    // Those that nobody answered do not pile up.
    const waiting = [...invited].filter(([, friend]) => !friend.answered);
    for (const [old, friend] of waiting.slice(0, -MAX_INVITES)) {
      invited.delete(old);
      friend.peer.close();
    }
    return `${location.origin}${location.pathname}#join=${code}`;
  }

  /** Lets in the friend who sent this reply. Throws what is wrong with it. */
  async function accept(text) {
    const reply = read(text, GAME, VERSION);
    if (reply.kind !== REPLY) throw new Error("That's an invite. Paste the reply you got back.");
    const friend = invited.get(reply.id);
    if (!friend) throw new Error("That invite is over. Send them a new link.");
    if (friend.answered) return;
    friend.answered = true;
    await friend.peer.connection.setRemoteDescription({ type: "answer", sdp: reply.sdp });
    friend.peer.reach(reply.candidates, CONNECT_MS);
  }

  /**
   * Connects to the game of this invite. `onReply` gets the reply for the host, and a way to
   * cancel. `onLost` is called if the game ends later.
   */
  async function join(text, onReply, onLost) {
    const invite = read(text, GAME, VERSION);
    if (invite.kind !== INVITE) throw new Error("That's a reply. The host pastes it.");
    ownName = nameOf(invite.id);
    let open = false;
    let reason = NO_ROUTE;
    let succeed, fail;
    const outcome = new Promise((resolve, reject) => {
      succeed = resolve;
      fail = reject;
    });
    // It may fail before anyone is waiting for it.
    outcome.catch(() => {});
    const { connection, reach, close } = newConnection({
      onOpen(channel) {
        open = true;
        channels.set(HOST, channel);
        succeed();
      },
      onPacket: (packet) => events.push({ peer: HOST, packet }),
      onClose() {
        if (!open) return fail(new Error(reason));
        channels.delete(HOST);
        events.push({ peer: HOST });
        onLost();
      },
    });
    try {
      // Without the host's addresses at first: a browser that gets through to them stops
      // looking for its own, and the reply would lack some.
      await connection.setRemoteDescription({ type: "offer", sdp: invite.sdp });
      const reply = await describe(connection, REPLY, invite.id);
      reach(invite.candidates, REPLY_MS);
      onReply(reply, () => {
        reason = "Joining canceled.";
        close();
      });
      await outcome;
    } catch (error) {
      close();
      throw error;
    }
  }

  const isKind = (text, kind) => {
    try {
      return read(text, GAME, VERSION).kind === kind;
    } catch {
      return false;
    }
  };

  window.aplombPeers = {
    invite,
    accept,
    join,
    isReply: (text) => isKind(text, REPLY),

    // For the game:
    nextEvent: () => events.shift(),
    send(number, packet) {
      const channel = channels.get(number);
      if (channel?.readyState === "open" && channel.bufferedAmount < MAX_QUEUED_BYTES) {
        channel.send(packet);
      }
    },
    ownName: () => ownName,
    extraLag: () => Number(new URLSearchParams(location.search).get("lag")) || 0,
  };
})();
