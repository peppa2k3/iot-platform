// Lightweight HTTPS boundary used only by the isolated CI browser/HTTP fixture.
import { createServer } from 'node:https';
import { request } from 'node:http';
import { readFileSync } from 'node:fs';
const [key, cert] = process.argv.slice(2);
const server = createServer({key: readFileSync(key), cert: readFileSync(cert)}, (req, res) => {
  const upstream = request({ hostname: '127.0.0.1', port: 18080, method: req.method,
    path: req.url, headers: {...req.headers, 'x-forwarded-proto': 'https'}}, incoming => {
    res.writeHead(incoming.statusCode, incoming.headers);
    incoming.pipe(res);
  });
  upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
  res.on('close', () => upstream.destroy());
  req.pipe(upstream);
});
server.listen(18443, '127.0.0.1');
