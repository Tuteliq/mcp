import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../index.js';
import { TOOLSETS, TOOLSET_NAMES, parseToolsets } from '../toolsets.js';

/**
 * A CLIENT CAN LOAD ONLY THE TOOLS IT NEEDS.
 *
 * An assistant picks better from thirty tools than from eighty. Loading a
 * toolset is a choice: with none named, every tool is there as before.
 */
const KEY = 'test_key_for_registration_only_0123456789';

async function connect(options?: Parameters<typeof createServer>[1]) {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test', version: '0' });
    await Promise.all([createServer(KEY, options).connect(serverSide), client.connect(clientSide)]);
    return client;
}
const names = async (options?: Parameters<typeof createServer>[1]) =>
    (await (await connect(options)).listTools()).tools.map((t) => t.name).sort();

describe('toolsets', () => {
    it('put every tool in exactly one toolset', async () => {
        expect(TOOLSET_NAMES.flatMap((n) => [...TOOLSETS[n]]).sort()).toEqual(await names());
    });

    it('load every tool when none is named', async () => {
        const all = await names();
        expect(await names({ toolsets: undefined })).toEqual(all);
        expect(await names({ toolsets: [] })).toEqual(all);
        expect((await connect()).getInstructions()).toBeUndefined();
    });

    it.each(TOOLSET_NAMES)('load only the tools of %s', async (name) => {
        expect(await names({ toolsets: [name] })).toEqual([...TOOLSETS[name]].sort());
    });

    it('combine', async () => {
        expect(await names({ toolsets: ['detection', 'moderation'] })).toEqual([...TOOLSETS.detection, ...TOOLSETS.moderation].sort());
    });

    it('never bring back a tool the host left out', async () => {
        const offered = await names({ toolsets: ['compliance', 'account', 'verification'], exclude: ['verification', 'webhook-destinations', 'account-administration'] });
        expect(offered).toContain('list_breaches');
        for (const tool of ['log_breach', 'delete_account_data', 'create_webhook', 'create_verification_session']) expect(offered).not.toContain(tool);
    });

    it('tell the client which toolsets are loaded, since a description may name a tool that is not', async () => {
        const text = (await connect({ toolsets: ['moderation'] })).getInstructions();
        expect(text).toMatch(/Loaded toolsets: moderation\./);
        expect(text).toMatch(/Not loaded: detection, compliance, account, verification\./);
    });

    it('refuse a call to a tool that is not loaded', async () => {
        const call = await (await connect({ toolsets: ['detection'] })).callTool({ name: 'log_breach', arguments: {} }).then((r) => r.isError, () => true);
        expect(call).toBe(true);
    });
});

describe('widgets', () => {
    const resources = async (options?: Parameters<typeof createServer>[1]) =>
        (await (await connect(options)).listResources()).resources.map((r) => r.uri);
    const widgets = async (options?: Parameters<typeof createServer>[1]) =>
        (await resources(options)).filter((uri) => uri.startsWith('ui://')).map((uri) => uri.replace(/^.*\/(.+)\.html$/, '$1')).sort();

    it('are all listed when every tool is loaded', async () => {
        expect(await widgets()).toEqual([
            'action-plan', 'detection-result', 'emotions-result', 'incident-detail', 'incident-trends', 'incidents-list',
            'incidents-overview', 'media-result', 'moderation-queue', 'multi-result', 'report-result', 'synthetic-result',
        ]);
    });

    it('are listed only for the tools that are loaded', async () => {
        expect(await widgets({ toolsets: ['moderation'] })).toEqual(['incident-detail', 'incident-trends', 'incidents-list', 'incidents-overview', 'moderation-queue']);
        expect(await widgets({ toolsets: ['compliance'] })).toEqual([]);
    });

    it('are there for every loaded tool that shows one', async () => {
        for (const name of TOOLSET_NAMES) {
            const client = await connect({ toolsets: [name] });
            const listed = (await client.listResources()).resources.map((r) => r.uri);
            const shown = (await client.listTools()).tools.flatMap((t) => (t._meta?.ui as { resourceUri?: string } | undefined)?.resourceUri ?? []);
            expect(listed).toEqual(expect.arrayContaining(shown));
        }
    });

    it('leave the documentation resources in place', async () => {
        const docs = (await resources()).filter((uri) => !uri.startsWith('ui://'));
        expect(docs.length).toBeGreaterThan(0);
        expect(await resources({ toolsets: ['compliance'] })).toEqual(docs);
    });
});

describe('TUTELIQ_TOOLSETS', () => {
    it.each([undefined, '', '  ', ','])('loads everything for %j', (value) => {
        expect(parseToolsets(value)).toBeUndefined();
    });

    it('takes a comma-separated list, in any case and spacing, once each', () => {
        expect(parseToolsets(' Detection, moderation,detection ')).toEqual(['detection', 'moderation']);
    });

    it('refuses a name it does not know, and lists the ones it does', () => {
        expect(() => parseToolsets('detection,moderaton')).toThrow(/moderaton.*detection, moderation, compliance, account, verification/);
        expect(() => parseToolsets('toString')).toThrow(/toString/);
    });
});

describe('the README', () => {
    it('lists each toolset with the number of tools it loads', () => {
        const readme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
        for (const name of TOOLSET_NAMES) expect(readme).toContain(`| \`${name}\` | ${TOOLSETS[name].length} |`);
    });
});
