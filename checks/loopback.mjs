// Use a real HTTPS response for Secure, HttpOnly session cookies. WebKit's
// intercepted requests can omit Cookie even when the browser stores it.
import { createServer } from 'node:https';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { harness } from './simulation.mjs';
import config from '../vercel.json' with { type: 'json' };

function tls() {
  const dir = mkdtempSync(join(tmpdir(), 'gt-https-'));
  const key = join(dir, 'key.pem'),
    cert = join(dir, 'cert.pem');
  try {
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-subj',
        '/CN=localhost',
        '-keyout',
        key,
        '-out',
        cert,
      ],
      { stdio: 'ignore' },
    );
    return { key: readFileSync(key), cert: readFileSync(cert) };
  } finally {
    for (const file of [key, cert])
      try {
        unlinkSync(file);
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
      }
    rmdirSync(dir);
  }
}
export async function loopback(pool) {
  const faults = new Map();
  const server = createServer(tls(), async (req, res) => {
    try {
      if (req.headers.host !== new URL(sim.origin).host || !req.url.startsWith('/'))
        return res.writeHead(400).end();
      const url = new URL(sim.origin + req.url),
        path = url.pathname;
      if (path.startsWith('/api/')) {
        const fault = faults.get(path);
        if (fault) {
          faults.delete(path);
          return fault(res);
        }
        const body = [];
        for await (const chunk of req) body.push(chunk);
        const response = await sim.handle(
          new Request(url, {
            method: req.method,
            headers: req.headers,
            body: body.length ? Buffer.concat(body) : undefined,
          }),
        );
        res.writeHead(response.status, Object.fromEntries(response.headers));
        return res.end(await response.text());
      }
      const shell =
        path === '/' ||
        config.rewrites.some((r) => new RegExp('^' + r.source.replace(':id', '[^/]+') + '$').test(path));
      if (!shell && !/^\/(history|assets)\/[\w-]+\.(json|js|css|jpg|svg)$/.test(path))
        return res.writeHead(404).end();
      const file = shell ? '/index.html' : path;
      const types = {
        html: 'text/html',
        css: 'text/css',
        json: 'application/json',
        js: 'text/javascript',
        jpg: 'image/jpeg',
        svg: 'image/svg+xml',
      };
      for (const { key, value } of config.headers[0].headers) res.setHeader(key, value);
      res.setHeader('Content-Type', types[file.split('.').at(-1)]);
      res.end(readFileSync('public-dist' + file));
    } catch {
      res.writeHead(500).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const sim = harness(pool, 'https://127.0.0.1:' + server.address().port);
  return {
    ...sim,
    faults,
    close: () => {
      server.close();
      server.closeAllConnections();
    },
  };
}
