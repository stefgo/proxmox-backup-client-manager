import { describe, expect, it } from 'vitest';
import type { InboundForm, OutboundForm } from '../components/add-client/useAddClientForm';
import { hasAddClientInput } from './addClientForm';

const inbound = (changes: Partial<InboundForm> = {}): InboundForm => ({ displayName: '', allowedIp: '', ...changes });
const outbound = (changes: Partial<OutboundForm> = {}): OutboundForm => ({
    hostname: '',
    targetAddress: '',
    registrationSecret: '',
    ...changes,
});

describe('hasAddClientInput', () => {
    it('is false for the flow as it opens', () => {
        expect(hasAddClientInput(inbound(), outbound())).toBe(false);
    });

    it('does not count whitespace', () => {
        expect(hasAddClientInput(inbound({ displayName: '  ' }), outbound({ targetAddress: ' ' }))).toBe(false);
    });

    it('counts every field of the inbound branch', () => {
        for (const key of ['displayName', 'allowedIp'] as const) {
            expect(hasAddClientInput(inbound({ [key]: 'x' }), outbound())).toBe(true);
        }
    });

    // The other branch is off screen after the mode is switched back, but not gone.
    it('counts every field of the outbound branch', () => {
        for (const key of ['hostname', 'targetAddress', 'registrationSecret'] as const) {
            expect(hasAddClientInput(inbound(), outbound({ [key]: 'x' }))).toBe(true);
        }
    });
});
