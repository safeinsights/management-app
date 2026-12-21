import type { FC } from 'react'
import { Text } from '@mantine/core'
import { fontWeight } from '@/theme/tokens'

/**
 * Shared by the FAQ answer and the Template badge's hover card, which OTTER-693 gives identical
 * copy. A fragment rather than its own Text: the two callers set the size differently.
 */
export const MainFileTemplateCopy: FC<{ dataPartnerName: string }> = ({ dataPartnerName }) => (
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
