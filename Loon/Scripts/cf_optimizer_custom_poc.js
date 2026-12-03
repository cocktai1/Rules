/* Loon Custom node callbacks. Load as script-path, never as a Generic script. */
const customProbeHost = "cloudflare.com";
const customProbeSessions = new Map();

function customProbeLog(stage, state, details = {}) {
  console.log(`[CF-Custom] ${JSON.stringify({ stage, session: state.id, ip: state.ip, port: state.port, ...details })}`);
}

function customProbeWrite(state) {
  if (state.sentAt !== null) return;
  state.sentAt = Date.now();
  $tunnel.write($session, `HEAD /cdn-cgi/trace HTTP/1.1\r\nHost: ${customProbeHost}\r\nConnection: close\r\n\r\n`);
}

function tunnelDidConnected() {
  const proxy = $session.proxy;
  if (!$session.uuid || !proxy || $session.conHost !== customProbeHost || Number($session.conPort) !== 80) return false;
  const state = {
    id: $session.uuid,
    ip: proxy.host,
    port: Number(proxy.port),
    tcpAt: Date.now(),
    sentAt: null,
  };
  if (customProbeSessions.has(state.id)) return false;
  customProbeSessions.set(state.id, state);
  customProbeLog("tcp-connected", state, {
    isTLS: proxy.isTLS,
    allowInsecure: proxy.allowInsecure,
    certificateHost: proxy.ceritificateHost || proxy.certificateHost || "",
    storeApiPresent: typeof $persistentStore !== "undefined",
  });
  if (state.port === 80 && proxy.isTLS === false) customProbeWrite(state);
  // The 443 case waits for the native TLS callback, including on an unsupported configuration.
  return true;
}

function tunnelTLSFinished() {
  const state = customProbeSessions.get($session.uuid);
  if (!state) return false;
  const { isTLS, allowInsecure } = $session.proxy;
  customProbeLog("tls-finished", state, { sinceTcpMs: Date.now() - state.tcpAt, allowInsecure });
  if (state.port === 443 && isTLS === true && allowInsecure === false) customProbeWrite(state);
  return true;
}

function tunnelDidWrite() {
  const state = customProbeSessions.get($session.uuid);
  if (state && state.sentAt !== null) $tunnel.readTo($session, "\r\n\r\n");
  return false;
}

function customProbeHeaderText(data) {
  if (typeof data === "string") return data.slice(0, 4096);
  if (ArrayBuffer.isView(data)) {
    data = new Uint8Array(data.buffer, data.byteOffset, Math.min(data.byteLength, 4096));
  } else if (data instanceof ArrayBuffer) {
    data = new Uint8Array(data, 0, Math.min(data.byteLength, 4096));
  } else {
    return "";
  }
  return Array.from(data, (byte) => String.fromCharCode(byte)).join("");
}

function tunnelDidRead(data) {
  const state = customProbeSessions.get($session.uuid);
  if (!state || state.sentAt === null) return null;
  const text = customProbeHeaderText(data);
  const status = Number((text.match(/^HTTP\/1\.[01] (\d{3})/) || [])[1]) || 0;
  const ray = (text.match(/^cf-ray:\s*[0-9a-f]+-([A-Z]{3})\s*$/im) || [])[1] || "";
  customProbeLog("headers", state, { status, colo: ray, writeToHeadersMs: Date.now() - state.sentAt });
  // Consume diagnostic bytes. The origin closes the HEAD request and the Generic trigger has a timeout.
  return null;
}

function tunnelDidClose() {
  const state = customProbeSessions.get($session.uuid);
  if (state) {
    customProbeLog("closed", state);
    customProbeSessions.delete(state.id);
  }
  return true;
}
