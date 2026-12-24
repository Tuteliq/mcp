import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../index.js';

/**
 * How each age is known and when the participants first made contact
 * (Tuteliq/api#1905), on detect_grooming and grooming items of batch_analyze.
 * Each field is asserted both ways on the wire: sent when given, absent when
 * not. Driven through the real server and the real SDK; only `fetch` is stubbed.
 */

const KEY = 'test_key_for_registration_only_0123456789';
let sent: Array<{ url: string; body: any }> = [];
let reply: Record<string, unknown> = {};

beforeEach(() => {
    sent = [];
    reply = {};
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: { body?: string }) => {
        sent.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : undefined });
        return new Response(JSON.stringify(reply), { status: 200, headers: { 'content-type': 'application/json' } });
    }));
});
afterEach(() => vi.unstubAllGlobals());

async function connect() {
    const server = createServer(KEY);
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 't', version: '0' });
    await Promise.all([server.connect(a), client.connect(b)]);
    return client;
}

const GROOMING = { grooming_risk: 'none', confidence: 0.9, flags: [], rationale: 'r', risk_score: 0, recommended_action: 'none' };
const BATCH = {
    results: [{ id: 'g', type: 'grooming', success: true, result: GROOMING, credits_used: 1 }],
    summary: { total: 1, successful: 1, failed: 0, processingTimeMs: 1, total_credits_used: 1 },
};
const AGE_SOURCES = ['verified', 'estimated', 'self_declared', 'unknown'];
const MESSAGES = [{ role: 'adult', content: 'how was school' }, { role: 'child', content: 'fine' }];

describe('detect_grooming', () => {
    const groom = async (args: Record<string, unknown>) => {
        reply = GROOMING;
        const r = await (await connect()).callTool({ name: 'detect_grooming', arguments: { messages: MESSAGES, ...args } });
        return { r, body: sent[0]?.body };
    };

    it('advertises each age source with the four values the API accepts', async () => {
        const tool = (await (await connect()).listTools()).tools.find(t => t.name === 'detect_grooming')!;
        const props = (tool.inputSchema as any).properties;
        expect(props.childAgeSource.enum).toEqual(AGE_SOURCES);
        expect(props.participantAgeSource.enum).toEqual(AGE_SOURCES);
        expect(props.messages.items.properties.senderAgeSource.enum).toEqual(AGE_SOURCES);
        expect(props.firstContactAt.type).toBe('string');
        expect(props.firstContactElapsedSeconds).toMatchObject({ type: 'number', minimum: 0 });
        expect(props.messages.items.properties.timestamp.type).toBe('string');
    });

    it('sends the age sources, the first contact and each message time', async () => {
        const { body } = await groom({
            childAge: 12, childAgeSource: 'verified',
            participantAge: 30, participantAgeSource: 'self_declared',
            firstContactAt: '2026-12-22T10:00:00Z',
            messages: [
                { role: 'adult', content: 'hi', senderAge: 30, senderAgeSource: 'estimated', timestamp: '2026-12-22T11:00:00+01:00' },
                { role: 'child', content: 'hey' },
            ],
        });
        expect(body.context).toMatchObject({
            child_age: 12, child_age_source: 'verified',
            participant_age: 30, participant_age_source: 'self_declared',
            first_contact_at: '2026-12-22T10:00:00Z',
        });
        expect(body.messages[0]).toMatchObject({ sender_age: 30, sender_age_source: 'estimated', timestamp: '2026-12-22T11:00:00+01:00' });
        expect(body.messages[1]).not.toHaveProperty('timestamp');
    });

    it('sends the elapsed seconds since first contact', async () => {
        const { body } = await groom({ firstContactElapsedSeconds: 0 });
        expect(body.context.first_contact_elapsed_seconds).toBe(0);
    });

    it('leaves every new field out when none is given', async () => {
        const { body } = await groom({ childAge: 12 });
        for (const key of ['child_age_source', 'participant_age_source', 'first_contact_at', 'first_contact_elapsed_seconds']) {
            expect(body.context).not.toHaveProperty(key);
        }
        for (const m of body.messages) {
            expect(m).not.toHaveProperty('sender_age_source');
            expect(m).not.toHaveProperty('timestamp');
        }
    });

    it('refuses an age source outside the four, or a negative elapsed time, before calling the API', async () => {
        for (const args of [{ childAge: 12, childAgeSource: 'guessed' }, { firstContactElapsedSeconds: -1 }]) {
            sent = [];
            const { r } = await groom(args);
            expect(r.isError).toBe(true);
            expect(sent).toHaveLength(0);
        }
    });
});

describe('the first contact time is checked before the API is called', () => {
    const groom = async (args: Record<string, unknown>) => {
        sent = [];
        reply = GROOMING;
        const r = await (await connect()).callTool({ name: 'detect_grooming', arguments: { messages: MESSAGES, ...args } });
        return { r, body: sent[0]?.body };
    };

    it.each(['yesterday', '2026-12-22', '2026-12-22T10:00:00', '2026-12-22 10:00:00Z', ''])('refuses %j, with no time zone or not a time', async (firstContactAt) => {
        const { r } = await groom({ firstContactAt });
        expect(r.isError).toBe(true);
        expect(sent).toHaveLength(0);
    });

    it.each(['2026-12-22T10:00:00Z', '2026-12-22T11:00:00+01:00', '2026-12-22T10:00Z', '2026-12-22T10:00:00.123Z'])('accepts %j, as the API does', async (firstContactAt) => {
        const { r, body } = await groom({ firstContactAt });
        expect(r.isError).toBeFalsy();
        expect(body.context.first_contact_at).toBe(firstContactAt);
    });

    it('does not check a message time, which the API reads only beside a first contact', async () => {
        const { r, body } = await groom({ messages: [{ role: 'adult', content: 'hi', timestamp: 'last tuesday' }, { role: 'child', content: 'hey' }] });
        expect(r.isError).toBeFalsy();
        expect(body.messages[0].timestamp).toBe('last tuesday');
    });
});

describe('batch_analyze grooming items', () => {
    const batchData = async (item: Record<string, unknown>) => {
        reply = BATCH;
        await (await connect()).callTool({ name: 'batch_analyze', arguments: { items: [{ id: 'g', type: 'grooming', messages: MESSAGES, ...item }] } });
        return sent[0].body.items[0].data;
    };

    it('sends the same fields as detect_grooming', async () => {
        const data = await batchData({
            childAge: 12, childAgeSource: 'verified',
            participantAge: 30, participantAgeSource: 'unknown',
            firstContactElapsedSeconds: 3600,
            messages: [
                { role: 'adult', content: 'hi', senderAge: 30, senderAgeSource: 'self_declared', timestamp: '2026-12-22T10:00:00Z' },
                { role: 'child', content: 'hey' },
            ],
        });
        expect(data.context).toMatchObject({
            child_age: 12, child_age_source: 'verified',
            participant_age: 30, participant_age_source: 'unknown',
            first_contact_elapsed_seconds: 3600,
        });
        expect(data.messages[0]).toEqual({ sender_role: 'adult', text: 'hi', sender_age: 30, sender_age_source: 'self_declared', timestamp: '2026-12-22T10:00:00Z' });
        expect(data.messages[1]).toEqual({ sender_role: 'child', text: 'hey' });
    });

    it('leaves every new field out when none is given', async () => {
        const data = await batchData({ childAge: 12, firstContactAt: undefined });
        expect(Object.keys(data.context).sort()).toEqual(['child_age', 'platform']);
        expect(data.messages).toEqual([{ sender_role: 'adult', text: 'how was school' }, { sender_role: 'child', text: 'fine' }]);
    });
});
