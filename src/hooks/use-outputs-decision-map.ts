'use client'

import { HocuspocusProvider } from '@hocuspocus/provider'
import { useYjsDecisionMap } from '@/hooks/use-yjs-decision-map'
import { OUTPUTS_DECISIONS, type OutputsDecision } from '@/lib/outputs-review'

// The draft decision shares the feedback text's document, and so its authorization and submit-time teardown
// (OTTER-758).
const DECISION_MAP_NAME = 'outputsDecision'

type Args = {
    provider: HocuspocusProvider | null
    selected: OutputsDecision | null
    onRestore: (decision: OutputsDecision | null) => void
}

export function useOutputsDecisionMap({ provider, selected, onRestore }: Args) {
    return useYjsDecisionMap({
        provider,
        mapName: DECISION_MAP_NAME,
        decisions: OUTPUTS_DECISIONS,
        selected,
        onRestore,
    })
}
