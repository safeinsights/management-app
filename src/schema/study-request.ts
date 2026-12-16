import { z } from 'zod'
import { countCharacters, overCharacterLimitError } from '@/lib/field-limits'

// Shared by Step 1 and the CHANGE-REQUESTED resubmit page (OTTER-690, OTTER-737).
export const STUDY_TITLE_MAX_CHARACTERS = 60

export const STUDY_TITLE_BLANK_ERROR = 'Enter a study title before continuing.'
export const STUDY_TITLE_OVER_LIMIT_ERROR = overCharacterLimitError('Study title', STUDY_TITLE_MAX_CHARACTERS)
export const isTitleOverLimit = (title: string) => countCharacters(title) > STUDY_TITLE_MAX_CHARACTERS

export const DATA_PARTNER_REQUIRED_ERROR = 'Select a Data Partner before continuing.'
// A hub of this many legs is more than any planned study; the limit keeps the request bounded.
export const FUSION_MAX_SOURCES = 8

export const FUSION_SOURCES_REQUIRED_ERROR = 'Select at least one more Data Partner for a fusion study.'
export const FUSION_SOURCE_IS_DESTINATION_ERROR = 'A Data Partner cannot be combined with itself.'
export const PROGRAMMING_LANGUAGE_REQUIRED_ERROR = 'Select a programming language before continuing.'

// Measured trimmed so it matches the on-screen counter; the blank message is a parameter because
// the two pages word it differently.
export const studyTitleField = (blankError: string) =>
    z.string().superRefine((val, ctx) => {
        if (val.trim().length === 0) {
            ctx.addIssue({ code: 'custom', message: blankError })
        } else if (isTitleOverLimit(val)) {
            ctx.addIssue({ code: 'custom', message: STUDY_TITLE_OVER_LIMIT_ERROR })
        }
    })

// Must stay in lockstep with what SetupForm renders: anything required here but not rendered
// produces an error the user can never see or clear (OTTER-647).
const step1FieldsObject = z.object({
    title: studyTitleField(STUDY_TITLE_BLANK_ERROR),
    orgSlug: z.string().min(1, { error: DATA_PARTNER_REQUIRED_ERROR }),
    language: z.enum(['R', 'PYTHON']).nullable(),
    // Defaulted, not required: a rule on a field the page does not render is an error nobody can clear.
    isFusion: z.boolean().default(false),
    fusionSourceOrgSlugs: z.array(z.string()).default([]),
})

export const step1FieldsSchema = step1FieldsObject.superRefine((values, ctx) => {
    if (values.isFusion && values.fusionSourceOrgSlugs.length === 0) {
        ctx.addIssue({ code: 'custom', path: ['fusionSourceOrgSlugs'], message: FUSION_SOURCES_REQUIRED_ERROR })
    }
    if (values.isFusion && values.fusionSourceOrgSlugs.includes(values.orgSlug)) {
        ctx.addIssue({ code: 'custom', path: ['fusionSourceOrgSlugs'], message: FUSION_SOURCE_IS_DESTINATION_ERROR })
    }
    // Conditional because the language field renders nothing until a Data Partner is chosen; an
    // unconditional rule would flag a field that is not on the page (OTTER-647).
    if (values.orgSlug && values.language === null) {
        ctx.addIssue({
            code: 'custom',
            path: ['language'],
            message: PROGRAMMING_LANGUAGE_REQUIRED_ERROR,
        })
    }
})

export const studyProposalFormSchema = step1FieldsObject.extend({
    piName: z.string().max(100, { error: 'Name cannot exceed 100 characters' }).trim(),
    description: z.string().optional(),
})

export const ideFilesSchema = z.object({
    stepIndex: z.number(),
    createdStudyId: z.string().nullable(),
    ideMainFile: z.string(),
    ideFiles: z.array(z.string()),
})

export const StudyProposalActionSchema = z.intersection(studyProposalFormSchema, ideFilesSchema)

export type StudyProposalFormValues = z.infer<typeof StudyProposalActionSchema>
export type ResubmitProposalFormValues = Omit<
    StudyProposalFormValues,
    'title' | 'piName' | 'orgSlug' | 'stepIndex' | 'createdStudyId' | 'ideMainFile' | 'ideFiles'
>

export const studyProposalApiSchema = z.object({
    // Trimmed before the length rules so the cap excludes surrounding whitespace (OTTER-737).
    title: z
        .string()
        .trim()
        .min(1, { error: 'Title is required' })
        .max(STUDY_TITLE_MAX_CHARACTERS, { error: STUDY_TITLE_OVER_LIMIT_ERROR }),
    piName: z.string().max(100).trim(),
    piUserId: z.uuid(),
    language: z.enum(['R', 'PYTHON']),
    descriptionDocPath: z.string(),
    irbDocPath: z.string(),
    agreementDocPath: z.string(),
    mainCodeFilePath: z.string(),
    additionalCodeFilePaths: z.array(z.string()),
})

export const step2ProposalApiSchema = z.object({
    datasets: z.array(z.string()),
    researchQuestions: z.string(),
    projectSummary: z.string(),
    impact: z.string(),
    additionalNotes: z.string(),
})

// Deliberately uncapped: this serves autosave, and an older study can hold an over-long title a
// cap would reject inside `.params()`. The cap belongs on the submit paths (OTTER-737).
export const draftStudyApiSchema = studyProposalApiSchema
    .extend(step2ProposalApiSchema.shape)
    .partial()
    // Trimmed so the row stores what the counter measured.
    .extend({ title: z.string().trim().nullable().optional() })
