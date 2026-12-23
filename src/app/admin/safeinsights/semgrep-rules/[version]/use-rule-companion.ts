'use client'

import { useEffect, useMutation, useState } from '@/common'
import {
    appendCompanionResult,
    isWaitingForAnswer,
    type CompanionMessage,
    type CompanionTurn,
} from '@/lib/semgrep-rulesets/companion'
import { isScratchDirPath, SCRATCH_DIR, type RulesetDraftFile } from '@/lib/semgrep-rulesets/schemas'
import { advanceSemgrepRuleCompanionAction } from '@/server/actions/semgrep-rule-companion.actions'
import { useRef } from 'react'
import { distinctPaths } from '../../../../../../services/semgrep-runner/protocol'

type EditorDraft = Pick<CompanionTurn, 'files' | 'scratchFiles'>

// The editor content each pending proposal was made from; null for a new file.
type ProposalBases = Record<string, string | null>

const request = (text: string): CompanionMessage => ({ role: 'user', content: [{ type: 'text', text }] })

const without = <T>(record: Record<string, T>, path: string) =>
    Object.fromEntries(Object.entries(record).filter(([key]) => key !== path))

// A later edit of a pending proposal builds on that proposal, so its base stays the first one.
export function proposalBases(
    previous: ProposalBases,
    turnFiles: RulesetDraftFile[],
    proposedFiles: RulesetDraftFile[],
): ProposalBases {
    return Object.fromEntries(
        proposedFiles.map(({ path }) => [
            path,
            path in previous ? previous[path] : (turnFiles.find((file) => file.path === path)?.content ?? null),
        ]),
    )
}

const isStale = (proposal: RulesetDraftFile, files: RulesetDraftFile[], base: string | null | undefined) =>
    base !== undefined && (files.find((file) => file.path === proposal.path)?.content ?? null) !== base

// A new request starts a proposal round. A proposal made from content the admin has changed since is
// dropped, so Claude edits the file as it is now and its next proposal takes a new base.
export function startProposalRound(
    proposedFiles: RulesetDraftFile[],
    files: RulesetDraftFile[],
    bases: ProposalBases,
): { proposedFiles: RulesetDraftFile[]; bases: ProposalBases } {
    const fresh = proposedFiles.filter((proposal) => !isStale(proposal, files, bases[proposal.path]))
    return { proposedFiles: fresh, bases: proposalBases({}, files, fresh) }
}

// The admin can edit while Claude works, so a proposal is checked again against the files as they are now.
export function acceptProblem(
    proposal: RulesetDraftFile,
    files: RulesetDraftFile[],
    base: string | null | undefined,
): string | null {
    if (isScratchDirPath(proposal.path)) return `${SCRATCH_DIR}/ is kept for test files`
    const others = files.filter((file) => file.path !== proposal.path)
    if (!distinctPaths([...others, proposal])) {
        return `${proposal.path} cannot be added: a folder in its path is now a file, or it is now a folder`
    }
    if (isStale(proposal, files, base)) {
        return `${proposal.path} changed after Claude proposed this edit. Ask Claude to propose it again.`
    }
    return null
}

export function useRuleCompanion(draft: EditorDraft, onAccept: (file: RulesetDraftFile) => void) {
    const [messages, setMessages] = useState<CompanionMessage[]>([])
    const [proposedFiles, setProposedFiles] = useState<RulesetDraftFile[]>([])
    const [bases, setBases] = useState<ProposalBases>({})
    const [acceptErrors, setAcceptErrors] = useState<Record<string, string>>({})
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
                setBases((current) => proposalBases(current, turn.files, next.proposedFiles))
                setAcceptErrors({})
                if (!result.done) advance({ ...next, ...latestDraft.current })
            },
        })

    const send = (text: string) => {
        const next = [...messages, request(text)]
        const round = startProposalRound(proposedFiles, draft.files, bases)
        setMessages(next)
        setProposedFiles(round.proposedFiles)
        setBases(round.bases)
        setAcceptErrors({})
        advance({ ...draft, messages: next, proposedFiles: round.proposedFiles })
    }

    const dropProposal = (path: string) => {
        setProposedFiles((current) => current.filter((file) => file.path !== path))
        setBases((current) => without(current, path))
        setAcceptErrors((current) => without(current, path))
    }

    const accept = (file: RulesetDraftFile) => {
        const problem = acceptProblem(file, draft.files, bases[file.path])
        if (problem) {
            setAcceptErrors((current) => ({ ...current, [file.path]: problem }))
            return
        }
        onAccept(file)
        dropProposal(file.path)
    }

    return {
        messages,
        proposedFiles,
        acceptErrors,
        isPending,
        error,
        // A hop failed: the chat still waits for an answer, and a new request cannot follow an open tool call.
        isStalled: !isPending && messages.length > 0 && isWaitingForAnswer(messages.at(-1)!),
        send,
        retry: () => advance({ ...draft, messages, proposedFiles }),
        newChat: () => {
            setMessages([])
            setProposedFiles([])
            setBases({})
            setAcceptErrors({})
            reset()
        },
        accept,
        reject: dropProposal,
    }
}
