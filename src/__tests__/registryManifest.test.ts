import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { getTransportMode } from '../transport.js';

/**
 * A client that installs from the MCP Registry starts the package with the
 * environment server.json lists and nothing else, so that alone has to start
 * the transport server.json declares.
 */
const manifest = JSON.parse(readFileSync(new URL('../../server.json', import.meta.url), 'utf8'));

describe('server.json', () => {
    afterEach(() => vi.unstubAllEnvs());

    it('starts the transport it declares', () => {
        const [entry] = manifest.packages;
        vi.stubEnv('TUTELIQ_MCP_TRANSPORT', undefined);
        for (const { name, value } of entry.environmentVariables) if (value !== undefined) vi.stubEnv(name, value);
        expect(entry.transport.type).toBe('stdio');
        expect(getTransportMode()).toBe(entry.transport.type);
    });
});
