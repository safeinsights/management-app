export const DEGREE_OPTIONS: string[] = [
    'Associate degree',
    "Bachelor's degree (B.A., B.S.)",
    "Master's degree (M.A., M.S., M.Ed., MBA)",
    'Doctoral (Ph.D., Ed.D., Psy.D., etc.)',
    'Other',
]

const COMPLETION_YEARS_AHEAD = 10

export const expectedCompletionYearOptions = (): number[] => {
    const currentYear = new Date().getFullYear()
    return Array.from({ length: COMPLETION_YEARS_AHEAD + 1 }, (_, offset) => currentYear + offset)
}
