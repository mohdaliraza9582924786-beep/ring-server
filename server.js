const express = require("express");
const admin = require("firebase-admin");
const crypto = require("crypto");

admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
const db = admin.firestore();

const okRoom = r => typeof r === "string" && r.length >= 6;
const devs = room => db.collection("rooms")
  .doc(crypto.createHash("sha256").update(room).digest("hex"))
  .collection("devices");
const bad = (s, c, m) => s.status(c).send(m);

const app = express();
app.use(express.json());

app.get("/", (q, s) => s.send("ring server ok"));

app.post("/register", async (q, s) => {
  const { room, id, name, token, allowRing, allowInfo, allowLock, adminOn } = q.body || {};
  if (!okRoom(room) || !id || !token) return bad(s, 400, "bad request");
  try {
    await devs(room).doc(id).set({
      name: name || "Phone", token, lastSeen: Date.now(),
      allowRing: allowRing !== false, allowInfo: allowInfo !== false,
      allowLock: allowLock !== false, adminOn: adminOn === true
    }, { merge: true });
    const same = await devs(room).where("name", "==", name || "Phone").get();
    const batch = db.batch();
    let n = 0;
    same.docs.forEach(d => { if (d.id !== id) { batch.delete(d.ref); n++; } });
    if (n > 0) await batch.commit();
    s.json({ ok: true });
  } catch (e) { console.error("REGISTER", e.message); bad(s, 500, "error"); }
});

app.get("/devices", async (q, s) => {
  const { room, id } = q.query;
  if (!okRoom(room)) return bad(s, 400, "bad request");
  try {
    const snap = await devs(room).get();
    s.json(snap.docs.filter(d => d.id !== id).map(d => {
      const v = d.data();
      return {
        id: d.id, name: v.name, lastSeen: v.lastSeen,
        allowRing: v.allowRing !== false, allowInfo: v.allowInfo !== false,
        allowLock: v.allowLock !== false, adminOn: v.adminOn === true,
        info: v.info || null, ring: v.ring || null
      };
    }));
  } catch (e) { console.error("DEVICES", e.message); bad(s, 500, "error"); }
});

async function command(q, s, kind) {
  const { room, fromId, toId } = q.body || {};
  if (!okRoom(room) || !toId) return bad(s, 400, "bad request");
  try {
    const ref = devs(room).doc(toId);
    const doc = await ref.get();
    if (!doc.exists) return bad(s, 404, "device not found");
    const d = doc.data();
    const flag = { ring: "allowRing", info: "allowInfo", lock: "allowLock" }[kind];
    if (flag && d[flag] === false) return bad(s, 403, "not allowed");
    if (kind === "lock" && d.adminOn !== true) return bad(s, 409, "lock not enabled");
    let by = "Someone";
    if (fromId) {
      const f = await devs(room).doc(fromId).get();
      if (f.exists && f.data().name) by = f.data().name;
    }
    const rid = String(Date.now());
    if (kind === "ring") await ref.update({ ring: { rid, state: "sent", ts: Date.now() } });
    try {
      await admin.messaging().send({
        token: d.token,
        data: { type: kind, room, rid, by },
        android: { priority: "high", ttl: 60000 }
      });
      s.json({ ok: true, rid });
    } catch (e) {
      console.error("SEND ERROR", e.code, e.message);
      if (String(e.code).includes("registration-token-not-registered")) await ref.delete();
      bad(s, 500, "send failed: " + e.code);
    }
  } catch (e) { console.error("COMMAND", e.message); bad(s, 500, "error"); }
}

app.post("/ring", (q, s) => command(q, s, "ring"));
app.post("/stop", (q, s) => command(q, s, "stop"));
app.post("/refresh", (q, s) => command(q, s, "info"));
app.post("/lock", (q, s) => command(q, s, "lock"));

app.post("/ack", async (q, s) => {
  const { room, id, rid, state, how } = q.body || {};
  if (!okRoom(room) || !id) return bad(s, 400, "bad request");
  try {
    const ref = devs(room).doc(id);
    const doc = await ref.get();
    if (!doc.exists) return bad(s, 404, "device not found");
    await ref.update({ ring: {
      rid: rid || "", state: state || "stopped", how: how || "",
      by: doc.data().name || "", ts: Date.now()
    } });
    s.json({ ok: true });
  } catch (e) { console.error("ACK", e.message); bad(s, 500, "error"); }
});

app.post("/info", async (q, s) => {
  const { room, id, info } = q.body || {};
  if (!okRoom(room) || !id || !info) return bad(s, 400, "bad request");
  try {
    await devs(room).doc(id).update({ info: { ...info, ts: Date.now() } });
    s.json({ ok: true });
  } catch (e) { console.error("INFO", e.message); bad(s, 500, "error"); }
});

app.post("/leave", async (q, s) => {
  const { room, id } = q.body || {};
  if (!okRoom(room) || !id) return bad(s, 400, "bad request");
  try { await devs(room).doc(id).delete(); s.json({ ok: true }); }
  catch (e) { console.error("LEAVE", e.message); bad(s, 500, "error"); }
});

app.post("/remove", async (q, s) => {
  const { room, toId } = q.body || {};
  if (!okRoom(room) || !toId) return bad(s, 400, "bad request");
  try { await devs(room).doc(toId).delete(); s.json({ ok: true }); }
  catch (e) { console.error("REMOVE", e.message); bad(s, 500, "error"); }
});

app.listen(process.env.PORT || 3000);
