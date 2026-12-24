import { describe, it, expect } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../index.js';

/**
 * A DEFINITION IS ALL A CLIENT HAS WHEN IT PICKS A TOOL.
 *
 * "Get pricing plans" next to "Get detailed pricing plans" leaves it to guess.
 * Each description says what the tool does and then something the name does
 * not: what comes back, what is lost, or which other tool to use instead.
 */
const KEY = 'test_key_for_registration_only_0123456789';

async function listTools(options?: Parameters<typeof createServer>[1]) {
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'test', version: '0' });
    await Promise.all([createServer(KEY, options).connect(serverSide), client.connect(clientSide)]);
    const { tools } = await client.listTools();
    await client.close();
    return tools;
}

const all = await listTools();
const hosted = await listTools({ exclude: ['verification', 'webhook-destinations', 'account-administration'] });
const sentences = (text: string) => text.split(/[.?!](?:\s|$)/).filter((s) => s.trim()).length;

describe('tool definitions', () => {
    it('describe every parameter', () => {
        const missing = all.flatMap((t) => Object.entries(t.inputSchema.properties ?? {})
            .filter(([, schema]) => !(schema as { description?: string }).description)
            .map(([param]) => `${t.name}.${param}`));
        expect(missing).toEqual([]);
    });

    it('say more than what the name already says', () => {
        expect(all.filter((t) => sentences(t.description ?? '') < 2).map((t) => t.name)).toEqual([]);
    });

    it('never send a hosted client to a tool the host left out', () => {
        const offered = new Set(hosted.map((t) => t.name));
        const leftOut = all.map((t) => t.name).filter((n) => !offered.has(n));
        expect(leftOut.length).toBeGreaterThan(0);
        const dangling = hosted.flatMap((t) => leftOut
            .filter((n) => new RegExp(`\\b${n}\\b`).test(t.description ?? ''))
            .map((n) => `${t.name} -> ${n}`));
        expect(dangling).toEqual([]);
    });

    it('log_breach says it notifies people, and is marked as reaching outside the service', () => {
        const tool = all.find((t) => t.name === 'log_breach');
        expect(tool?.description).toMatch(/immediately sends breach notifications/);
        expect(tool?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, openWorldHint: true });
    });

    it('describe a first contact as recent', () => {
        const text = all.filter((t) => ['detect_grooming', 'batch_analyze'].includes(t.name)).map((t) => JSON.stringify(t.inputSchema));
        expect(text).toHaveLength(2);
        for (const schema of text) {
            expect(schema).toMatch(/When it is recent/);
            expect(schema).not.toMatch(/\b\d+ (?:hours?|days?|weeks?)\b/);
        }
    });

    it('list_policy_rules says rules label results, as create_policy_rule does', () => {
        const d = all.find((t) => t.name === 'list_policy_rules')?.description ?? '';
        expect(d).not.toMatch(/act automatically/i);
        expect(d).toMatch(/label/);
    });
});
