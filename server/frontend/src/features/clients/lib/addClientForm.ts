import type { InboundForm, OutboundForm } from '../components/add-client/useAddClientForm';

/**
 * Whether leaving the add-client flow now would throw something away. The connection mode
 * alone does not count: it is one click to choose again. A field of the branch that is not
 * on screen does -- going back to it finds the value still there, so it is not gone yet.
 */
export const hasAddClientInput = (inbound: InboundForm, outbound: OutboundForm): boolean =>
    [...Object.values(inbound), ...Object.values(outbound)].some((value) => value.trim() !== '');
