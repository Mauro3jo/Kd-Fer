'use strict';
const net = require('net');
const dns = require('dns');
const os = require('os');
const limitPort = Number(process.env.KDFER_TEST_MONGO_PORT);
const originalConnect = net.Socket.prototype.connect;
const isLoopback = h => ['localhost', '127.0.0.1', '::1', '[::1]'].includes(String(h || 'localhost').toLowerCase());
net.Socket.prototype.connect = function (...args) {
    let value = Array.isArray(args[0]) ? args[0][0] : args[0];
    if (typeof value === 'string' || (value && typeof value === 'object' && value.path && !value.port)) {
        return originalConnect.apply(this, args); // Local IPC, not TCP.
    }
    const port = typeof value === 'object' ? Number(value.port) : Number(value);
    const host = typeof value === 'object' ? value.host : (typeof args[1] === 'string' ? args[1] : 'localhost');
    if (!isLoopback(host) || port !== limitPort) throw new Error('Build QA blocked non-fixture TCP connection');
    return originalConnect.apply(this, args);
};
const originalLookup = dns.lookup;
dns.lookup = function (host, ...args) {
    if (!isLoopback(host)) throw new Error('Build QA blocked external DNS lookup');
    return originalLookup.call(this, host, ...args);
};
for (const method of ['resolve', 'resolve4', 'resolve6', 'resolveSrv', 'resolveTxt']) {
    dns[method] = () => { throw new Error('Build QA blocked DNS resolution'); };
}
const originalCpus = os.cpus;
os.cpus = () => originalCpus().slice(0, 2);
