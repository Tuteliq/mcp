import { describe, it, expect } from 'vitest';
import { DATA_HANDLING_NOTE } from './WidgetShell';

/**
 * Every result card carries this line, so it may only say what holds for every
 * customer. End-to-end encryption is available but starts when a customer
 * registers a key, and an audit under way is not a certificate.
 */
describe('the data-handling note on every card', () => {
    it('claims end-to-end encryption for nobody who has not set it up', () => {
        expect(DATA_HANDLING_NOTE).not.toMatch(/end-to-end/i);
        expect(DATA_HANDLING_NOTE).toMatch(/encrypted in transit and at rest/i);
    });

    it('says the audits are in progress, never that we are certified, compliant or aligned', () => {
        expect(DATA_HANDLING_NOTE).toMatch(/SOC 2 and ISO 27001 audits in progress/);
        expect(DATA_HANDLING_NOTE).not.toMatch(/certified|compliant|aligned/i);
    });
});
