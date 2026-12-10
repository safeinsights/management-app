'use client'

import { type ReactNode } from 'react'
import { Box, Divider, Group, Paper, Radio, Stack, Text } from '@mantine/core'
import type { useReviewFeedback } from '@/hooks/use-review-feedback'
import { RequiredIndicator } from '@/components/required-indicator'
import { DecisionRadio } from '@/components/study/decision-radio'
import { fieldErrorId, FieldErrorBox, radioGroupAria, useWidgetBlur } from '@/components/form-field'
import { DecisionFeedbackEditor } from './decision-feedback-editor'
import { useYjsDecisionMap } from '@/hooks/use-yjs-decision-map'
import {
    useCodeReviewFeedbackProvider,
    usePublishCodeReviewFeedbackProvider,
} from '@/lib/realtime/code-review-feedback-provider-context'
import { codeReviewFeedbackDocName } from '@/lib/collaboration-documents'
import { CODE_DECISIONS, type CodeDecision } from '@/lib/review-decision'
import { fontWeight, semanticColor } from '@/theme/tokens'

const SECTION_HEADING_ID = 'code-review-decision-heading'
export const FEEDBACK_INPUT_ID = 'code-review-feedback'
export const DECISION_GROUP_ID = 'code-review-decision-group'
// The draft decision lives in the feedback document, so it gets that document's authorization and
// submit-time delete (OTTER-947).
export const CODE_DECISION_MAP_NAME = 'codeReviewDecision'

type CodeReviewFeedbackSectionProps = {
    feedback: ReturnType<typeof useReviewFeedback>
    studyId: string
    jobId: string
    decisionValue: CodeDecision | null
    onDecisionChange: (next: CodeDecision) => void
    onDecisionRestore: (next: CodeDecision | null) => void
    onDecisionBlur: () => void
    decisionError: ReactNode
    labName: string
}

function FeedbackIntro({ labName }: { labName: string }) {
    return (
        <Text fz="md" c={semanticColor('text.primary')}>
            Share your decision and feedback with {labName} based on the evaluation criteria above. You can also request
            clarifications, flag dataset risks, or outline required changes.
        </Text>
    )
}

function FeedbackEditor({
    feedback,
    studyId,
    jobId,
}: {
    feedback: ReturnType<typeof useReviewFeedback>
    studyId: string
    jobId: string
}) {
    const publishProvider = usePublishCodeReviewFeedbackProvider()
    return (
        <DecisionFeedbackEditor
            feedback={feedback}
            studyId={studyId}
            docName={codeReviewFeedbackDocName(jobId)}
            inputId={FEEDBACK_INPUT_ID}
            ariaLabel="Code review feedback"
            contentHeight={400}
            fz="sm"
            isResizable
            onProviderReady={publishProvider}
        />
    )
}

type DecisionOption = {
    value: CodeDecision
    title: string
    description: string
    testId: string
}

const buildDecisionOptions = (labName: string): DecisionOption[] => [
    {
        value: 'approve',
        title: 'Approve and run code',
        description: `The code will run in your secure enclave and your feedback will be shared with ${labName}.`,
        testId: 'code-review-decision-approve',
    },
    {
        value: 'needs-clarification',
        title: 'Request revision',
        description: `Send the code back to ${labName} for changes or additional information.`,
        testId: 'code-review-decision-needs-clarification',
    },
]

function DecisionRadioGroup({
    value,
    onChange,
    onBlur,
    error,
    labName,
}: {
    value: CodeDecision | null
    onChange: (next: CodeDecision) => void
    onBlur: () => void
    error: ReactNode
    labName: string
}) {
    const options = buildDecisionOptions(labName)
    const handleChange = (next: string) => onChange(next as CodeDecision)
    const widgetBlur = useWidgetBlur(onBlur)
    const errorId = fieldErrorId(DECISION_GROUP_ID)

    // Boolean `error` restyles the circles without a second message (message is in FieldErrorBox).
    // aria-* also belongs here: submit-time focus lands on the inputs, and Radio.Group would
    // forward unknown props onto a roleless wrapper.
    const radioOptions = options.map((option) => (
        <DecisionRadio
            key={option.value}
            value={option.value}
            label={option.title}
            description={option.description}
            testId={option.testId}
            error={error}
            errorId={errorId}
            isProminent
        />
    ))

    return (
        // Mantine consumes Radio.Group's `id` for internal ids and never renders it, so
        // focusFirstInvalid targets this wrapper instead.
        <Box id={DECISION_GROUP_ID}>
            {/* Not Radio.Group's error prop: FieldErrorBox with isLive always mounts a node, which
                Mantine treats as permanently invalid. */}
            <Box mb={error ? 'lg' : undefined}>
                <FieldErrorBox fieldId={DECISION_GROUP_ID} error={error} isLive />
            </Box>
            {/* Blur is a bubbled focusout, so moving between radios would validate a still-empty
                group; useWidgetBlur waits for the user to leave it. */}
            <Radio.Group
                value={value ?? ''}
                onChange={handleChange}
                {...widgetBlur}
                {...radioGroupAria(SECTION_HEADING_ID)}
                name="code-review-decision"
            >
                <Stack gap="md">{radioOptions}</Stack>
            </Radio.Group>
        </Box>
    )
}

function useCodeDecisionDraft({
    value,
    onChange,
    onRestore,
}: {
    value: CodeDecision | null
    onChange: (next: CodeDecision) => void
    onRestore: (next: CodeDecision | null) => void
}) {
    const provider = useCodeReviewFeedbackProvider()
    const { pushDecision } = useYjsDecisionMap({
        provider,
        mapName: CODE_DECISION_MAP_NAME,
        decisions: CODE_DECISIONS,
        selected: value,
        onRestore,
    })
    return (next: CodeDecision) => {
        onChange(next)
        pushDecision(next)
    }
}

export function CodeReviewFeedbackSection({
    feedback,
    studyId,
    jobId,
    decisionValue,
    onDecisionChange,
    onDecisionRestore,
    onDecisionBlur,
    decisionError,
    labName,
}: CodeReviewFeedbackSectionProps) {
    const handleDecisionChange = useCodeDecisionDraft({
        value: decisionValue,
        onChange: onDecisionChange,
        onRestore: onDecisionRestore,
    })
    return (
        <Paper p="xxl" data-testid="code-review-section">
            <Stack gap="lg">
                <Group gap="xxs" align="center">
                    <Text id={SECTION_HEADING_ID} fz="xl" fw={fontWeight.bold} c={semanticColor('text.primary')}>
                        Decision
                    </Text>
                    <RequiredIndicator fz="xl" fw={fontWeight.bold} />
                </Group>
                <Divider />
                <FeedbackIntro labName={labName} />
                <FeedbackEditor feedback={feedback} studyId={studyId} jobId={jobId} />
                <DecisionRadioGroup
                    value={decisionValue}
                    onChange={handleDecisionChange}
                    onBlur={onDecisionBlur}
                    error={decisionError}
                    labName={labName}
                />
            </Stack>
        </Paper>
    )
}
