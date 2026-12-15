'use client'

import { ActionIcon, Divider, Group, Paper, TextInput, Tooltip } from '@mantine/core'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import {
    CheckIcon,
    XIcon,
    TextBIcon,
    TextItalicIcon,
    TextUnderlineIcon,
    LinkIcon,
    ListBulletsIcon,
    ListNumbersIcon,
    TextIndentIcon,
    TextOutdentIcon,
} from '@phosphor-icons/react/dist/ssr'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
    $getSelection,
    $isRangeSelection,
    FORMAT_TEXT_COMMAND,
    INDENT_CONTENT_COMMAND,
    OUTDENT_CONTENT_COMMAND,
    SELECTION_CHANGE_COMMAND,
    COMMAND_PRIORITY_LOW,
    TextFormatType,
} from 'lexical'
import { $isLinkNode, TOGGLE_LINK_COMMAND } from '@lexical/link'
import { semanticColor } from '@/theme/tokens'
import { isValidUrl } from './config'
import { OPEN_LINK_CARD_COMMAND } from './link-card-node'
import {
    INSERT_ORDERED_LIST_COMMAND,
    INSERT_UNORDERED_LIST_COMMAND,
    REMOVE_LIST_COMMAND,
    $isListNode,
    ListNode,
} from '@lexical/list'
import { $getNearestNodeOfType, mergeRegister } from '@lexical/utils'

interface FormatState {
    isBold: boolean
    isItalic: boolean
    isUnderline: boolean
    isLink: boolean
    listType: 'bullet' | 'number' | null
}

function useLinkEditor(editor: ReturnType<typeof useLexicalComposerContext>[0]) {
    const [isEditing, setIsEditing] = useState(false)
    const [url, setUrl] = useState('')
    const inputRef = useRef<HTMLInputElement>(null)

    const openLinkEditor = useCallback((currentUrl: string | null) => {
        setUrl(currentUrl ?? 'https://')
        setIsEditing(true)
        setTimeout(() => inputRef.current?.focus(), 0)
    }, [])

    const submitLink = useCallback(() => {
        const trimmed = url.trim()
        if (trimmed && isValidUrl(trimmed)) {
            editor.dispatchCommand(TOGGLE_LINK_COMMAND, trimmed)
        } else {
            editor.dispatchCommand(TOGGLE_LINK_COMMAND, null)
        }
        setIsEditing(false)
        editor.focus()
    }, [editor, url])

    const cancelLink = useCallback(() => {
        setIsEditing(false)
        editor.focus()
    }, [editor])

    // submitLink moves focus into the editor during this keydown, so Enter's default action would
    // land there and replace the selection with a new paragraph (OTTER-1055).
    const handleKeyDown = useCallback(
        (event: React.KeyboardEvent<HTMLInputElement>) => {
            if (event.key === 'Enter') {
                event.preventDefault()
                submitLink()
            }
            if (event.key === 'Escape') cancelLink()
        },
        [submitLink, cancelLink],
    )

    return { isEditing, url, setUrl, inputRef, openLinkEditor, submitLink, cancelLink, handleKeyDown }
}

export const Toolbar = () => {
    const [editor] = useLexicalComposerContext()
    const [formatState, setFormatState] = useState<FormatState>({
        isBold: false,
        isItalic: false,
        isUnderline: false,
        isLink: false,
        listType: null,
    })

    const linkEditor = useLinkEditor(editor)

    const updateToolbar = useCallback(() => {
        const selection = $getSelection()

        if (!$isRangeSelection(selection)) {
            setFormatState({ isBold: false, isItalic: false, isUnderline: false, isLink: false, listType: null })
            return
        }

        const anchorNode = selection.anchor.getNode()
        const parent = anchorNode.getParent()

        setFormatState({
            isBold: selection.hasFormat('bold'),
            isItalic: selection.hasFormat('italic'),
            isUnderline: selection.hasFormat('underline'),
            isLink: $isLinkNode(parent) || $isLinkNode(anchorNode),
            listType: (() => {
                const listNode = $getNearestNodeOfType(anchorNode, ListNode)
                if (!listNode || !$isListNode(listNode)) return null
                return listNode.getListType() === 'number' ? 'number' : 'bullet'
            })(),
        })
    }, [])

    useEffect(() => {
        return mergeRegister(
            editor.registerUpdateListener(({ editorState }) => {
                editorState.read(() => {
                    updateToolbar()
                })
            }),
            editor.registerCommand(
                SELECTION_CHANGE_COMMAND,
                () => {
                    updateToolbar()
                    return false
                },
                COMMAND_PRIORITY_LOW,
            ),
        )
    }, [editor, updateToolbar])

    // Lexical re-renders the surface a command touched, dropping the caret and DOM focus, which
    // the container's blur validation reads as "left the field incomplete" (OTTER-647).
    const runOnEditor = (dispatch: () => void) => {
        dispatch()
        editor.focus()
    }

    const formatText = (format: TextFormatType) => {
        runOnEditor(() => editor.dispatchCommand(FORMAT_TEXT_COMMAND, format))
    }

    // Unlinking dispatches after the read closes, through runOnEditor; opening the link editor is
    // the one command that should move focus (OTTER-647).
    const toggleLink = () => {
        // The hover card owns an existing link, and this is the keyboard route into it. It also
        // knows the caret Lexical moves off a link's end, which the check below cannot see.
        if (editor.dispatchCommand(OPEN_LINK_CARD_COMMAND, undefined)) return

        const selected = editor.getEditorState().read(() => {
            const selection = $getSelection()
            if (!$isRangeSelection(selection)) return null

            const node = selection.anchor.getNode()
            const parent = node.getParent()
            return { existingUrl: $isLinkNode(parent) ? parent.getURL() : $isLinkNode(node) ? node.getURL() : null }
        })

        if (!selected) return

        if (selected.existingUrl) {
            // The older standalone editor mounts no card, so unlinking stays its fallback.
            runOnEditor(() => editor.dispatchCommand(TOGGLE_LINK_COMMAND, null))
        } else {
            linkEditor.openLinkEditor(null)
        }
    }

    const toggleList = (type: 'bullet' | 'number') => {
        runOnEditor(() => {
            if (formatState.listType === type) {
                editor.dispatchCommand(REMOVE_LIST_COMMAND, undefined)
                return
            }
            const command = type === 'bullet' ? INSERT_UNORDERED_LIST_COMMAND : INSERT_ORDERED_LIST_COMMAND
            editor.dispatchCommand(command, undefined)
        })
    }

    const indent = () => runOnEditor(() => editor.dispatchCommand(INDENT_CONTENT_COMMAND, undefined))
    const outdent = () => runOnEditor(() => editor.dispatchCommand(OUTDENT_CONTENT_COMMAND, undefined))

    return (
        // eslint-disable-next-line jsx-a11y/no-static-element-interactions -- keeps focus in the editor, acts on no press
        <Paper
            shadow="md"
            radius="xs"
            w="fit-content"
            bd={`1px solid ${semanticColor('border.default')}`}
            onMouseDown={(e: React.MouseEvent) => {
                if (!(e.target instanceof HTMLInputElement)) {
                    e.preventDefault()
                }
            }}
        >
            <Group gap="xxs" p="xxs" wrap="nowrap">
                {linkEditor.isEditing ? (
                    <LinkInput
                        url={linkEditor.url}
                        onChange={linkEditor.setUrl}
                        onSubmit={linkEditor.submitLink}
                        onCancel={linkEditor.cancelLink}
                        onKeyDown={linkEditor.handleKeyDown}
                        inputRef={linkEditor.inputRef}
                    />
                ) : (
                    <FormatButtons
                        formatState={formatState}
                        onFormatText={formatText}
                        onToggleLink={toggleLink}
                        onToggleList={toggleList}
                        onIndent={indent}
                        onOutdent={outdent}
                    />
                )}
            </Group>
        </Paper>
    )
}

function LinkInput({
    url,
    onChange,
    onSubmit,
    onCancel,
    onKeyDown,
    inputRef,
}: {
    url: string
    onChange: (url: string) => void
    onSubmit: () => void
    onCancel: () => void
    onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void
    inputRef: React.RefObject<HTMLInputElement | null>
}) {
    return (
        <Group gap="xxs" wrap="nowrap">
            <TextInput
                ref={inputRef}
                size="xs"
                value={url}
                onChange={(e) => onChange(e.currentTarget.value)}
                onKeyDown={onKeyDown}
                placeholder="https://"
                w={200}
            />
            <Tooltip label="Apply">
                <ActionIcon size="sm" variant="subtle" color="green" onClick={onSubmit} aria-label="Apply link">
                    <CheckIcon size={14} />
                </ActionIcon>
            </Tooltip>
            <Tooltip label="Cancel">
                <ActionIcon size="sm" variant="subtle" color="red" onClick={onCancel} aria-label="Cancel link">
                    <XIcon size={14} />
                </ActionIcon>
            </Tooltip>
        </Group>
    )
}

function FormatButtons({
    formatState,
    onFormatText,
    onToggleLink,
    onToggleList,
    onIndent,
    onOutdent,
}: {
    formatState: FormatState
    onFormatText: (format: TextFormatType) => void
    onToggleLink: () => void
    onToggleList: (type: 'bullet' | 'number') => void
    onIndent: () => void
    onOutdent: () => void
}) {
    return (
        <>
            <ActionIcon
                variant={formatState.isBold ? 'filled' : 'subtle'}
                color={semanticColor('icon.light')}
                size="sm"
                onClick={() => onFormatText('bold')}
                aria-label="Bold"
            >
                <TextBIcon size={16} weight={formatState.isBold ? 'bold' : 'regular'} />
            </ActionIcon>
            <ActionIcon
                variant={formatState.isItalic ? 'filled' : 'subtle'}
                color={semanticColor('icon.light')}
                size="sm"
                onClick={() => onFormatText('italic')}
                aria-label="Italic"
            >
                <TextItalicIcon size={16} weight={formatState.isItalic ? 'bold' : 'regular'} />
            </ActionIcon>
            <ActionIcon
                variant={formatState.isUnderline ? 'filled' : 'subtle'}
                color={semanticColor('icon.light')}
                size="sm"
                onClick={() => onFormatText('underline')}
                aria-label="Underline"
            >
                <TextUnderlineIcon size={16} weight={formatState.isUnderline ? 'bold' : 'regular'} />
            </ActionIcon>
            <Divider orientation="vertical" />
            <ActionIcon
                variant={formatState.isLink ? 'filled' : 'subtle'}
                color={semanticColor('icon.light')}
                size="sm"
                onClick={onToggleLink}
                aria-label="Link"
            >
                <LinkIcon size={16} weight={formatState.isLink ? 'bold' : 'regular'} />
            </ActionIcon>
            <ActionIcon
                variant={formatState.listType === 'bullet' ? 'filled' : 'subtle'}
                color={semanticColor('icon.light')}
                size="sm"
                onClick={() => onToggleList('bullet')}
                aria-label="Bullet list"
            >
                <ListBulletsIcon size={16} weight={formatState.listType === 'bullet' ? 'bold' : 'regular'} />
            </ActionIcon>
            <ActionIcon
                variant={formatState.listType === 'number' ? 'filled' : 'subtle'}
                color={semanticColor('icon.light')}
                size="sm"
                onClick={() => onToggleList('number')}
                aria-label="Numbered list"
            >
                <ListNumbersIcon size={16} weight={formatState.listType === 'number' ? 'bold' : 'regular'} />
            </ActionIcon>
            <Divider orientation="vertical" />
            <ActionIcon
                variant="subtle"
                color={semanticColor('icon.light')}
                size="sm"
                onClick={onIndent}
                aria-label="Indent"
                disabled={!formatState.listType}
            >
                <TextIndentIcon size={16} />
            </ActionIcon>
            <ActionIcon
                variant="subtle"
                color={semanticColor('icon.light')}
                size="sm"
                onClick={onOutdent}
                aria-label="Outdent"
                disabled={!formatState.listType}
            >
                <TextOutdentIcon size={16} />
            </ActionIcon>
        </>
    )
}
