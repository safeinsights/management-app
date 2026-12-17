'use client'

import { FC } from 'react'
import { Button, Divider, Group, Paper, Stack, Text, Title } from '@mantine/core'
import { SubmitConfirmationModal } from '@/components/modals/submit-confirmation-modal'
import { useRunFusionAgain } from '@/hooks/use-run-fusion-again'
import { fontWeight } from '@/theme/tokens'

type RunFusionAgainSectionProps = {
    orgSlug: string
    /** The failed run. */
    jobId: string
}

export const RunFusionAgainSection: FC<RunFusionAgainSectionProps> = ({ orgSlug, jobId }) => {
    const { isConfirming, isSubmitting, open, close, confirm } = useRunFusionAgain({ orgSlug, jobId })

    return (
        <Paper p="xxl" data-testid="run-fusion-again-section">
            <Stack gap="lg">
                <Title order={3} fz="xl" fw={fontWeight.bold}>
                    Run the code again
                </Title>
                <Divider />
                <Text>
                    If the problem was not in the code, you can run the same code again. Every Data Partner’s approval
                    is kept, so nobody has to review the code again. This run stays in the code run history.
                </Text>
                <Group>
                    <Button variant="outline" size="md" onClick={open} disabled={isSubmitting}>
                        Run again
                    </Button>
                </Group>
            </Stack>
            <SubmitConfirmationModal
                isOpen={isConfirming}
                onClose={close}
                onConfirm={confirm}
                isSubmitting={isSubmitting}
                title="Run the code again?"
                body="The approved code will start again in every Data Partner’s secure enclave. You will not be able to share outputs or feedback from the failed run afterwards."
                confirmLabel="Run again"
                confirmLoadingLabel="Starting"
            />
        </Paper>
    )
}
