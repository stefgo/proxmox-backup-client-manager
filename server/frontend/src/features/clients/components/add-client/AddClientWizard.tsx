import { useCallback, useState } from 'react';
import { KeyRound, X } from 'lucide-react';
import { ActionButton, Card, Wizard, WizardStep } from '@stefgo/react-ui-components';
import { CONNECTION_MODE, type CreatedInboundClient } from '@pbcm/shared';
import { api } from '../../../../lib/api';
import { createInboundClient } from '../../../../queries/clients';
import { useAddClientForm, isInboundComplete, isTargetAddressInvalid } from './useAddClientForm';
import { StepConnectionMode } from './steps/StepConnectionMode';
import { StepInboundDetails } from './steps/StepInboundDetails';
import { RegistrationTokenModal } from '../RegistrationTokenModal';
import { StepOutboundDetails } from './steps/StepOutboundDetails';
import { HeaderBreadcrumb } from '../../../app/HeaderBreadcrumb';
import { useUnsavedChangesGuard } from '../../../../hooks/useUnsavedChangesGuard';
import { paths } from '../../../../lib/paths';
import { hasAddClientInput } from '../../lib/addClientForm';

interface AddClientWizardProps {
    /** A client was created and the list should catch up. */
    onCreated: () => void;
}

/**
 * Adds a client, in steps, starting with the decision that cannot be revised.
 *
 * The whole wizard is about one thing: how the server and this agent reach each
 * other. An SSH tunnel is not part of it — that is the route to the PBS, it can
 * be set up, changed and removed at any time, and it is offered from the client
 * list for clients of either mode.
 *
 * Lives in the dashboard's work area rather than in a modal, the same in-place
 * swap the client and repository editors use.
 *
 * The flow forks after step 1, so the step index is controlled here rather than
 * left to the `Wizard`: swapping the step array is the branch, and only this
 * component knows it happened.
 *
 * All form state lives in `useAddClientForm`, one level above the steps —
 * `Wizard` renders the current step alone, so a step holding its own inputs
 * would lose them on the way back.
 *
 * Leaving is a navigation to the client list, the flow's parent in the route tree, and
 * asks first once anything has been entered (`useUnsavedChangesGuard`) — Escape, the
 * header's button, Cancel and the sidebar alike.
 */
export const AddClientWizard = ({ onCreated }: AddClientWizardProps) => {
    const { mode, setMode, inbound, patchInbound, outbound, patchOutbound } = useAddClientForm();
    const [index, setIndex] = useState(0);
    const [creating, setCreating] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [created, setCreated] = useState<CreatedInboundClient | null>(null);

    // Escape is used up while the token is on screen: that dialog refuses Escape of its
    // own accord, because the token is shown exactly once.
    const hasToken = created !== null;
    const holdOnEscape = useCallback(() => hasToken, [hasToken]);
    // Once the client exists the fields have done their work; there is nothing left to lose.
    const { close, leave } = useUnsavedChangesGuard(hasAddClientInput(inbound, outbound) && !hasToken, 'newClient', {
        onEscape: holdOnEscape,
    });

    /**
     * Creates the inbound client, which then waits for its agent, and its registration
     * token — the inbound flow's create step.
     *
     * It lives here and not in a step because it is the wizard's terminal
     * action: the token comes back once, goes into the dialog, and the form
     * behind it is done. A step that created the client on entry would create a
     * second one on every remount.
     */
    const handleCreateInbound = async () => {
        setCreating(true);
        setError(null);
        try {
            setCreated(
                await createInboundClient({
                    displayName: inbound.displayName.trim(),
                    inboundAllowedIp: inbound.allowedIp.trim() || undefined,
                }),
            );
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
        } finally {
            setCreating(false);
        }
    };

    /**
     * Creates the outbound client: the server dials the agent, registers, and the row
     * exists. Nothing to test beforehand — the registration handshake is the test.
     */
    const handleCreateOutbound = async () => {
        setCreating(true);
        setError(null);
        try {
            await api.post(
                '/api/v1/clients/outbound',
                {
                    hostname: outbound.hostname.trim() || undefined,
                    outboundTargetAddress: outbound.targetAddress.trim(),
                    registrationSecret: outbound.registrationSecret.trim(),
                },
                undefined,
                { fallback: 'Failed to create client' },
            );
            onCreated();
            leave();
        } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
        } finally {
            setCreating(false);
        }
    };


    const modeStep: WizardStep = {
        id: 'mode',
        label: 'Connection',
        description: 'Which side dials',
        canContinue: !!mode,
        content: <StepConnectionMode mode={mode} onModeChange={setMode} />,
    };

    const inboundSteps: WizardStep[] = [
        {
            id: 'inbound-details',
            label: 'Agent',
            description: 'Name and token',
            canContinue: isInboundComplete(inbound),
            content: <StepInboundDetails form={inbound} onPatch={patchInbound} error={error} />,
        },
    ];

    const outboundSteps: WizardStep[] = [
        {
            id: 'outbound-details',
            label: 'Agent',
            description: 'Where to dial',
            canContinue:
                !!outbound.targetAddress.trim() &&
                !isTargetAddressInvalid(outbound.targetAddress) &&
                !!outbound.registrationSecret.trim(),
            content: (
                <StepOutboundDetails form={outbound} onPatch={patchOutbound} error={error} />
            ),
        },
    ];

    const steps: WizardStep[] = [
        modeStep,
        ...(mode === CONNECTION_MODE.INBOUND
            ? inboundSteps
            : mode === CONNECTION_MODE.OUTBOUND
              ? outboundSteps
              : []),
    ];

    // Going back to step 1 and picking the other mode swaps the array under the index,
    // which is controlled here — so clamp rather than let it point past the end.
    const safeIndex = Math.min(index, steps.length - 1);

    return (
        <Card
            className="flex flex-col"
            title={<HeaderBreadcrumb current="Add Client">Add Client</HeaderBreadcrumb>}
            action={<ActionButton icon={X} tooltip="Cancel" onClick={close} />}
            classNames={{ header: 'py-6 px-7' }}
        >
            <Wizard
                steps={steps}
                value={safeIndex}
                onChange={setIndex}
                onCancel={close}
                onFinish={mode === CONNECTION_MODE.INBOUND ? handleCreateInbound : handleCreateOutbound}
                finishLabel={mode === CONNECTION_MODE.INBOUND ? 'Add Client & Generate Token' : 'Create'}
                finishIcon={KeyRound}
                isFinishing={creating}
            />

            {/* The client and its token exist on the server from here on — the dialog
                is the only place the token is ever shown in full, so closing it ends the
                flow, on the new client's page. It replaces the wizard in the history: Back
                from there goes to the list, not into a wizard whose token is gone. */}
            {created && (
                <RegistrationTokenModal
                    token={created.token}
                    expiresAt={created.expiresAt}
                    onClose={() => leave(paths.client(created.id), { replace: true })}
                />
            )}
        </Card>
    );
};
