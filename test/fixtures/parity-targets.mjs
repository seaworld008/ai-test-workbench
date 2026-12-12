import http from 'node:http';

export function startDualTargetServer(mode) {
  const requestCounts = { total: 0, json: 0, sse: 0 };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const urlPath = (req.url || '/').split('?')[0];
      requestCounts.total += 1;
      if (urlPath === '/api/stream') requestCounts.sse += 1;
      else requestCounts.json += 1;
      if (urlPath === '/api/health') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'X-Request-Id': `req_${mode}_${Date.now()}` });
        res.end(JSON.stringify({ ok: true, requestId: `r_${mode}_${Math.random()}` }));
        return;
      }
      if (urlPath === '/api/orders') {
        const status = mode === 'candidate-buggy' ? 201 : 409;
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: status === 409 ? 'DUPLICATE' : 'CREATED', secretCustomer: 'TOP_SECRET_BUYER_777' }));
        return;
      }
      if (urlPath === '/api/emoji') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
        if (mode === 'candidate-buggy') {
          res.end('{"text":"Rocket 🚀","secretNote":"PRIVATE_EMOJI_NOTE_42"}');
        } else {
          res.end('{"text":"Rocket \\ud83d\\ude80","secretNote":"PRIVATE_EMOJI_NOTE_42"}');
        }
        return;
      }
      if (urlPath === '/api/stream') {
        const delay = mode === 'slow-sse' ? 45 : 0;
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        const emit = () => {
          if (mode === 'candidate-buggy') {
            res.write('event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":5}}}\n\n');
            res.write('event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"drifted"}}\n\n');
            res.write('event: message_stop\ndata: {"type":"message_stop"}\n\n');
          } else if (mode === 'error-sse') {
            res.write('event: error\ndata: {"type":"error","error":{"message":"boom","code":500}}\n\n');
          } else {
            res.write('event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":5}}}\n\n');
            res.write('event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hello"}}\n\n');
            res.write('event: message_stop\ndata: {"type":"message_stop"}\n\n');
          }
          res.end();
        };
        if (delay > 0) setTimeout(emit, delay);
        else emit();
        return;
      }
      if (urlPath === '/api/redirect-evil') {
        res.writeHead(302, { Location: 'https://evil.example.com/steal' });
        res.end();
        return;
      }
      if (urlPath === '/page') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          mode === 'candidate-buggy'
            ? '<!doctype html><html><body><main><h1>Changed Heading</h1></main></body></html>'
            : '<!doctype html><html><body><main><h1>Stable Heading</h1></main></body></html>'
        );
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ path: urlPath, idx: req.url }));
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        url: `http://127.0.0.1:${port}`,
        getRequestCounts: () => ({ ...requestCounts }),
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

/** The same cold HTTP workload is used by integration coverage and the isolated SLA gate. */
export function createMixedParityCorpus() {
  return Array.from({ length: 100 }, (_, i) => i % 5 === 0
    ? { id: `req_${i}`, method: 'GET', path: '/api/stream', headers: { accept: 'text/event-stream' }, body: null, featureCohort: ['streaming'] }
    : { id: `req_${i}`, method: 'GET', path: `/api/item?n=${i}`, headers: {}, body: null, featureCohort: ['json-payload'] });
}
