const assert = require("node:assert/strict");
const test = require("node:test");
const { createStore, WA_VERSION } = require("zapo-js");
const { ZapoWebVersions } = require("../src/zapo-web-version.ts");

const logger = { info() {}, warn() {} };
const first = "2.3000.1060000001";
const next = "2.3000.1060000002";

test("sessions share one lookup and refresh the cache after six hours", async () => {
  let now = 0;
  let calls = 0;
  const source = new ZapoWebVersions(logger, async ({ timeoutMs }) => {
    assert.equal(timeoutMs, 5000);
    return { version: ++calls === 1 ? first : next };
  }, () => now);

  assert.deepEqual(await Promise.all([source.resolve(), source.resolve()]), [first, first]);
  now = 6 * 60 * 60_000 - 1;
  assert.equal(await source.resolve(), first);
  assert.equal(calls, 1);
  now++;
  assert.equal(await source.resolve(), next);
  assert.equal(calls, 2);
});

test("a rejected revision expires early without a refresh loop or stale eviction", async () => {
  let now = 10;
  let calls = 0;
  const source = new ZapoWebVersions(logger, async () => {
    return { version: ++calls < 3 ? first : next };
  }, () => now);

  assert.equal(await source.resolve(), first);
  source.reject(first);
  assert.equal(await source.resolve(), first);
  source.reject(first);
  now += 59_999;
  assert.equal(await source.resolve(), first);
  assert.equal(calls, 2);
  now++;
  assert.equal(await source.resolve(), next);
  source.reject(first);
  assert.equal(await source.resolve(), next);
  assert.equal(calls, 3);
});

test("network and parsing failures retain the bundled or last valid revision", async () => {
  let now = 0;
  let calls = 0;
  const source = new ZapoWebVersions(logger, async () => {
    if (++calls === 1) throw new Error("network offline");
    return { version: calls === 2 ? first : "2.3000.4294967296" };
  }, () => now);
  assert.equal(await source.resolve(), WA_VERSION);
  source.reject(WA_VERSION);
  assert.equal(await source.resolve(), WA_VERSION);
  assert.equal(calls, 1);
  now += 60_000;
  assert.equal(await source.resolve(), first);
  source.reject(first);
  assert.equal(await source.resolve(), first);
  assert.equal(calls, 3);
});

test("a real WaClient uses one host retry on 405 and keeps its session", async (t) => {
  const WhatsappZapoInstance = require("../src/whatsapp-zapo.ts").default;
  const store = createStore();
  const instance = Object.assign(Object.create(WhatsappZapoInstance.prototype), {
    clientName: "test", whatsappNumber: "default", sessionId: "test_default",
    session: { starting() {}, disconnected() {} },
    reconnectAttempts: 0, reconnectTimer: null,
    getStore: () => store,
    connect() {}, // Never open a WhatsApp socket.
  });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    const revision = ++calls === 1 ? 1060000001 : 1060000002;
    return new Response(JSON.stringify({ client_revision: revision }));
  });
  instance.startClient();
  const client = instance.client;
  t.after(async () => {
    await instance.detachClient();
    await store.session("test_default").destroy();
  });
  assert.equal(client.options.recoverFromClientTooOld, false);
  assert.equal(await client.options.version(), first);
  const event = { status: "close", reason: "failure_client_too_old", code: 405, isLogout: false };
  client.emit("connection", event);
  client.emit("connection", event);
  assert.equal(instance.reconnectAttempts, 1);
  assert.ok(instance.reconnectTimer);
  assert.equal(instance.client, client);
  assert.equal(await client.options.version(), next);
  assert.equal(calls, 2);
});
