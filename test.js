import { io } from "socket.io-client";

const API = "http://127.0.0.1:8000/api";
const WS = "http://127.0.0.1:3001";

const login = async (nom) =>
  (await fetch(`${API}/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ nom }),
  })).json();

const waitConnect = (s) =>
  new Promise((ok, ko) => {
    s.on("connect", ok);
    s.on("connect_error", (e) => ko(new Error("connexion refusée : " + e.message)));
  });

try {
  const a = await login("AGBOGBAZE Henock");
  const b = await login("KUEVEY Charles");
  const sa = io(WS, { auth: { token: a.token } });
  const sb = io(WS, { auth: { token: b.token } });
  await Promise.all([waitConnect(sa), waitConnect(sb)]);
  console.log("✅ Les 2 utilisateurs sont connectés");

  const received = new Promise((ok) => sb.on("message:new", ok));
  sa.emit(
    "message:new",
    { id: 999, sender_id: a.user.id, receiver_id: b.user.id, type: "text", texte: "Test socket", created_at: new Date().toISOString() },
    (r) => console.log("✅ Accusé du serveur :", r)
  );
  const m = await Promise.race([received, new Promise((_, ko) => setTimeout(() => ko(new Error("message non reçu")), 2000))]);
  console.log("✅ B a reçu :", m.texte);

  const bad = io(WS, { auth: { token: "faux" } });
  await waitConnect(bad).then(
    () => console.log("❌ un faux jeton ne devrait pas passer"),
    (e) => console.log("✅ Faux jeton refusé :", e.message)
  );
  process.exit(0);
} catch (e) {
  console.error("❌", e.message);
  process.exit(1);
}