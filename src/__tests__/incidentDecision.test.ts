import { describe, it, expect, vi, afterEach } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createServer } from '../index.js';
import { formatIncidentDecisions } from '../formatters.js';

/** What the assistant reads about the decisions on an incident. Every value is invented. */
const resolved = {
    action: 'resolve', reason_code: 'parent_notified', reason_comment: 'Called the family.',
    moderator_external_id: 'mod_7', actor_type: 'human', relayed_by: null, decided_at: '2026-12-10T10:00:00.000Z',
};
const reopened = { ...resolved, action: 'reopen', reason_code: 'other', reason_comment: null, decided_at: '2026-12-11T08:00:00.000Z' };

describe('formatIncidentDecisions', () => {
    it('gives the reason and the comment of a resolution', () => {
        const out = formatIncidentDecisions({ review: resolved, review_history: [resolved] });
        for (const part of ['resolve', 'parent_notified', 'Called the family.', 'mod_7', '2026-12-10T10:00:00.000Z']) expect(out).toContain(part);
    });

    it('still gives why it was resolved after it is reopened, newest first', () => {
        const out = formatIncidentDecisions({ review: reopened, review_history: [reopened, resolved] });
        expect(out.indexOf('reopen')).toBeLessThan(out.indexOf('parent_notified'));
        expect(out).toContain('Called the family.');
    });

    it('says a comment is encrypted instead of printing the envelope', () => {
        const out = formatIncidentDecisions({ review: { ...resolved, reason_comment: { scheme: 'S', ciphertext: 'SECRET' } } });
        expect(out).toContain('encrypted');
        expect(out).not.toContain('SECRET');
    });

    it('keeps every line of a comment inside its quote', () => {
        expect(formatIncidentDecisions({ review: { ...resolved, reason_comment: 'One.\n## Two' } })).toContain('> One.\n  > ## Two');
    });

    it('does not claim there is no decision when the API sent none: it may not return them', () => {
        expect(formatIncidentDecisions({ review: null })).toContain('No decision returned');
        expect(formatIncidentDecisions({})).toContain('No decision returned');
    });
});

describe('get_incident', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('returns the decision to the assistant, in the text and in the structured result', async () => {
        const incident = {
            id: 'inc_1', risk_category: 'bullying', risk_level: 'high', confidence_score: 0.9, detected_patterns: [], source: 'text',
            status: 'resolved', created_at: '2026-12-01T00:00:00.000Z', summary: 's', review: resolved, review_history: [resolved],
        };
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(incident), { status: 200, headers: { 'content-type': 'application/json' } })));
        const server = createServer('test_key_for_registration_only_0123456789');
        const [a, b] = InMemoryTransport.createLinkedPair();
        const client = new Client({ name: 't', version: '0' });
        await Promise.all([server.connect(a), client.connect(b)]);
        const result: any = await client.callTool({ name: 'get_incident', arguments: { incident_id: 'inc_1' } });
        expect(result.content[0].text).toContain('parent_notified');
        expect(result.content[0].text).toContain('Called the family.');
        expect(result.structuredContent.result.review).toEqual(resolved);
    });
});
