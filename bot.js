"use strict";
/**
 * Railway wrapper for instagram-bot-api fork.
 *
 * The library's password login uses the legacy
 * /api/v1/accounts/login/ endpoint, which Instagram now answers
 * with 404. So this wrapper does NOT password-login. It loads a
 * mobile session created by the laptop login script and passed
 * through the MOBILE_SESSION_JSON Railway variable, injects it
 * into the library state, then connects MQTT realtime.
 *
 * Without a session it stays alive serving /health and logs what
 * is missing, instead of crash-looping login attempts.
 */
const http = require("http");
const { IgApiClient, RealtimeClient } = require("./dist/index");

const port = Number(process.env.PORT || 3000);
let status = { ok: true, mqtt: "waiting-for-session", username: null, error: null };

http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(status));
}).listen(port, () => console.log(`[bot] health on :${port}`));

function parseSession() {
  const raw = process.env.MOBILE_SESSION_JSON || process.env.SESSION_JSON;
  if (!raw) return null;
  return JSON.parse(raw);
}

async function main() {
  const session = parseSession();
  if (!session) {
    console.log("[bot] No MOBILE_SESSION_JSON variable set.");
    console.log("[bot] Create a session with the laptop login script,");
    console.log("[bot] then set MOBILE_SESSION_JSON in Railway Variables.");
    console.log("[bot] Staying alive on /health. No login attempts made.");
    return;
  }

  const ig = new IgApiClient();
  const username = session.username || process.env.IG_USERNAME || "instagram";
  ig.state.generateDevice(username);

  if (Array.isArray(session.cookies)) {
    for (const c of session.cookies) {
      if (!c || !c.key || c.value == null) continue;
      try {
        ig.state.cookieJar.setCookieSync(
          `${c.key}=${c.value}; Domain=.instagram.com; Path=/`,
          "https://i.instagram.com/"
        );
      } catch (_) { /* ignore bad cookie */ }
    }
  }
  if (session.authorization) ig.state.authorization = session.authorization;
  if (session.device) {
    if (session.device.deviceId) ig.state.deviceId = session.device.deviceId;
    if (session.device.uuid) ig.state.uuid = session.device.uuid;
    if (session.device.phoneId) ig.state.phoneId = session.device.phoneId;
  }
  if (typeof ig.state.updateAuthorization === "function") {
    ig.state.updateAuthorization();
  }

  status.username = username;
  console.log(`[bot] Session loaded for @${username}, connecting MQTT...`);
  status.mqtt = "connecting";

  const realtime = new RealtimeClient(ig);
  realtime.on("connected", () => {
    status.mqtt = "connected";
    console.log("[bot] MQTT connected");
  });
  realtime.on("message", (payload) => {
    const msg = (payload && payload.message) || {};
    console.log(`[bot] message thread=${msg.thread_id || "?"} text=${String(msg.text || msg.body || "").slice(0, 80)}`);
  });
  realtime.on("receive", (topic, messages) => {
    console.log(`[bot] receive topic=${topic} count=${Array.isArray(messages) ? messages.length : 1}`);
  });
  realtime.on("error", (err) => {
    status.mqtt = "error";
    status.error = String((err && err.message) || err);
    console.error("[bot] MQTT error:", status.error);
  });

  if (typeof realtime.startRealTimeListener === "function") {
    await realtime.startRealTimeListener();
  } else {
    await realtime.connect({ graphQlSubs: ["ig_sub_direct"], irisData: null });
  }
  status.mqtt = "connected";
  console.log("[bot] Realtime listener active, waiting for messages");
}

main().catch((err) => {
  status.mqtt = "error";
  status.error = String((err && err.message) || err);
  console.error("[bot] Failed:", status.error);
  console.error("[bot] Staying alive on /health, no retry loop.");
});
