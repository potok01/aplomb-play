// What players send each other to connect: see peers.js.
(() => {
  // What players send each other. WebRTC describes how to reach a browser in a kilobyte of text, nearly all of it the
  // same every time: a code is the rest, in letters and digits alone, which no chat app changes.
  const INVITE = 1, REPLY = 2;
  const LETTERS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
  const LONGEST_CODE = 2000, MOST_ADDRESSES = 8;
  const NOT_A_CODE = "That isn't a whole code. Copy it again.";

  const hash = (bytes) => bytes.reduce((h, b) => Math.imul(h ^ b, 0x01000193) >>> 0, 0x811c9dc5);
  const hashText = (text) => hash([...new TextEncoder().encode(text)]);
  const number = (n, size) => Array.from({ length: size }, (_, i) => Math.floor(n / 2 ** (8 * (size - 1 - i))) % 256);
  const numberFrom = (bytes) => bytes.reduce((n, b) => n * 256 + b, 0);
  const hex = (bytes) => bytes.map((b) => b.toString(16).padStart(2, "0")).join("");
  const fromHex = (text) => text.match(/../g).map((b) => parseInt(b, 16));

  // [kind, bytes] of an address (kind 0: IPv4, 1: IPv6, 2: a browser's stand-in for one on its own network).
  function readHost(host) {
    const hidden = host.match(/^([0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12})\.local$/i);
    if (hidden) return [2, fromHex(hidden[1].replaceAll("-", ""))];
    if (/^\d+(\.\d+){3}$/.test(host)) {
      const ip = host.split(".").map(Number);
      return ip[0] === 127 || ip[0] === 0 || (ip[0] === 169 && ip[1] === 254) ? undefined : [0, ip];
    }
    if (!/^[0-9a-f:]+$/i.test(host)) return undefined;
    const [start, end] = host.split("::").map((part) => (part ? part.split(":") : []));
    const groups = end ? [...start, ...Array(8 - start.length - end.length).fill("0"), ...end] : start;
    const ip = groups.flatMap((g) => number(parseInt(g, 16), 2));
    const useless = (ip[0] === 0xfe && (ip[1] & 0xc0) === 0x80) || ip.slice(0, 15).every((b) => !b);
    return ip.length === 16 && !useless ? [1, ip] : undefined;
  }
  function writeHost(kind, bytes) {
    if (kind === 0) return bytes.join(".");
    const h = hex(bytes);
    if (kind === 1) return h.match(/..../g).join(":");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}.local`;
  }

  const ORIGINS = ["host", "srflx", "relay"];

  // `code`: { kind, game, version, id, player }, and `sdp`, the browser's description of itself.
  function writeCode({ kind, game, version, id, player, sdp }) {
    const line = (start) => sdp.split("\r\n").find((l) => l.startsWith(start))?.slice(start.length);
    const text = (t) => [t.length, ...new TextEncoder().encode(t)];
    const addresses = new Map();
    for (const l of sdp.split("\r\n")) {
      const [, component, transport, , host, port, , type] = l.startsWith("a=candidate:") ? l.split(" ") : [];
      const origin = ORIGINS.indexOf(type), at = component === "1" && transport?.toLowerCase() === "udp" && origin >= 0 && readHost(host);
      if (at) addresses.set(`${host} ${port}`, [origin * 4 + at[0], ...number(Number(port), 2), ...at[1]]);
    }
    if (!addresses.size) throw new Error("no address to be reached at");
    // (the ones that work from anywhere first: they mustn't be the ones left out)
    const kept = [...addresses.values()].sort((a, b) => (b[0] >= 4) - (a[0] >= 4)).slice(0, MOST_ADDRESSES);
    const bytes = [
      kind, ...number(hashText(game), 2), ...number(hashText(version), 4), ...number(id, 4), ...number(player, 7),
      ...text(line("a=ice-ufrag:")), ...text(line("a=ice-pwd:")), ...fromHex(line("a=fingerprint:sha-256 ").replaceAll(":", "")),
      line("a=setup:") === "active" ? 1 : 0, ...kept.flat(),
    ];
    let n = BigInt(`0x${hex([...bytes, ...number(hash(bytes), 2)])}`), letters = "";
    for (; n; n /= 62n) letters = LETTERS[Number(n % 62n)] + letters;
    return letters;
  }

  // Reads a code, or a link with one in it. Throws what to tell the player.
  function readCode(text, game, version) {
    const letters = text.split("join=").pop().replace(/\s/g, "");
    if (!letters || letters.length > LONGEST_CODE || /[^0-9A-Za-z]/.test(letters)) throw new Error(NOT_A_CODE);
    let n = 0n;
    for (const l of letters) n = n * 62n + BigInt(LETTERS.indexOf(l));
    const digits = n.toString(16), all = fromHex(digits.length % 2 ? `0${digits}` : digits);
    const bytes = all.slice(0, -2);
    if (all.length < 60 || numberFrom(all.slice(-2)) !== hash(bytes) % 65536) throw new Error(NOT_A_CODE);
    let at = 0;
    const take = (size) => {
      if (at + size > bytes.length) throw new Error(NOT_A_CODE);
      return bytes.slice(at, (at += size));
    };
    const [kind] = take(1);
    if (kind !== INVITE && kind !== REPLY) throw new Error(NOT_A_CODE);
    const itsGame = numberFrom(take(2)), itsVersion = numberFrom(take(4));
    if (game !== undefined && itsGame !== hashText(game) % 65536) throw new Error("That code is for another game.");
    if (version !== undefined && itsVersion !== hashText(version)) throw new Error("Your friend has another version. Reload the page, both of you.");
    const id = numberFrom(take(4)), player = numberFrom(take(7));
    const secret = () => {
      const word = String.fromCharCode(...take(take(1)[0]));
      if (!/^[0-9A-Za-z+/]{4,}$/.test(word)) throw new Error(NOT_A_CODE); // (it goes into lines of text)
      return word;
    };
    const user = secret(), password = secret(), print = take(32), [active] = take(1);
    const candidates = [];
    while (at < bytes.length) {
      const [what] = take(1), port = numberFrom(take(2)), origin = what >> 2, type = what & 3;
      if (origin > 2 || type > 2) throw new Error(NOT_A_CODE);
      const where = writeHost(type, take([4, 16, 16][type])), i = candidates.length;
      const priority = [126, 100, 0][origin] * 2 ** 24 + (65535 - i) * 256 + 255;
      candidates.push(`candidate:${i} 1 udp ${priority} ${where} ${port} typ ${ORIGINS[origin]}${origin ? " raddr 0.0.0.0 rport 0" : ""}`);
    }
    const sdp = [
      "v=0", "o=- 1 2 IN IP4 127.0.0.1", "s=-", "t=0 0", "a=group:BUNDLE 0",
      "m=application 9 UDP/DTLS/SCTP webrtc-datachannel", "c=IN IP4 0.0.0.0",
      `a=ice-ufrag:${user}`, `a=ice-pwd:${password}`, "a=ice-options:trickle",
      `a=fingerprint:sha-256 ${hex(print).toUpperCase().match(/../g).join(":")}`,
      `a=setup:${kind === INVITE ? "actpass" : active ? "active" : "passive"}`,
      "a=mid:0", "a=sctp-port:5000", "a=max-message-size:262144", "",
    ].join("\r\n");
    return { kind, id, player, sdp, candidates };
  }

  window.aplombCodes = { INVITE, REPLY, write: writeCode, read: readCode };
})();
