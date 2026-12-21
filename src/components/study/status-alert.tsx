import type { FC, ReactNode } from 'react'
import { Alert, type AlertProps, Text } from '@mantine/core'
import { CheckCircleIcon, InfoIcon, WarningCircleIcon } from '@phosphor-icons/react/dist/ssr'
import { LocalDateTime } from '@/components/local-date-time'
import { fontWeight, semanticColor } from '@/theme/tokens'

export const STATUS_ALERT_SEPARATOR = '•'

// For notices that are on the page from the start. Mantine's default role="alert" would talk over
// the route-title announcement (OTTER-1019, OTTER-1101). An error that appears after an action keeps
// role="alert".
export const StaticAlert: FC<AlertProps> = (props) => <Alert role="note" {...props} />

export const statusAlertTitle = (title: string, at: Date | string | null | undefined): ReactNode =>
    at ? (
        <>
            {title}
            <LocalDateTime value={at} prefix={` ${STATUS_ALERT_SEPARATOR} `} />
        </>
    ) : (
        title
    )

export const STATUS_ALERT_VARIANT = {
    informative: 'informative',
    action: 'action',
    success: 'success',
    decline: 'decline',
} as const

export type StatusAlertVariant = (typeof STATUS_ALERT_VARIANT)[keyof typeof STATUS_ALERT_VARIANT]

type StatusAlertProps = {
    variant: StatusAlertVariant
    /** Optional: a banner whose lead-in runs inline puts it in `children` instead. */
    title?: ReactNode
    children: ReactNode
    /** Polite live region (OTTER-696). Callers must render ONE StatusAlert whose props change;
     * a remount drops the announcement. */
    announce?: boolean
    /** Adds the dismiss button. */
    onClose?: () => void
}

// Each variant is the Figma Alert's light status pair: status/*/bg-light under status/*/text-icon.
const VARIANTS = {
    informative: { bg: semanticColor('info.bg.light'), accent: semanticColor('info.text'), Icon: InfoIcon },
    action: { bg: semanticColor('warning.bg.light'), accent: semanticColor('warning.text'), Icon: WarningCircleIcon },
    success: { bg: semanticColor('success.bg.light'), accent: semanticColor('success.text'), Icon: CheckCircleIcon },
    decline: { bg: semanticColor('error.bg.light'), accent: semanticColor('error.text'), Icon: WarningCircleIcon },
} satisfies Record<StatusAlertVariant, { bg: string; accent: string; Icon: typeof InfoIcon }>

// aria-atomic so the swap is read as one banner (title AND body), not just the changed title.
const announceProps = { role: 'status', 'aria-live': 'polite', 'aria-atomic': 'true' } as const

export function StatusAlert({ variant, title, children, announce = false, onClose }: StatusAlertProps) {
    const { bg, accent, Icon } = VARIANTS[variant]
    const ariaProps = announce ? announceProps : ({ role: 'region' } as const)
    return (
        <StaticAlert
            variant="light"
            radius={0}
            bg={bg}
            c={accent}
            icon={<Icon size={20} weight="fill" />}
            data-testid="status-alert"
            data-variant={variant}
            title={
                title && (
                    <Text span fz="sm" fw={fontWeight.bold} c={accent}>
                        {title}
                    </Text>
                )
            }
            withCloseButton={!!onClose}
            onClose={onClose}
            closeButtonLabel="Dismiss"
            {...ariaProps}
        >
            <Text fz="sm" c={semanticColor('text.primary')}>
                {children}
            </Text>
        </StaticAlert>
    )
}
