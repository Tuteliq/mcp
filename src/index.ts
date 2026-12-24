#!/usr/bin/env node

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { Tuteliq } from '@tuteliq/sdk';

import { registerDetectionTools } from './tools/detection.js';
import { registerFraudTools } from './tools/fraud.js';
import { registerMediaTools } from './tools/media.js';
import { registerAnalysisTools } from './tools/analysis.js';
import { registerSyntheticTools } from './tools/synthetic.js';
import { registerVerificationTools } from './tools/verification.js';
import { registerAdminTools } from './tools/admin.js';
import { registerAutomationTools } from './tools/automation.js';
import { registerGovernanceTools } from './tools/governance.js';
import { registerResources } from './tools/resources.js';
import { pathToFileURL } from 'node:url';

import { getTransportMode, startStdio } from './transport.js';
import { PACKAGE_VERSION } from './package-root.js';
import { TOOLSETS, parseToolsets, toolsetInstructions, type Toolset } from './toolsets.js';

export { TOOLSETS, TOOLSET_NAMES, parseToolsets, type Toolset } from './toolsets.js';

/** A group of tools that a host can leave out when it creates the server. */
export type ToolGroup = 'verification' | 'webhook-destinations' | 'account-administration';

export interface CreateServerOptions {
  /**
   * Tool groups not to register. The hosted connector leaves out
   * `verification`: those tools start a flow in which a person shows an
   * identity document, which connector directories do not list. They remain
   * available to anyone running this package themselves.
   *
   * It also leaves out `webhook-destinations`: `create_webhook` and
   * `update_webhook` choose the address that receives incidents and the
   * fields read from identity documents. Through a hosted connector an
   * assistant calls them with whatever it was told, including by a message it
   * read, so where data goes is set in the dashboard instead. Listing,
   * testing, deleting and re-signing a webhook stay.
   *
   * And `account-administration`: deleting all account data, registering or
   * revoking the key incidents are encrypted to, recording or withdrawing
   * consent, rectifying data and logging or updating a breach. They are legal
   * or irreversible acts, performed through a connector on whatever the
   * assistant was told. Reading the same records stays.
   */
  exclude?: readonly ToolGroup[];
  /**
   * Toolsets to load. Left out or empty, every tool is loaded. `exclude` still
   * applies: naming a toolset never brings back a tool the host left out.
   */
  toolsets?: readonly Toolset[];
}

/** The tools `account-administration` leaves out. */
export const ACCOUNT_ADMINISTRATION_TOOLS: readonly string[] = [
  'delete_account_data', 'record_consent', 'withdraw_consent', 'rectify_data',
  'log_breach', 'update_breach_status', 'register_encryption_key', 'revoke_encryption_key',
];

export function createServer(apiKeyOverride?: string, options: CreateServerOptions = {}): McpServer {
  const apiKey = apiKeyOverride || process.env.TUTELIQ_API_KEY;
  if (!apiKey) {
    throw new Error('API key is required: pass it to createServer() or set TUTELIQ_API_KEY env var');
  }

  // Audio + document tools can run longer than the SDK default 30s timeout
  // (speech transcription + multi-page OCR). Cap at 120s,
  // the maximum the SDK accepts.
  const client = new Tuteliq(apiKey, { timeout: 120000 });

  const toolsets = options.toolsets?.length ? options.toolsets : undefined;

  const server = new McpServer({
    name: 'tuteliq-mcp',
    title: 'Tuteliq',
    version: PACKAGE_VERSION,
    websiteUrl: 'https://tuteliq.ai',
    // On a solid background: the site's transparent favicon loses its dark lines on a dark page.
    icons: [{ src: 'https://api.tuteliq.ai/favicon.png', mimeType: 'image/png', sizes: ['512x512'] }],
  }, toolsets && { instructions: toolsetInstructions(toolsets) });

  // Register all tool groups
  registerDetectionTools(server, client);
  registerFraudTools(server, client);
  registerMediaTools(server, client);
  registerAnalysisTools(server, client);
  registerSyntheticTools(server, client);
  if (!options.exclude?.includes('verification')) registerVerificationTools(server, client);
  registerAdminTools(server, client, { webhookDestinations: !options.exclude?.includes('webhook-destinations') });
  registerAutomationTools(server, client);
  registerGovernanceTools(server, client);
  registerResources(server);

  // Removed through the SDK's own handles, after the groups register them,
  // so the tool files keep one registration path each.
  const { _registeredTools: registered, _registeredResources: resources } = server as unknown as {
    _registeredTools: Record<string, { remove(): void; _meta?: { ui?: { resourceUri?: string } } }>;
    _registeredResources: Record<string, { remove(): void }>;
  };
  if (options.exclude?.includes('account-administration')) {
    for (const name of ACCOUNT_ADMINISTRATION_TOOLS) registered[name]?.remove();
  }
  if (toolsets) {
    const loaded = new Set<string>(toolsets.flatMap((name) => TOOLSETS[name]));
    for (const name of Object.keys(registered)) if (!loaded.has(name)) registered[name].remove();
  }

  // A widget is listed only while a tool that shows it is.
  const shown = new Set(Object.values(registered).map((tool) => tool._meta?.ui?.resourceUri));
  for (const uri of Object.keys(resources)) if (uri.startsWith('ui://') && !shown.has(uri)) resources[uri].remove();

  return server;
}

/**
 * True when this file was run as a program rather than imported as a module.
 * The HTTP deployment imports `createServer` and drives its own transport, so
 * it must keep reaching the `else` branch without printing anything.
 */
function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(entry).href;
  } catch {
    return false;
  }
}

// Direct execution: stdio mode
if (getTransportMode() === 'stdio') {
  const server = createServer(undefined, { toolsets: parseToolsets(process.env.TUTELIQ_TOOLSETS) });
  startStdio(server).catch((error) => {
    console.error('Fatal error:', error);
    process.exit(1);
  });
} else if (isDirectExecution()) {
  // Transport defaults to http, which this entrypoint does not start: the HTTP
  // deployment imports `createServer` instead. Run as a binary, that meant
  // exiting 0 with no output and no explanation, which reads as a crash.
  // Say so rather than sitting silent. The exit code is deliberately
  // unchanged, since something may already depend on it.
  console.error(
    'tuteliq-mcp: nothing to do.\n'
    + '\n'
    + "This entrypoint starts a server only in stdio mode, and the transport currently resolves to 'http'.\n"
    + '\n'
    + '  To run over stdio (what an MCP client expects):\n'
    + '    TUTELIQ_MCP_TRANSPORT=stdio TUTELIQ_API_KEY=<key> tuteliq-mcp\n'
    + '\n'
    + '  For HTTP, import { createServer } and attach your own transport.\n'
    + '\n'
    + '  The hosted server is at https://api.tuteliq.ai/mcp',
  );
}
