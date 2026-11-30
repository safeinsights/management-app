'use server'

import Anthropic from '@anthropic-ai/sdk'
import { companionTurnSchema } from '@/lib/semgrep-rulesets/companion'
import { advanceCompanion, CompanionFailed } from '@/server/agents/rule-companion/agent'
import type { RunTests } from '@/server/agents/rule-companion/tools'
import { getConfigValue } from '@/server/config'
import { RulesetStoreNotConfigured, semgrepRulesetConfig } from '@/server/semgrep-rulesets/config'
import { invokeTest } from '@/server/semgrep-rulesets/runner'
import { Action, ActionFailure } from './action'

function runnerFunctionName() {
    try {
        return semgrepRulesetConfig().runnerFunctionName
    } catch (error) {
        if (error instanceof RulesetStoreNotConfigured) {
            throw new ActionFailure({ semgrepRuleset: 'is not configured in this environment' })
        }
        throw error
    }
}

// One hop of the chat: the browser calls again while `done` is false. Needs update, as a test run
// does: the chat reads and runs unsaved rules and test files.
export const advanceSemgrepRuleCompanionAction = new Action('advanceSemgrepRuleCompanionAction')
    .params(companionTurnSchema)
    .requireAbilityTo('update', 'SemgrepRuleset')
    .handler(async ({ params }) => {
        const runner = runnerFunctionName()
        const apiKey = await getConfigValue('CLAUDE_API_KEY', false)
        if (!apiKey) throw new ActionFailure({ companion: 'is not configured in this environment' })

        const client = new Anthropic({ apiKey })
        const runTests: RunTests | null = runner ? (request) => invokeTest(request, runner) : null
        try {
            return await advanceCompanion({ client, runTests }, params)
        } catch (error) {
            if (error instanceof CompanionFailed) {
                throw new ActionFailure({ companion: `could not answer (${error.code})` })
            }
            throw error
        }
    })
