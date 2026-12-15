const http = require('node:http');

// El túnel local solo publica los retornos que Flow necesita.
const callbackPath = /^\/api\/payments\/flow\/(?:checkout\/[a-z0-9]{10,64}\/(?:confirm|return)|[a-zA-Z0-9_-]{10,100}\/(?:confirm|card))$/;

http.createServer({ maxHeaderSize: 8192, requestTimeout: 15_000 }, (request, response) => {
  const path = request.url?.split('?', 1)[0];
  if (!path || !callbackPath.test(path) || !['GET', 'POST', 'HEAD'].includes(request.method)) {
    response.writeHead(404, { 'Cache-Control': 'no-store' }).end();
    return;
  }
  const headers = { host: 'localhost:3000' };
  for (const key of ['content-type', 'content-length']) {
    if (request.headers[key]) headers[key] = request.headers[key];
  }
  const upstream = http.request({ hostname: 'web', port: 3000, path: request.url, method: request.method, headers, timeout: 45_000 }, (result) => {
    response.writeHead(result.statusCode, result.headers);
    result.pipe(response);
  });
  upstream.on('timeout', () => upstream.destroy());
  upstream.on('error', () => {
    if (!response.headersSent) response.writeHead(502, { 'Cache-Control': 'no-store' });
    response.end();
  });
  response.on('close', () => { if (!response.writableEnded) upstream.destroy(); });
  request.pipe(upstream);
}).listen(4310, '0.0.0.0');
