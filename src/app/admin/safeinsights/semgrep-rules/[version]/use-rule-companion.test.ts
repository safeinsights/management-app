import { describe, expect, it } from '@/tests/unit.helpers'
import { acceptProblem, proposalBases, startProposalRound } from './use-rule-companion'

const rule = { path: 'rules/shell.yaml', content: 'rules: []\n' }

describe('acceptProblem', () => {
    it('accepts a proposal that still fits the files', () => {
        expect(acceptProblem({ path: 'tests/example/case.py', content: 'x' }, [rule], null)).toBeNull()
        expect(acceptProblem({ path: 'rules/shell.yaml', content: 'new' }, [rule], rule.content)).toBeNull()
    })

    it.each([
        ['a file the admin added where the proposal needs a folder', 'tests/example/case.py', 'tests/example'],
        ['a folder the admin added where the proposal is a file', 'tests/example', 'tests/example/case.py'],
    ])('refuses a path that now conflicts with %s', (_case, proposed, added) => {
        const files = [rule, { path: added, content: '' }]
        expect(acceptProblem({ path: proposed, content: 'x' }, files, null)).toBe(
            `${proposed} cannot be added: a folder in its path is now a file, or it is now a folder`,
        )
    })

    it('refuses a path in the scratch folder', () => {
        expect(acceptProblem({ path: 'tests/_scratch/a.r', content: 'x' }, [rule], null)).toBe(
            '_scratch/ is kept for test files',
        )
    })

    it('refuses an edit of a file that changed after the proposal', () => {
        const edited = { ...rule, content: 'rules: [] # the admin edited this\n' }
        expect(acceptProblem({ path: rule.path, content: 'new' }, [edited], rule.content)).toBe(
            'rules/shell.yaml changed after Claude proposed this edit. Ask Claude to propose it again.',
        )
    })

    it('refuses a new file that the admin created meanwhile', () => {
        const added = { path: 'tests/shell.r', content: 'mine' }
        expect(acceptProblem({ path: added.path, content: 'theirs' }, [rule, added], null)).toBe(
            'tests/shell.r changed after Claude proposed this edit. Ask Claude to propose it again.',
        )
    })
})

describe('startProposalRound', () => {
    it('drops a proposal made from content the admin changed since, and keeps one that still applies', () => {
        const fixture = { path: 'tests/shell.r', content: 'system("ls")\n' }
        const proposals = [
            { path: rule.path, content: 'stale' },
            { path: fixture.path, content: 'still fine' },
        ]
        const bases = { [rule.path]: 'rules: [] # before the admin edited it\n', [fixture.path]: fixture.content }

        expect(startProposalRound(proposals, [rule, fixture], bases)).toEqual({
            proposedFiles: [{ path: fixture.path, content: 'still fine' }],
            bases: { [fixture.path]: fixture.content },
        })
    })
})

describe('proposalBases', () => {
    it('keeps the first base of a pending proposal and drops the bases of proposals that are gone', () => {
        const first = proposalBases({}, [rule], [{ path: rule.path, content: 'a' }])
        expect(first).toEqual({ 'rules/shell.yaml': rule.content })

        const edited = [{ ...rule, content: 'edited meanwhile' }]
        const proposals = [
            { path: rule.path, content: 'b' },
            { path: 'tests/new.r', content: 'x' },
        ]
        expect(proposalBases(first, edited, proposals)).toEqual({
            'rules/shell.yaml': rule.content,
            'tests/new.r': null,
        })
        expect(proposalBases(first, edited, [])).toEqual({})
    })
})
