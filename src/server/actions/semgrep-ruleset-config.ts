import { ActionFailure } from '@/lib/errors'
import { RulesetStoreNotConfigured, semgrepRulesetConfig } from '@/server/semgrep-rulesets/config'

// For the ruleset actions: a store that is not configured is an answer for the caller, not a crash.
export function storeConfig() {
    try {
        return semgrepRulesetConfig()
    } catch (error) {
        if (error instanceof RulesetStoreNotConfigured) {
            throw new ActionFailure({ semgrepRuleset: 'is not configured in this environment' })
        }
        throw error
    }
}
