import { createServer } from "node:http";
import { Server } from "socket.io";

const PORT = Number(process.env.PORT ?? 3001);
const API_URL = (process.env.API_URL ?? "http://192.168.1.138:8000/api").replace(/\/$/, "");
const ORIGINS = process.env.ORIGINS ? process.env.ORIGINS.split(",") : "*";

const online = new Map(); // userId -> Set des connexions (plusieurs onglets possibles)
const calls = new Map();  // userId -> userId avec qui il est en appel

const room = (id) => `user:${id}`;
const ids = () => [...online.keys()];
const uid = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};
const CALL_TYPES = new Set(["invite", "accept", "reject", "end", "offer", "answer", "candidate"]);

// Petit point de contrôle : http://localhost:3001/health
const http = createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, online: ids() }));
    return;
  }
  res.writeHead(404);
  res.end();
});

http.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(`❌ Le port ${PORT} est déjà utilisé. Ferme l'ancien serveur (Ctrl+C) puis relance.`);
  } else {
    console.error("❌", err.message);
  }
  process.exit(1);
});

const io = new Server(http, {
  cors: { origin: ORIGINS },
  maxHttpBufferSize: 1e6,
});

// ───────── Authentification : le jeton est vérifié auprès de Laravel ─────────
io.use(async (socket, next) => {
  const token = socket.handshake.auth?.token;
  if (!token) return next(new Error("Jeton manquant"));
  try {
    const res = await fetch(`${API_URL}/me`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return next(new Error("Jeton invalide"));
    const user = await res.json();
    socket.data.user = { id: Number(user.id), nom: user.nom };
    next();
  } catch {
    next(new Error("API Laravel injoignable"));
  }
});

io.on("connection", (socket) => {
  const { id, nom } = socket.data.user;
  socket.join(room(id));

  const set = online.get(id) ?? new Set();
  set.add(socket.id);
  online.set(id, set);
  console.log(`✅ ${nom} (#${id}) connecté · en ligne : [${ids()}]`);

  socket.emit("online_users", ids());
  if (set.size === 1) io.emit("online_users", ids());

  // ───── Nouveau message (déjà enregistré par Laravel) ─────
  socket.on("message:new", (msg, ack) => {
    const to = uid(msg?.receiver_id);
    if (!to || to === id || Number(msg?.sender_id) !== id) {
      console.log(`⛔ message refusé de ${nom}`);
      return ack?.({ ok: false });
    }
    io.to(room(to)).emit("message:new", msg);
    socket.to(room(id)).emit("message:sent", msg); // mes autres onglets
    console.log(`✉️  ${id} → ${to} (${msg.type ?? "text"})`);
    ack?.({ ok: true, delivered: online.has(to) });
  });

  // ───── "écrit..." ─────
  socket.on("typing", ({ to } = {}) => {
    const t = uid(to);
    if (t && t !== id) io.to(room(t)).emit("typing", { from: id });
  });
  socket.on("typing:stop", ({ to } = {}) => {
    const t = uid(to);
    if (t && t !== id) io.to(room(t)).emit("typing:stop", { from: id });
  });

  // ───── Accusés de lecture ─────
  socket.on("messages:read", ({ to } = {}) => {
    const t = uid(to);
    if (!t || t === id) return;
    io.to(room(t)).emit("messages:read", { from: id, at: new Date().toISOString() });
    socket.to(room(id)).emit("messages:read:self", { contact: t }); // efface le badge ailleurs
  });

  // ───── Suppression pour tout le monde ─────
  socket.on("message:delete", ({ id: messageId, to } = {}) => {
    const t = uid(to);
    if (!t || t === id || messageId === undefined) return;
    io.to(room(t)).emit("message:deleted", { id: messageId, from: id });
    socket.to(room(id)).emit("message:deleted", { id: messageId, from: t });
    console.log(`🗑  message ${messageId} supprimé par ${nom}`);
  });

  // ───── Appels audio / vidéo (signalisation WebRTC) ─────
  socket.on("call:signal", ({ to, type, data, video } = {}) => {
    const peer = uid(to);
    if (!peer || peer === id || !CALL_TYPES.has(type)) return;

    if (type === "invite") {
      if (!online.has(peer)) return socket.emit("call:signal", { from: peer, type: "unavailable" });
      if (calls.has(peer) || calls.has(id)) return socket.emit("call:signal", { from: peer, type: "busy" });
      calls.set(id, peer);
      calls.set(peer, id);
      console.log(`📞 ${nom} appelle #${peer}${video ? " (vidéo)" : ""}`);
    }
    if ((type === "reject" || type === "end") && calls.get(id) === peer) {
      calls.delete(id);
      calls.delete(peer);
    }
    io.to(room(peer)).emit("call:signal", { from: id, type, data, video });
  });

  // ───── Déconnexion ─────
  socket.on("disconnect", () => {
    const s = online.get(id);
    s?.delete(socket.id);
    if (s && s.size === 0) {
      online.delete(id);
      const peer = calls.get(id);
      if (peer) {
        calls.delete(id);
        calls.delete(peer);
        io.to(room(peer)).emit("call:signal", { from: id, type: "end" });
      }
      io.emit("online_users", ids());
      console.log(`❌ ${nom} (#${id}) déconnecté · en ligne : [${ids()}]`);
    }
  });
});

http.listen(PORT, "0.0.0.0", () => {
  console.log(`🚀 Socket.io sur le port ${PORT} · API Laravel : ${API_URL}`);
});