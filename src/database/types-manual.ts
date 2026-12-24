// Referenced by kysely-codegen overrides in bin/migrate-dev-db.
import type { Language } from './types'

export type EnvVar = {
    name: string
    value: string
}

export type OrgCodeEnvSettings = {
    environment: EnvVar[]
}

export type CommandLines = Record<string, string>

// A study's own copy of the code env chosen for its language, so later edits to the
// org's code envs cannot change what the study runs. Keys match the orgCodeEnv columns. The starter code
// file names are left out and read from the code env as it is now, because an edit replaces the files in
// S3. The identifier is left out too; it only labels logs.
export type CodeEnvSnapshot = {
    id: string
    language: Language
    url: string
    settings: OrgCodeEnvSettings
    commandLines: CommandLines
}

// The fusion shapes below mirror the tunnel contract (fusion-tunnel-app src/schemas/provisioning.ts).
// An absent cap means no limit on that dimension.
export type FusionCaps = {
    maxRounds?: number
    maxRoundsPerHour?: number
    maxResponsePlaintextBytesPerRound?: number
    maxCumulativeResponsePlaintextBytes?: number
    maxQueryPlaintextBytesPerRound?: number
    maxCumulativeQueryPlaintextBytes?: number
}

export type FusionCapsConsumed = {
    rounds: number
    responsePlaintextBytes: number
    queryPlaintextBytes: number
}

export type FusionGuards = {
    maxDistinctPersonIds?: number
    minGroupSize?: number
}

export type FusionOperation = {
    name: string
    cardinality: 'aggregate' | 'per-group' | 'per-record'
}

// Stored as received. The route that accepts a report validates it against the contract's strict
// schema, which admits counters and identifiers only.
export type FusionStatusReport = Record<string, unknown>
