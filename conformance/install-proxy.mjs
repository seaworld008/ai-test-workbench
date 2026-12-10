import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';

// Disposable authenticated proxy. CONNECT is restricted to the official Node distribution host.
// The HTTP route serves a pinned archive locally so a truncated response is reproducible.
export async function startInstallProxy(asset, archive) {
  const password = 'fixture-only-password';
  const auth = 'Basic ' + Buffer.from('tester:' + password).toString('base64');
  const stats = { nodeConnections: 0, archiveRequests: 0, interrupted: false };
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    if (req.headers['proxy-authorization'] !== auth) {
      res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="test"' }).end();
      return;
    }
    if (req.url !== 'http://127.0.0.1:1/' + asset || req.method !== 'GET') { res.writeHead(404).end(); return; }
    const length = fs.statSync(archive).size;
    stats.archiveRequests++;
    res.writeHead(200, { 'Content-Length': length });
    if (stats.archiveRequests === 1) {
      res.write(Buffer.alloc(1024), () => { stats.interrupted = true; res.destroy(); });
    } else fs.createReadStream(archive).pipe(res);
  });
  server.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  server.on('connect', (req, client, head) => {
    if (req.url !== 'nodejs.org:443' || req.headers['proxy-authorization'] !== auth) {
      client.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="test"\r\n\r\n');
      return;
    }
    stats.nodeConnections++;
    const upstream = net.connect(443, 'nodejs.org');
    upstream.on('connect', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on('error', () => client.destroy());
    client.on('error', () => upstream.destroy());
    client.on('close', () => upstream.destroy());
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://tester:' + password + '@127.0.0.1:' + server.address().port;
  return { url, stats, password, async close() {
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
  } };
}
