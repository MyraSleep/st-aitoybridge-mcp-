/**
 * Cloudflare Worker reverse proxy for AI Toy Bridge MCP.
 * Deploy this, then paste the Worker URL into the extension's MCP address.
 * Forwards X-User-Token and Mcp-Session-Id, and answers CORS preflight.
 */
const TARGET = 'https://aitoy.funnysaltyfish.fun/mcp';

const CORS_HEADERS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept, X-User-Token, Mcp-Session-Id, mcp-session-id',
    'Access-Control-Expose-Headers': 'Mcp-Session-Id, mcp-session-id',
    'Access-Control-Max-Age': '86400',
};

export default {
    async fetch(request) {
        if (request.method === 'OPTIONS') {
            return new Response(null, { status: 204, headers: CORS_HEADERS });
        }

        const headers = new Headers(request.headers);
        for (const name of ['host', 'origin', 'referer', 'content-length', 'connection']) {
            headers.delete(name);
        }

        const resp = await fetch(TARGET, {
            method: request.method,
            headers,
            body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
        });

        const outHeaders = new Headers(resp.headers);
        for (const [key, value] of Object.entries(CORS_HEADERS)) {
            outHeaders.set(key, value);
        }

        return new Response(resp.body, {
            status: resp.status,
            headers: outHeaders,
        });
    },
};
