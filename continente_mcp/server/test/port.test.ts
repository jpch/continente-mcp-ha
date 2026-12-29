import { existsSync, readFileSync } from 'node:fs';
import { request, type IncomingHttpHeaders } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { setup } from './helpers.js';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const c of cleanups.splice(0)) await c(); });

async function start() {
  const s = setup();
  await s.app.listen({ host: '127.0.0.1', port: 0 });
  const port = (s.app.server.address() as { port: number }).port;
  cleanups.push(async () => { await s.app.close(); await s.upstream.close(); });
  return { ...s, port };
}

describe('published and internal ports', () => {
  it('keeps listening on the internal container port 8100 by default', () => {
    expect(loadConfig({ OPTIONS_PATH: '/nonexistent/continente-mcp-options.json', SHARE_DIR: '' }).port).toBe(8100);
  });

  const configUrl = new URL('../../config.yaml', import.meta.url);
  // The image build copies only server/; a full checkout also checks the add-on configuration.
  it.skipIf(!existsSync(configUrl))('publishes host port 8101 while keeping container and ingress port 8100', () => {
    const config = readFileSync(configUrl, 'utf8');
    const ports = /\nports:\n((?: {2,}.*\n)+)/.exec(config)?.[1];
    expect(ports?.trim()).toBe('8100/tcp: 8101');
    expect(config).toMatch(/\ningress_port: 8100\n/);
    expect(config).toMatch(/\nports_description:\n {2}8100\/tcp:/);
  });

  for (const lang of ['en', 'pt-PT']) {
    it(lang + ': the add-on page advertises the published port', async () => {
      const s = await start();
      const r = await s.app.inject({ method: 'GET', url: '/web/i18n/' + lang + '.json', remoteAddress: '127.0.0.1' });
      expect(r.statusCode).toBe(200);
      expect(r.json()['status.endpoint_value']).toMatch(/^http:\/\/<[^>]+>:8101\/mcp$/);
    });
  }
});

describe('requests through the remapped host port', () => {
  for (const host of ['192.0.2.10:8101', '[2001:db8::10]:8101', 'abc-continente-mcp:8100']) {
    it('accepts authenticated MCP requests with Host ' + host + ' and keeps access controls', async () => {
      const s = await start();
      const { token } = s.tokens.create('test agent');
      const send = (method: string, path: string, headers: Record<string, string> = {}, body?: unknown) =>
        new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
          const data = body === undefined ? undefined : JSON.stringify(body);
          const req = request({
            host: '127.0.0.1', port: s.port, method, path,
            headers: { host, ...(data ? { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'content-length': String(Buffer.byteLength(data)) } : {}), ...headers },
          }, res => {
            let text = '';
            res.setEncoding('utf8');
            res.on('data', chunk => { text += chunk; });
            res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: text }));
          });
          req.on('error', reject);
          req.end(data);
        });

      const init = {
        jsonrpc: '2.0', id: 1, method: 'initialize',
        params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test-agent', version: '1.0.0' } },
      };
      for (const origin of [undefined, 'http://' + host, 'https://other.example']) {
        const originHeader: Record<string, string> = origin ? { origin } : {};
        const ok = await send('POST', '/mcp', { ...originHeader, authorization: 'Bearer ' + token }, init);
        expect(ok.status).toBe(200);
        expect(JSON.parse(ok.body).result.serverInfo.name).toBe('continente-mcp-ha');
        expect(ok.headers['access-control-allow-origin']).toBeUndefined();

        for (const auth of [undefined, 'Bearer cmcp_wrong'] as const) {
          const denied = await send('POST', '/mcp', { ...originHeader, ...(auth ? { authorization: auth } : {}) }, init);
          expect(denied.status).toBe(401);
          expect(denied.headers['access-control-allow-origin']).toBeUndefined();
        }
      }

      const preflight = await send('OPTIONS', '/mcp', {
        origin: 'https://other.example', 'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization,content-type',
      });
      expect(preflight.headers['access-control-allow-origin']).toBeUndefined();

      const admin = await s.app.inject({
        method: 'GET', url: '/api/admin/status', remoteAddress: '192.0.2.20',
        headers: { host, origin: 'http://' + host, authorization: 'Bearer ' + token },
      });
      expect(admin.statusCode).toBe(403);
    });
  }
});
