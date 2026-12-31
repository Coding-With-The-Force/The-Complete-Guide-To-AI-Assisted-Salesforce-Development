// Signs in to an OAuth MCP server and saves the tokens in Cline's MCP settings.
// Usage: node mcp-login.mjs [serverName] [--callback URL] [--settings FILE] [--check]
//   --check  only ask the login server whether it accepts the client ID and callback
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile, execSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    callback: { type: 'string', default: 'http://localhost:38000/callback' },
    settings: { type: 'string', default: path.join(os.homedir(), '.cline/data/settings/cline_mcp_settings.json') },
    check: { type: 'boolean', default: false },
    'no-open': { type: 'boolean', default: false },
  },
});
const name = positionals[0] ?? 'salesforce-api-context';
const callback = new URL(opt.callback);

const npmRoot = execSync('npm root -g', { encoding: 'utf8' }).trim();
const sdk = path.join(npmRoot, 'cline/node_modules/@modelcontextprotocol/sdk/dist/esm/client/auth.js');
const { auth } = await import(pathToFileURL(sdk).href);

const load = () => JSON.parse(fs.readFileSync(opt.settings, 'utf8'));
const server = load().mcpServers?.[name];
if (!server?.oauthClient?.clientId) throw new Error(`"${name}" needs oauthClient.clientId in ${opt.settings}`);
const { clientId, clientSecret } = server.oauthClient;
const client = { client_id: clientId, ...(clientSecret ? { client_secret: clientSecret } : {}) };

function saveTokens(tokens) {
  const settings = load();
  settings.mcpServers[name].oauth = {
    clientInformation: client,
    tokens,
    redirectUrl: opt.callback,
    lastAuthenticatedAt: Date.now(),
  };
  const tmp = `${opt.settings}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(settings, null, 2));
  fs.renameSync(tmp, opt.settings);
}

const state = randomUUID();
let verifier, authUrl;
const provider = {
  redirectUrl: opt.callback,
  clientMetadata: { redirect_uris: [opt.callback] },
  state: () => state,
  clientInformation: () => client,
  tokens: () => undefined,
  saveTokens,
  saveCodeVerifier: (v) => { verifier = v; },
  codeVerifier: () => verifier,
  redirectToAuthorization: (u) => { authUrl = u.href; },
};

await auth(provider, { serverUrl: server.url });

if (opt.check) {
  const res = await fetch(authUrl, { redirect: 'manual' });
  const text = `${res.headers.get('location') ?? ''} ${await res.text()}`;
  const err = text.match(/redirect_uri_mismatch|invalid_client_id|invalid_client|invalid_scope|error_description=[^&"'\s]+|error=[^&"'\s]+/i);
  console.log(`HTTP ${res.status}: ${err ? `rejected (${err[0]})` : 'no error reported'} for ${opt.callback}`);
  process.exit(err ? 1 : 0);
}

const code = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error('Timed out after 5 minutes')), 300_000);
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, callback.origin);
    if (u.pathname !== callback.pathname) return res.writeHead(404).end();
    if (u.searchParams.get('state') !== state) return res.writeHead(400).end('State mismatch');
    const err = u.searchParams.get('error');
    const c = u.searchParams.get('code');
    res.writeHead(c ? 200 : 400, { 'content-type': 'text/plain', connection: 'close' });
    res.end(c ? 'Login received. You can close this tab.' : 'Login failed. See the terminal.');
    clearTimeout(timer);
    srv.close();
    c ? resolve(c) : reject(new Error(`${err}: ${u.searchParams.get('error_description') ?? ''}`));
  });
  srv.on('error', reject);
  srv.listen(Number(callback.port), callback.hostname, () => {
    console.log(`Opening your browser. If nothing opens, go to:\n${authUrl}\n`);
    if (!opt['no-open'] && process.platform === 'win32') execFile('rundll32', ['url.dll,FileProtocolHandler', authUrl]);
  });
});

await auth(provider, { serverUrl: server.url, authorizationCode: code });
console.log(`Signed in. Tokens saved to ${opt.settings}`);
