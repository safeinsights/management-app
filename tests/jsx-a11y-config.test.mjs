import { ESLint } from 'eslint'
import { beforeAll, describe, expect, it } from 'vitest'

// Lints through the real eslint.config.mjs: the component map and polymorphicPropName live there.
const eslint = new ESLint()

const a11yRuleIds = async (jsx) => {
    const code = `export const Probe = ({ go }) => ${jsx}\n`
    const [result] = await eslint.lintText(code, { filePath: 'src/lint-probe.tsx' })
    return result.messages.map((m) => m.ruleId).filter((id) => id?.startsWith('jsx-a11y/'))
}

const clickRules = ['jsx-a11y/click-events-have-key-events', 'jsx-a11y/no-static-element-interactions']

describe('jsx-a11y click handler lint (OTTER-1045)', () => {
    // The first lint loads the whole config, which takes seconds; keep that out of a test's own timeout.
    beforeAll(() => a11yRuleIds('<div />'), 30_000)

    it.each(['div', 'Group', 'Badge', 'Table.Tr', 'Table.Td'])('flags onClick on <%s>', async (tag) => {
        expect(await a11yRuleIds(`<${tag} onClick={go} />`)).toEqual(clickRules)
    })

    it('flags onClick on <Text>, a paragraph', async () => {
        expect(await a11yRuleIds('<Text onClick={go} />')).toEqual(['jsx-a11y/click-events-have-key-events'])
    })

    it('flags a pointer handler other than onClick', async () => {
        expect(await a11yRuleIds('<Box onMouseDown={go} />')).toEqual(['jsx-a11y/no-static-element-interactions'])
    })

    it.each([
        '<button onClick={go} />',
        '<UnstyledButton onClick={go} />',
        '<Box component="button" onClick={go} />',
        '<Group />',
    ])('passes %s', async (jsx) => {
        expect(await a11yRuleIds(jsx)).toEqual([])
    })
})
