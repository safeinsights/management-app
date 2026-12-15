'use client'

import { useEffect, useMutation, useState } from '@/common'
import {
    appendCompanionResult,
    isWaitingForAnswer,
    type CompanionMessage,
    type CompanionTurn,
} from '@/lib/semgrep-rulesets/companion'
import type { RulesetDraftFile } from '@/lib/semgrep-rulesets/schemas'
import { advanceSemgrepRuleCompanionAction } from '@/server/actions/semgrep-rule-companion.actions'
import { useRef } from 'react'

type EditorDraft = Pick<CompanionTurn, 'files' | 'scratchFiles'>

const request = (text: string): CompanionMessage => ({ role: 'user', content: [{ type: 'text', text }] })

export function useRuleCompanion(draft: EditorDraft, onAccept: (file: RulesetDraftFile) => void) {
    const [messages, setMessages] = useState<CompanionMessage[]>([])
    const [proposedFiles, setProposedFiles] = useState<RulesetDraftFile[]>([])
    const { mutate, isPending, error, reset } = useMutation({ mutationFn: advanceSemgrepRuleCompanionAction })

    // A request takes many hops and the admin can edit meanwhile, so each hop sends the files as they are then.
    const latestDraft = useRef(draft)
    useEffect(() => {
        latestDraft.current = draft
    })

    // The callback is on mutate, not on the hook, so that the hops stop when the page is left.
    const advance = (turn: CompanionTurn) =>
        mutate(turn, {
            onSuccess: (result) => {
                const next = appendCompanionResult(turn, result)
                setMessages(next.messages)
                setProposedFiles(next.proposedFiles)
                if (!result.done) advance({ ...next, ...latestDraft.current })
            },
        })

    const send = (text: string) => {
        const next = [...messages, request(text)]
        setMessages(next)
        advance({ ...draft, messages: next, proposedFiles })
    }

    const dropProposal = (path: string) => setProposedFiles((current) => current.filter((file) => file.path !== path))

    return {
        messages,
        proposedFiles,
        isPending,
        error,
        // A hop failed: the chat still waits for an answer, and a new request cannot follow an open tool call.
        isStalled: !isPending && messages.length > 0 && isWaitingForAnswer(messages.at(-1)!),
        send,
        retry: () => advance({ ...draft, messages, proposedFiles }),
        newChat: () => {
            setMessages([])
            reset()
        },
        accept: (file: RulesetDraftFile) => {
            onAccept(file)
            dropProposal(file.path)
        },
        reject: dropProposal,
    }
}
