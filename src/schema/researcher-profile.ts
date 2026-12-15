import { z } from 'zod'
import { DEGREE_OPTIONS, expectedCompletionYearOptions } from '@/lib/degree-options'
import { countCharacters } from '@/lib/field-limits'
import { countCharactersFromLexical, isValidLexicalState } from '@/lib/lexical'
import { httpUrl, httpUrlOptionalItem, isHttpUrl } from './url'

const trimmedRequired = (label: string) => z.string().trim().min(1, `${label} is a required field.`)

// Email is required but not editable; Clerk is the source of truth.
export const personalInfoSchema = z.object({
    firstName: z
        .string()
        .trim()
        .min(2, 'First name must be 2-50 characters')
        .max(50, 'First name must be 2-50 characters'),
    lastName: z
        .string()
        .trim()
        .min(2, 'Last name must be 2-50 characters')
        .max(50, 'Last name must be 2-50 characters'),
})

export type PersonalInfoValues = z.infer<typeof personalInfoSchema>

export const educationSchema = z.object({
    educationalInstitution: trimmedRequired('Educational institution'),
    degree: trimmedRequired('Degree'),
    fieldOfStudy: trimmedRequired('Field of study'),
    isCurrentlyPursuing: z.boolean().default(false),
})

export type EducationValues = z.infer<typeof educationSchema>

export const positionSchema = z.object({
    affiliation: trimmedRequired('Institution or organization affiliation'),
    position: trimmedRequired('Position'),
    profileUrl: httpUrlOptionalItem('Link to your profile page'),
})

export type PositionValues = z.infer<typeof positionSchema>

export const positionsSchema = z.object({
    positions: z.array(positionSchema),
})

export type PositionsValues = z.infer<typeof positionsSchema>

export const researchDetailsSchema = z.object({
    researchInterests: z
        .array(z.string().trim().min(1))
        .min(1, 'Research interests is required.')
        .max(5, 'You can include up to five area(s) of research interest.'),
    detailedPublicationsUrl: httpUrl('Detailed publications URL'),
    featuredPublicationsUrls: z
        .array(httpUrlOptionalItem('Featured publications URL'))
        .max(2, 'You can include up to two featured publications URLs.')
        .default([]),
})

export type ResearchDetailsValues = z.infer<typeof researchDetailsSchema>

export const PROFILE_LIMITS = {
    affiliation: 200,
    position: 150,
    educationInstitution: 200,
    fieldOfStudy: 150,
    researchWorkDescription: 250,
    additionalDetails: 700,
} as const

export const MAX_RESEARCH_WORK = 5

export const overProfileLimitError = (max: number) =>
    `You’ve reached the ${max} character limit. Shorten it to continue.`

export const PROFILE_URL_ERROR = 'Enter a valid URL (e.g. must start with http:// or https://).'

export const PROFILE_EMAIL_UNVERIFIED_ERROR = 'Select an email address that is verified on your account.'

export const PROFILE_EMAIL_TAKEN_ERROR = 'This email address is already in use by another account.'

export const PROFILE_REQUIRED_ERRORS = {
    affiliation: 'Enter your current institution or organization before continuing.',
    position: 'Enter your current position or role before continuing.',
    degree: 'Select your degree before continuing.',
    expectedCompletionYear: 'Select your expected year of completion before continuing.',
    educationInstitution: 'Enter the institution for this degree before continuing.',
    fieldOfStudy: 'Enter your field of study before continuing.',
    professionalBackgroundUrl: 'Enter your professional background URL before continuing.',
    researchWorkDescription: 'Enter a description for this URL before continuing.',
    researchWorkUrl: 'Enter a URL for this research work before continuing.',
    email: 'Select a primary email address before continuing.',
} as const

const isValidHttpUrl = (value: string) => isHttpUrl(value) && z.url().safeParse(value).success

// superRefine rather than chained checks so a blank field reports only that it is required.
const requiredText = (requiredError: string, max: number) =>
    z
        .string()
        .trim()
        .superRefine((value, ctx) => {
            if (!value) {
                ctx.addIssue({ code: 'custom', message: requiredError })
                return
            }
            if (countCharacters(value) > max) {
                ctx.addIssue({ code: 'custom', message: overProfileLimitError(max) })
            }
        })

const requiredUrl = (requiredError: string) =>
    z
        .string()
        .trim()
        .superRefine((value, ctx) => {
            if (!value) {
                ctx.addIssue({ code: 'custom', message: requiredError })
                return
            }
            if (!isValidHttpUrl(value)) ctx.addIssue({ code: 'custom', message: PROFILE_URL_ERROR })
        })

const optionalUrl = z
    .string()
    .trim()
    .refine((value) => !value || isValidHttpUrl(value), { error: PROFILE_URL_ERROR })

export const affiliationSchema = z.object({
    affiliation: requiredText(PROFILE_REQUIRED_ERRORS.affiliation, PROFILE_LIMITS.affiliation),
    position: requiredText(PROFILE_REQUIRED_ERRORS.position, PROFILE_LIMITS.position),
    profileUrl: optionalUrl,
})

export type AffiliationValues = z.infer<typeof affiliationSchema>

// An entry with both fields empty is valid: the section is optional and the form keeps one open.
export const researchWorkSchema = z
    .object({ description: z.string().trim(), url: z.string().trim() })
    .superRefine(({ description, url }, ctx) => {
        if (countCharacters(description) > PROFILE_LIMITS.researchWorkDescription) {
            ctx.addIssue({
                code: 'custom',
                path: ['description'],
                message: overProfileLimitError(PROFILE_LIMITS.researchWorkDescription),
            })
        }
        if (url && !isValidHttpUrl(url)) ctx.addIssue({ code: 'custom', path: ['url'], message: PROFILE_URL_ERROR })
        if (url && !description) {
            ctx.addIssue({
                code: 'custom',
                path: ['description'],
                message: PROFILE_REQUIRED_ERRORS.researchWorkDescription,
            })
        }
        if (description && !url) {
            ctx.addIssue({ code: 'custom', path: ['url'], message: PROFILE_REQUIRED_ERRORS.researchWorkUrl })
        }
    })

export type ResearchWorkValues = z.infer<typeof researchWorkSchema>

const isOfferedCompletionYear = (year: number | null) => year !== null && expectedCompletionYearOptions().includes(year)

export const profileSchema = z
    .object({
        // Blank is allowed here: the save requires it only for an account with several verified addresses.
        email: z.string().trim(),
        affiliations: z.array(affiliationSchema).min(1, PROFILE_REQUIRED_ERRORS.affiliation),
        degree: z.string().refine((value) => DEGREE_OPTIONS.includes(value), { error: PROFILE_REQUIRED_ERRORS.degree }),
        isCurrentlyPursuing: z.boolean(),
        expectedCompletionYear: z.number().int().nullable(),
        educationInstitution: requiredText(
            PROFILE_REQUIRED_ERRORS.educationInstitution,
            PROFILE_LIMITS.educationInstitution,
        ),
        fieldOfStudy: requiredText(PROFILE_REQUIRED_ERRORS.fieldOfStudy, PROFILE_LIMITS.fieldOfStudy),
        professionalBackgroundUrl: requiredUrl(PROFILE_REQUIRED_ERRORS.professionalBackgroundUrl),
        researchWork: z.array(researchWorkSchema).max(MAX_RESEARCH_WORK),
        additionalDetails: z
            .string()
            .refine((value) => !value || isValidLexicalState(value))
            .refine((value) => countCharactersFromLexical(value) <= PROFILE_LIMITS.additionalDetails, {
                error: overProfileLimitError(PROFILE_LIMITS.additionalDetails),
            }),
    })
    .superRefine(({ isCurrentlyPursuing, expectedCompletionYear }, ctx) => {
        if (isCurrentlyPursuing && !isOfferedCompletionYear(expectedCompletionYear)) {
            ctx.addIssue({
                code: 'custom',
                path: ['expectedCompletionYear'],
                message: PROFILE_REQUIRED_ERRORS.expectedCompletionYear,
            })
        }
    })

export type ProfileValues = z.infer<typeof profileSchema>
