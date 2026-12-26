/* Node part of the sandbox; works on every system. Preloaded with: node --permission --allow-fs-read=* -r guard.cjs
   Node's permission mode refuses file changes, other programs, worker threads and compiled add-ons.
   This file refuses connections, which that mode only covers in newer Node versions. */
'use strict';
const net = require('node:net'), dgram = require('node:dgram'), dns = require('node:dns'), mod = require('node:module');
if (!process.permission || process.permission.has('fs.write') || process.permission.has('child')) {
  process.stderr.write('guard.cjs: Node permission mode is not active\n'); process.exit(97);
}
const no = what => function () { process.stderr.write(`QA-BLOCKED ${what}\n`); throw Object.assign(new Error(`see-it-run blocked ${what}: make this sub-function a 'call' module`), { code: 'EACCES' }); };
const lock = (o, k, what) => { try { Object.defineProperty(o, k, { value: no(what), writable: false, configurable: false }); } catch { o[k] = no(what); } };
lock(net.Socket.prototype, 'connect', 'a network connection');
lock(net.Server.prototype, 'listen', 'opening a network port');
for (const k of ['send', 'bind', 'connect']) lock(dgram.Socket.prototype, k, 'a network packet');
for (const o of [dns, dns.promises, dns.Resolver.prototype, dns.promises.Resolver.prototype])
  for (const k of new Set([...Object.keys(o), ...Object.getOwnPropertyNames(o)])) if (/^(lookup|resolve|reverse)/.test(k)) lock(o, k, 'a DNS lookup');
for (const k of ['fetch', 'WebSocket', 'EventSource', 'XMLHttpRequest']) if (k in globalThis) lock(globalThis, k, k);
for (const k of ['binding', '_linkedBinding', 'dlopen', 'kill']) lock(process, k, `process.${k}`);
mod.syncBuiltinESMExports();
