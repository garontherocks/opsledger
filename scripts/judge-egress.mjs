// Network guard for the LLM judge recording (docs/llm-judge.md), not a universal OS sandbox.
// Like eval-egress.mjs it allows the local model (127.0.0.1:11434) and the lab database (127.0.0.1:55446). It adds
// exactly one remote host, the Gemini API over HTTPS, and nothing else: no other host, no plain HTTP to it.
import net from 'node:net';
import dns from 'node:dns';
import { syncBuiltinESMExports } from 'node:module';

const GEMINI = 'generativelanguage.googleapis.com';
const counts = { allowed: 0, denied: 0 };
globalThis.__opsledgerEgress = counts;
function deny(where) {
  counts.denied++;
  throw new Error(`OPSLEDGER_JUDGE_EGRESS_DENIED ${where}`);
}
const local = (host, port) => host === '127.0.0.1' && [11434, 55446].includes(Number(port));
const gemini = (host, port) => host === GEMINI && Number(port) === 443;

const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  const port = url.port || (url.protocol === 'https:' ? 443 : 80);
  const ok =
    !url.username &&
    !url.password &&
    ((url.protocol === 'http:' && local(url.hostname, port)) ||
      (url.protocol === 'https:' && gemini(url.hostname, port)));
  if (!ok) deny(url.origin);
  counts.allowed++;
  return originalFetch(input, { ...init, redirect: 'error' });
};

// Sockets: plain TCP only to the local model and database; TLS only to the Gemini host. Name resolution only for it.
const originalConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  let first = args[0];
  if (Array.isArray(first)) first = first[0];
  const host = first && typeof first === 'object' ? (first.host ?? first.hostname) : args[1];
  const port = first && typeof first === 'object' ? first.port : first;
  if (!(local(host, port) || gemini(host, port))) deny(`${host}:${port}`);
  return originalConnect.apply(this, args);
};
const originalLookup = dns.lookup;
dns.lookup = function (host, ...rest) {
  if (host !== '127.0.0.1' && host !== GEMINI) deny(`dns ${host}`);
  return originalLookup.call(this, host, ...rest);
};
syncBuiltinESMExports();
