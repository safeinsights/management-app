'use client'

import { useState, type FC, type ReactNode } from 'react'
import { Accordion, Badge, Divider, Group, Stack, Text } from '@mantine/core'
import { CaretRightIcon, CaretUpIcon, PlayIcon, QuestionIcon } from '@phosphor-icons/react/dist/ssr'
import { useMarkSeenOnce } from '@/hooks/use-mark-seen-once'
import { markSubmitCodeFaqSeenAction } from '@/server/actions/submit-code-faq.actions'
import { MainFileTemplateCopy } from './main-file-template-copy'
import { OnboardingVideo } from './onboarding-video'
import { fontWeight, semanticColor } from '@/theme/tokens'

const FAQ_ITEM_VALUE = 'submit-code-faq'
const FAQ_HEADER = 'New to SafeInsights IDE? Start here.'

const QUESTION_ICON_SIZE = 16
/** Figma `body/sm` and `label/md` are both 14px here. */
const SECTION_FONT_SIZE = 'sm'

type FaqEntry = {
    question: string
    answer: ReactNode
}

/**
 * A function of the Data Partner rather than a constant: three of the answers name them. Two
 * interpolate the name; "What is example data?" deliberately says "a Data Partner" in the
 * generic, which is how the card words it.
 */
const submitCodeEntries = (dataPartnerName: string): FaqEntry[] => [
    {
        question: 'What is the SafeInsights IDE?',
        answer: 'It is a research workspace built on VS Code. You can explore preloaded example data, build and test code with the same libraries as a Data Partner’s secure enclave, ask an AI assistant about the datasets, and preview your outputs. Because previews run on example data, they confirm your code works, not what your findings will be.',
    },
    {
        question: 'Who can use the SafeInsights IDE for a study?',
        answer: 'Each study’s IDE is assigned to the first person who launches it. Once launched, access cannot be shared or transferred. Confirm with your team who will be coding before anyone launches the IDE. If the assigned person becomes unavailable, contact support to discuss your options.',
    },
    {
        question: 'What is example data?',
        answer: 'It is an example dataset from a Data Partner that mirrors the structure of the real data in their secure enclave but uses made-up values. You can test your code against it safely, without accessing real data or using an enclave run. Because the values are not real, your example outputs will be different from your actual findings.',
    },
    {
        question: 'What is the main file?',
        answer: 'It is the file that runs first in the secure enclave. It can call other files in your study. Select your main file before submitting.',
    },
    {
        question: 'What is the main file template?',
        answer: <MainFileTemplateCopy dataPartnerName={dataPartnerName} />,
    },
    {
        question: 'Is my work saved if I close this tab or the IDE?',
        answer: 'Yes. Your work is automatically saved here in your study’s workspace, so you can safely log out or close either the SI tab or IDE tab and pick up right where you left off.',
    },
    {
        question: 'What happens after I submit my code?',
        answer: `${dataPartnerName} will review your code before it runs in their secure enclave against real data. Once the analysis is complete, ${dataPartnerName} will review the outputs and share them with you. You will receive an email when your outputs are available.`,
    },
]

const ExploreTemplateAnswer: FC<{ dataPartnerName: string }> = ({ dataPartnerName }) => (
    <>
        A template from {dataPartnerName} that connects to their dataset. It is listed below and is preloaded as the
        starting point when clicking{' '}
        <Text span inherit fw={fontWeight.semibold}>
            Launch IDE
        </Text>
        . Leave the fixed setup code unchanged, or the code will not work correctly. The rest is a working example with
        reference notes that can be edited or replaced.
    </>
)

// Explore example data runs before the proposal is submitted, so its answers speak to that stage.
const exploreEntries = (dataPartnerName: string): FaqEntry[] => [
    {
        question: 'What is the SafeInsights IDE?',
        answer: 'A research workspace built on VS Code. Use it to explore preloaded example data, build and test code (with the same libraries as a Data Partner’s secure enclave), ask an AI assistant, and preview outputs. Because code runs on example data, previews confirm the code works, not what the actual findings will be.',
    },
    {
        question: 'Who can use the SafeInsights IDE for a study?',
        answer: 'Each study’s IDE is assigned to the first person who launches it, and this single-user access carries over to the code page as well. Once launched, access cannot be shared or transferred. If working with a group, confirm who will be coding before anyone launches the IDE. If the assigned person becomes unavailable, contact support to discuss options.',
    },
    {
        question: 'What is example data?',
        answer: 'A dataset from a Data Partner that mirrors the structure of the real data in their secure enclave but uses made-up values. Code can be tested against it safely, without accessing real data or using an enclave run. Because the values are not real, example outputs will differ from actual findings.',
    },
    {
        question: 'How can example data be explored?',
        answer: 'Example data is already loaded in the IDE, but it cannot be viewed directly. Query it with code to explore its structure and values.',
    },
    {
        question: 'When can code run on the full dataset?',
        answer: `Right now, code runs on example data. It can run on the full dataset after ${dataPartnerName} approves the proposal and code.`,
    },
    {
        question: 'What happens to the code after the proposal is submitted?',
        answer: 'All files stay available after the proposal is submitted. Once the proposal is approved, move to the next step and continue from the exact same point.',
    },
    {
        question: 'What is the main file template?',
        answer: <ExploreTemplateAnswer dataPartnerName={dataPartnerName} />,
    },
    {
        question: 'Is work saved after closing this tab or the IDE?',
        answer: "Yes. All progress is automatically saved in the study's workspace, so it is safe to log out or close either the SafeInsights tab or IDE tab and pick up from the same point.",
    },
]

export type FaqContext = 'submit-code' | 'explore'

const FAQ_ENTRIES: Record<FaqContext, (dataPartnerName: string) => FaqEntry[]> = {
    'submit-code': submitCodeEntries,
    explore: exploreEntries,
}

const FaqSection: FC<FaqEntry> = ({ question, answer }) => (
    // Keyed on the question so a test can pair a heading with its own answer without walking the
    // DOM; the two are separate nodes, and the template answer is split by an emphasised span.
    <Stack gap={0} data-testid={`faq-section-${question}`}>
        <Text
            fz={SECTION_FONT_SIZE}
            fw={fontWeight.bold}
            lh="var(--si-line-height-tight)"
            c={semanticColor('text.primary')}
        >
            {question}
        </Text>
        <Text fz={SECTION_FONT_SIZE} c={semanticColor('text.primary')}>
            {answer}
        </Text>
    </Stack>
)

// Static, per Figma: no focus or hover state. Rendered as a span because it sits inside the
// accordion control's <button>, which makes its text part of the button's accessible name.
const VideoDurationBadge: FC<{ minutes: number | null }> = ({ minutes }) => {
    if (minutes === null) return null

    return (
        <Badge
            component="span"
            leftSection={<PlayIcon size={10} weight="fill" aria-hidden />}
            radius="xs"
            fz="var(--si-font-size-10)"
            bg={semanticColor('highlight.bg.light')}
            c={semanticColor('highlight.text')}
            data-testid="video-duration-badge"
        >
            {minutes} min video
        </Badge>
    )
}

type SubmitCodeFaqProps = {
    dataPartnerName: string
    /**
     * True only the first time a researcher meets this FAQ, on Submit code or Explore example data,
     * across any study: both places share one record, so it opens once.
     */
    isFirstVisit: boolean
    videoDurationMinutes: number | null
    context?: FaqContext
}

export const SubmitCodeFaq: FC<SubmitCodeFaqProps> = ({
    dataPartnerName,
    isFirstVisit,
    videoDurationMinutes,
    context = 'submit-code',
}) => {
    const [openValue, setOpenValue] = useState<string | null>(isFirstVisit ? FAQ_ITEM_VALUE : null)
    useMarkSeenOnce(isFirstVisit, () => markSubmitCodeFaqSeenAction())

    const entries = FAQ_ENTRIES[context](dataPartnerName)
    // caretRight collapsed, caretUp expanded, per the card. Mantine's own rotation turns a chevron
    // through 180°, which would point the collapsed caret left, hence swapping the icon instead.
    const chevron = openValue ? (
        <CaretUpIcon size={QUESTION_ICON_SIZE} color={semanticColor('info.text')} />
    ) : (
        <CaretRightIcon size={QUESTION_ICON_SIZE} color={semanticColor('info.text')} />
    )

    return (
        <Accordion
            value={openValue}
            onChange={setOpenValue}
            chevron={chevron}
            disableChevronRotation
            variant="contained"
            radius="md"
            data-testid="submit-code-faq"
        >
            <Accordion.Item value={FAQ_ITEM_VALUE} bd={`1px solid ${semanticColor('border.default')}`}>
                <Accordion.Control
                    bg={semanticColor('surface.page')}
                    icon={<QuestionIcon size={QUESTION_ICON_SIZE} weight="fill" color={semanticColor('info.text')} />}
                >
                    <Group gap="md" wrap="nowrap">
                        <Text component="span" fw={fontWeight.semibold} c={semanticColor('text.primary')}>
                            {FAQ_HEADER}
                        </Text>
                        <VideoDurationBadge minutes={videoDurationMinutes} />
                    </Group>
                </Accordion.Control>
                {/* Figma separates the open header from the body; collapsed, the item border already closes it. */}
                <Divider display={openValue ? undefined : 'none'} />
                <Accordion.Panel bg={semanticColor('brand.accentalpha')}>
                    {/* With the theme's 16px content padding, Figma's 40px side padding for the FAQ body. */}
                    <Stack gap="md" px="lg">
                        <OnboardingVideo isVisible={openValue !== null} />
                        <Divider />
                        {entries.map((entry) => (
                            <FaqSection key={entry.question} {...entry} />
                        ))}
                    </Stack>
                </Accordion.Panel>
            </Accordion.Item>
        </Accordion>
    )
}
