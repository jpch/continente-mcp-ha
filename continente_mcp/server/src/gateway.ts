import type { IncomingMessage, ServerResponse } from 'node:http';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { isCartChange, isCheckoutTool, isNeverExposed, type ToolPolicy } from './policy.js';
import { QueueFullError, type SerialQueue } from './queue.js';
import { haSignIn } from './signin.js';
import { resultOf, type SessionTracker, type Upstream } from './upstream.js';
import type { PublicToken } from './tokens.js';

export class RateLimiter {
  private readonly hits = new Map<string, number[]>();
  constructor(private readonly limit: number, private readonly windowMs: number, private readonly now: () => number = Date.now) {}
  take(key: string): boolean {
    const t = this.now();
    const recent = (this.hits.get(key) ?? []).filter(x => t - x < this.windowMs);
    if (recent.length >= this.limit) { this.hits.set(key, recent); return false; }
    recent.push(t);
    this.hits.set(key, recent);
    return true;
  }
}

export interface GatewayOptions {
  upstream: Upstream;
  policy: ToolPolicy;
  queue: SerialQueue;
  session: SessionTracker;
  /** One line per cart change and per refused checkout-like call. Never tokens or credentials. */
  auditLog: (line: string) => void;
  version: string;
  callsPerMinute?: number;
  /** Called after every upstream tool call that returned a result (not on transport errors), with its name. */
  onUpstreamCall?: (tool: string) => void;
  /** Whether credentials are saved on the add-on page (with `unattended_sign_in` off the server sees no password). */
  credentialsSaved?: () => boolean;
}

const errorResult = (code: string, message: string): CallToolResult => ({
  content: [{ type: 'text', text: JSON.stringify({ status: 'error', error: { code, message } }) }],
  structuredContent: { result: { status: 'error', error: { code, message } } },
  isError: true,
});

const safeId = (v: unknown) => (typeof v === 'string' && /^[\w-]{1,40}$/.test(v) ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '-');
const describeArgs = (args: Record<string, unknown>) => {
  const parts: string[] = [];
  if ('productId' in args) parts.push(`product=${safeId(args.productId)}`);
  if ('quantity' in args) parts.push(`quantity=${typeof args.quantity === 'number' && Number.isFinite(args.quantity) ? args.quantity : '-'}`);
  if ('cartItemId' in args) parts.push(`cart_item=${safeId(args.cartItemId)}`);
  return parts.join(' ');
};

/** Error codes whose message can carry the Continente website's own text (continentept-mcp 1.0.0). */
export const WEBSITE_TEXT_CODES: ReadonlySet<string> = new Set(['cart_change_rejected', 'product_unavailable']);
const CONTROL = /[\p{Cc}\p{Cf}]/gu;
const CONTROL_BUT_NEWLINE = /(?!\n)[\p{Cc}\p{Cf}]/gu;

/**
 * Removes control and format characters (C0/C1 controls, bidi overrides, zero-width characters) from the message of
 * an error that can quote the website, in `structuredContent` and in the text content (whose own line breaks stay),
 * before it reaches an agent. Any other result is returned unchanged.
 */
export function sanitizeWebsiteText(r: CallToolResult): CallToolResult {
  const res = (r.structuredContent as { result?: { status?: unknown; error?: { code?: unknown; message?: unknown } } } | undefined)?.result;
  const code = res?.status === 'error' ? res.error?.code : undefined;
  if (typeof code !== 'string' || !WEBSITE_TEXT_CODES.has(code)) return r;
  const message = res!.error!.message;
  const clean = typeof message === 'string' ? message.replace(CONTROL, '') : message;
  const content = Array.isArray(r.content) ? r.content.map(c => {
    if (!c || c.type !== 'text' || typeof c.text !== 'string') return c;
    const text = typeof message === 'string' && message && typeof clean === 'string' ? c.text.split(message).join(clean) : c.text;
    return { ...c, text: text.replace(CONTROL_BUT_NEWLINE, '') };
  }) : r.content;
  const structuredContent = { ...r.structuredContent, result: { ...res, error: { ...res!.error, message: clean } } };
  return { ...r, content, structuredContent } as CallToolResult;
}

/**
 * MCP over streamable HTTP (stateless: a fresh server per request, JSON responses). Tools are the
 * upstream tools the policy allows; every call goes through the single serial queue.
 */
export class Gateway {
  private readonly limiter: RateLimiter;
  constructor(private readonly o: GatewayOptions) { this.limiter = new RateLimiter(o.callsPerMinute ?? 120, 60_000); }

  async call(agent: PublicToken, name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    const who = `agent="${agent.name}"`;
    if (!this.o.policy.allows(name)) {
      if (isNeverExposed(String(name))) this.o.auditLog(`[policy] ${who} refused tool=${safeId(name)} (coupon/voucher tools are never exposed)`);
      else if (isCheckoutTool(String(name))) {
        const why = this.o.policy.checkoutAllowed() ? 'not in the reviewed contract' : 'allow_checkout is off';
        this.o.auditLog(`[policy] ${who} refused tool=${safeId(name)} (${why})`);
      }
      return errorResult('tool_not_available', `Tool ${String(name).slice(0, 80)} is not available`);
    }
    if (!this.limiter.take(agent.id)) return errorResult('rate_limited', 'Too many calls; wait a minute');
    const started = Date.now();
    let result: CallToolResult;
    try {
      result = await this.o.queue.run(() => this.o.upstream.callTool(name, args).then(r => { this.o.onUpstreamCall?.(name); return r; }), agent.priority ? 'priority' : 'normal');
      // Upstream sign-in help (terminal command, copying session.json) does not apply here: point at the add-on page.
      result = haSignIn(result, this.o.credentialsSaved?.() ?? false);
      result = sanitizeWebsiteText(result);
    } catch (e) {
      if (isCartChange(name)) this.o.auditLog(`[cart] ${who} tool=${name} ${describeArgs(args)} status=failed ms=${Date.now() - started}`);
      if (e instanceof QueueFullError) return errorResult('busy', e.message);
      return errorResult('upstream_unavailable', 'The Continente MCP did not answer');
    }
    this.o.session.observe(result, name);
    if (isCartChange(name)) {
      const res = resultOf(result);
      this.o.auditLog(`[cart] ${who} tool=${name} ${describeArgs(args)} status=${safeId(res?.status ?? (result.isError ? 'error' : 'unknown'))}${res?.error?.code ? ` error=${safeId(res.error.code)}` : ''} ms=${Date.now() - started}`);
    }
    return result;
  }

  async tools() {
    const all = await this.o.queue.run(() => this.o.upstream.listTools(), 'priority');
    return all.filter(t => this.o.policy.allows(t.name));
  }

  private server(agent: PublicToken): Server {
    const server = new Server({ name: 'continente-mcp-ha', version: this.o.version }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: await this.tools() }));
    server.setRequestHandler(CallToolRequestSchema, async req => {
      const args = req.params.arguments && typeof req.params.arguments === 'object' ? req.params.arguments as Record<string, unknown> : {};
      return this.call(agent, req.params.name, args);
    });
    return server;
  }

  async handle(agent: PublicToken, req: IncomingMessage, res: ServerResponse, body: unknown): Promise<void> {
    const server = this.server(agent);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { void transport.close(); void server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  }
}
