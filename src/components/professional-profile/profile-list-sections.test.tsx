import {
    db,
    describe,
    expect,
    insertTestResearcherProfile,
    it,
    mockSessionWithTestData,
    renderWithProviders,
    screen,
    userEvent,
    vi,
    within,
} from '@/tests/unit.helpers'
import ResearcherProfilePage from '@/app/researcher/profile/page'
import { ERROR_LINE_MIN_HEIGHT } from '@/components/errors'
import { fieldErrorId } from '@/components/form-field'
import {
    overProfileLimitError,
    PROFILE_LIMITS,
    PROFILE_REQUIRED_ERRORS,
    PROFILE_URL_ERROR,
} from '@/schema/researcher-profile'

type Entry = Record<string, string>
type AffiliationSeed = { affiliation: string; position: string; profileUrl?: string }

const AFFILIATION = {
    addLabel: 'Add another current affiliation',
    itemLabel: 'current affiliation',
    fields: {
        affiliation: /Institution \/ Organization/,
        position: /Position \/ Role/,
        profileUrl: /Institutional profile page/,
    },
    first: { affiliation: 'Rice University', position: 'Research Scientist', profileUrl: 'https://rice.edu/me' },
    second: { affiliation: 'OpenStax', position: 'Fellow', profileUrl: '' },
}

const RESEARCH_WORK = {
    addLabel: 'Add another link',
    itemLabel: 'research work',
    fields: { description: /Description/, url: /^Link/ },
    first: { description: 'Conference poster 2025', url: 'https://example.org/poster' },
    second: { description: 'Pre-registration', url: 'https://example.org/prereg' },
}

type Section = { addLabel: string; itemLabel: string; fields: Record<string, RegExp> }

// Valid everywhere outside the two lists, so the page-level Save can go through.
const insertProfile = async (
    userId: string,
    { affiliations = [] as AffiliationSeed[], researchWork = [] as Entry[] } = {},
) => {
    await insertTestResearcherProfile({
        userId,
        education: {
            institution: 'Rice University',
            degree: 'Doctoral (Ph.D., Ed.D., Psy.D., etc.)',
            fieldOfStudy: 'Learning Sciences',
        },
        positions: affiliations,
    })
    await db
        .updateTable('researcherProfile')
        .set({ professionalBackgroundUrl: 'https://orcid.org/0000-0000-0000-0000' })
        .where('userId', '=', userId)
        .execute()
    if (researchWork.length === 0) return
    await db
        .insertInto('researcherResearchWork')
        .values(researchWork.map(({ description, url }, sortOrder) => ({ userId, description, url, sortOrder })))
        .execute()
}

const renderProfile = async (seed: Parameters<typeof insertProfile>[1] = {}) => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn()
    const { user } = await mockSessionWithTestData({ orgType: 'lab' })
    await insertProfile(user.id, seed)
    renderWithProviders(<ResearcherProfilePage />)
    await screen.findByRole('heading', { name: `${user.firstName} ${user.lastName}`, level: 2 })
    return user
}

const field = (label: RegExp) => screen.getByRole('textbox', { name: label })

const fill = async (section: Section, entry: Entry) => {
    for (const [key, label] of Object.entries(section.fields)) {
        await userEvent.clear(field(label))
        if (entry[key]) await userEvent.type(field(label), entry[key])
    }
}

// The table that holds the section's rows; null while the section shows bare fields.
const tableFor = ({ fields }: Section) =>
    screen
        .queryAllByRole('table')
        .find(
            (table) =>
                within(table).queryByRole('columnheader', { name: 'Actions' }) &&
                Object.values(fields).some((label) => within(table).queryByRole('columnheader', { name: label })),
        ) ?? null

const rowTexts = (section: Section) =>
    within(tableFor(section)!)
        .getAllByRole('row')
        .slice(1)
        .map((row) => row.textContent)

const addLink = ({ addLabel }: Section) => screen.queryByRole('button', { name: addLabel })
const button = (name: string) => screen.queryByRole('button', { name })
const rowAction = (action: 'Edit' | 'Delete', { itemLabel }: Section, index: number) =>
    screen.getAllByRole('button', { name: `${action} ${itemLabel}` })[index]

const savedAffiliations = (userId: string) =>
    db
        .selectFrom('researcherPosition')
        .select(['affiliation', 'position', 'profileUrl'])
        .where('userId', '=', userId)
        .orderBy('sortOrder')
        .execute()

const savedResearchWork = (userId: string) =>
    db
        .selectFrom('researcherResearchWork')
        .select(['description', 'url'])
        .where('userId', '=', userId)
        .orderBy('sortOrder')
        .execute()

describe.each([
    { name: 'current affiliation', section: AFFILIATION, seedKey: 'affiliations' as const, saved: savedAffiliations },
    { name: 'research work', section: RESEARCH_WORK, seedKey: 'researchWork' as const, saved: savedResearchWork },
])('professional profile $name list', ({ section, seedKey, saved }) => {
    // The other list always has a row, so the only bare fields and Add link on the page are this section's.
    const otherRows =
        seedKey === 'affiliations' ? { researchWork: [RESEARCH_WORK.first] } : { affiliations: [AFFILIATION.first] }
    const seeded = (entries: Entry[]) => ({ ...otherRows, [seedKey]: entries })

    it('shows one set of empty fields and no table while there are no rows', async () => {
        await renderProfile(seeded([]))

        expect(tableFor(section)).toBeNull()
        Object.values(section.fields).forEach((label) => expect(field(label)).toHaveProperty('value', ''))
        expect(addLink(section)).not.toBeNull()
        expect(button('Add')).toBeNull()
        expect(button('Cancel')).toBeNull()
    })

    it('moves the first entry into the table and adds a second from the box', async () => {
        const user = await renderProfile(seeded([]))
        await fill(section, section.first)

        await userEvent.click(addLink(section)!)

        expect(rowTexts(section)).toHaveLength(1)
        expect(rowTexts(section)[0]).toContain(Object.values(section.first)[0])
        expect(button('Add')).not.toBeNull()
        expect(button('Cancel')).not.toBeNull()
        expect(addLink(section)).toBeNull()
        expect(document.activeElement).toBe(field(Object.values(section.fields)[0]))

        await fill(section, section.second)
        expect(rowTexts(section)).toHaveLength(1)
        await userEvent.click(button('Add')!)

        expect(rowTexts(section)).toHaveLength(2)
        expect(rowTexts(section)[1]).toContain(Object.values(section.second)[0])
        expect(button('Add')).toBeNull()
        expect(addLink(section)).not.toBeNull()
        expect(document.activeElement).toBe(rowAction('Edit', section, 1))
        expect(await saved(user.id)).toHaveLength(0)
    })

    it('discards a new entry on Cancel', async () => {
        await renderProfile(seeded([section.first]))
        await userEvent.click(addLink(section)!)
        await fill(section, section.second)

        await userEvent.click(button('Cancel')!)

        expect(rowTexts(section)).toHaveLength(1)
        expect(button('Add')).toBeNull()
        expect(document.activeElement).toBe(addLink(section))
    })

    it('adds the entry on Enter without saving the page', async () => {
        const user = await renderProfile(seeded([section.first]))
        await userEvent.click(addLink(section)!)
        await fill(section, section.second)

        await userEvent.keyboard('{Enter}')

        expect(rowTexts(section)).toHaveLength(2)
        expect(button('Save')).not.toBeNull()
        expect(await saved(user.id)).toHaveLength(1)
    })

    it('does not let a blank entry be added', async () => {
        await renderProfile(seeded([]))
        expect(addLink(section)).toHaveProperty('disabled', true)

        await fill(section, section.first)
        await userEvent.click(addLink(section)!)
        expect(button('Add')).toHaveProperty('disabled', true)

        await userEvent.keyboard('{Enter}')
        expect(button('Add')).not.toBeNull()
        expect(rowTexts(section)).toHaveLength(1)

        await fill(section, section.second)
        expect(button('Add')).toHaveProperty('disabled', false)
    })

    it('does not let a row be updated to a blank entry', async () => {
        await renderProfile(seeded([section.first]))
        await userEvent.click(rowAction('Edit', section, 0))
        expect(button('Update')).toHaveProperty('disabled', false)

        await fill(section, {})

        expect(button('Update')).toHaveProperty('disabled', true)
    })

    it('edits a row in place and keeps the table order on Update', async () => {
        await renderProfile(seeded([section.first, section.second]))

        await userEvent.click(rowAction('Edit', section, 0))

        const [firstKey, firstLabel] = Object.entries(section.fields)[0]
        expect(field(firstLabel)).toHaveProperty('value', section.first[firstKey as keyof typeof section.first])
        expect(rowAction('Edit', section, 0)).toHaveProperty('disabled', true)
        expect(addLink(section)).toBeNull()

        await userEvent.type(field(firstLabel), ' (updated)')
        await userEvent.click(button('Update')!)

        expect(button('Update')).toBeNull()
        expect(rowTexts(section)).toHaveLength(2)
        expect(rowTexts(section)[0]).toContain(`${Object.values(section.first)[0]} (updated)`)
        expect(rowTexts(section)[1]).toContain(Object.values(section.second)[0])
    })

    it('reverts a row on Cancel', async () => {
        await renderProfile(seeded([section.first]))
        await userEvent.click(rowAction('Edit', section, 0))
        await userEvent.type(field(Object.values(section.fields)[0]), ' (changed)')

        await userEvent.click(button('Cancel')!)

        expect(rowTexts(section)).toHaveLength(1)
        expect(rowTexts(section)[0]).not.toContain('(changed)')
        expect(document.activeElement).toBe(rowAction('Edit', section, 0))
    })

    it('deletes a row, and brings the empty fields back after the last one', async () => {
        await renderProfile(seeded([section.first, section.second]))

        await userEvent.click(rowAction('Delete', section, 0))

        expect(rowTexts(section)).toHaveLength(1)
        expect(rowTexts(section)[0]).toContain(Object.values(section.second)[0])
        expect(document.activeElement).toBe(rowAction('Edit', section, 0))

        await userEvent.click(rowAction('Delete', section, 0))

        expect(tableFor(section)).toBeNull()
        expect(document.activeElement).toBe(field(Object.values(section.fields)[0]))
        Object.values(section.fields).forEach((label) => expect(field(label)).toHaveProperty('value', ''))
    })
})

describe('professional profile current affiliation', () => {
    it('shows a dash for an empty profile page and saves the rows only on the page-level Save', async () => {
        const user = await renderProfile({ researchWork: [RESEARCH_WORK.first] })
        await fill(AFFILIATION, AFFILIATION.second)
        await userEvent.click(addLink(AFFILIATION)!)
        await fill(AFFILIATION, AFFILIATION.first)
        await userEvent.click(button('Add')!)

        expect(rowTexts(AFFILIATION)[0]).toContain('—')
        expect(await savedAffiliations(user.id)).toHaveLength(0)

        await userEvent.click(button('Save')!)
        await screen.findByRole('button', { name: 'Edit profile' })

        expect(await savedAffiliations(user.id)).toMatchObject([
            { affiliation: 'OpenStax', position: 'Fellow', profileUrl: null },
            { affiliation: 'Rice University', position: 'Research Scientist', profileUrl: 'https://rice.edu/me' },
        ])
        expect(screen.queryByRole('columnheader', { name: 'Actions' })).toBeNull()
        expect(screen.getByRole('link', { name: 'https://rice.edu/me' }).getAttribute('target')).toBe('_blank')
    })

    it('reports a bad URL on blur but not an empty one', async () => {
        await renderProfile({ researchWork: [RESEARCH_WORK.first] })
        // Reserved before the blur error, so it arriving mid-click does not move the buttons below.
        const errorBox = document.getElementById(fieldErrorId(field(AFFILIATION.fields.profileUrl).id))!
        expect(errorBox.style.minHeight).toBe(ERROR_LINE_MIN_HEIGHT)

        await userEvent.click(field(AFFILIATION.fields.profileUrl))
        await userEvent.tab()
        expect(screen.queryByText(PROFILE_URL_ERROR)).toBeNull()

        await userEvent.type(field(AFFILIATION.fields.profileUrl), 'not a url')
        await userEvent.tab()
        expect(screen.getByText(PROFILE_URL_ERROR)).toBeDefined()
    })

    it('reports an over-limit field while typing, until it is shortened', async () => {
        const limitError = overProfileLimitError(PROFILE_LIMITS.position)
        await renderProfile({ researchWork: [RESEARCH_WORK.first] })

        await userEvent.click(field(AFFILIATION.fields.position))
        await userEvent.paste('x'.repeat(PROFILE_LIMITS.position))
        expect(screen.queryByText(limitError)).toBeNull()

        await userEvent.keyboard('x')
        expect(screen.getByText(limitError)).toBeDefined()
        expect(document.activeElement).toBe(field(AFFILIATION.fields.position))

        await userEvent.keyboard('{Backspace}')
        expect(screen.queryByText(limitError)).toBeNull()
    })

    it('asks for the required fields on Save, not on blur, and focuses the first', async () => {
        const user = await renderProfile({ researchWork: [RESEARCH_WORK.first] })

        await userEvent.click(field(AFFILIATION.fields.affiliation))
        await userEvent.tab()
        expect(screen.queryByText(PROFILE_REQUIRED_ERRORS.affiliation)).toBeNull()

        await userEvent.click(button('Save')!)

        expect(await screen.findByText(PROFILE_REQUIRED_ERRORS.affiliation)).toBeDefined()
        expect(screen.getByText(PROFILE_REQUIRED_ERRORS.position)).toBeDefined()
        expect(document.activeElement).toBe(field(AFFILIATION.fields.affiliation))
        expect(await savedAffiliations(user.id)).toHaveLength(0)
    })

    it('ignores an untouched new box on Save', async () => {
        const user = await renderProfile({ affiliations: [AFFILIATION.first], researchWork: [RESEARCH_WORK.first] })
        await userEvent.click(addLink(AFFILIATION)!)

        await userEvent.click(button('Save')!)
        await screen.findByRole('button', { name: 'Edit profile' })

        expect(await savedAffiliations(user.id)).toHaveLength(1)
    })
})

describe('professional profile research work', () => {
    it('hides the add link once there are five entries', async () => {
        const four = [1, 2, 3, 4].map((n) => ({ description: `Paper ${n}`, url: `https://example.org/${n}` }))
        await renderProfile({ affiliations: [AFFILIATION.first], researchWork: four })

        await userEvent.click(addLink(RESEARCH_WORK)!)
        await fill(RESEARCH_WORK, RESEARCH_WORK.first)
        await userEvent.click(button('Add')!)

        expect(rowTexts(RESEARCH_WORK)).toHaveLength(5)
        expect(addLink(RESEARCH_WORK)).toBeNull()
    })

    it('adds a description without a link, and asks for the link only on Save', async () => {
        await renderProfile({ affiliations: [AFFILIATION.first], researchWork: [RESEARCH_WORK.first] })
        await userEvent.click(addLink(RESEARCH_WORK)!)
        await fill(RESEARCH_WORK, { description: 'Lab notebook' })

        await userEvent.click(button('Add')!)

        expect(rowTexts(RESEARCH_WORK)).toHaveLength(2)
        expect(screen.queryByText(PROFILE_REQUIRED_ERRORS.researchWorkUrl)).toBeNull()

        await userEvent.click(button('Save')!)

        expect(await screen.findByText(PROFILE_REQUIRED_ERRORS.researchWorkUrl)).toBeDefined()
        expect(field(RESEARCH_WORK.fields.description)).toHaveProperty('value', 'Lab notebook')
        expect(document.activeElement).toBe(field(RESEARCH_WORK.fields.url))
    })

    it('opens a carried-over link with no description on Save and asks for one', async () => {
        const carried = [RESEARCH_WORK.first, { description: '', url: 'https://example.org/old-publication' }]
        const user = await renderProfile({ affiliations: [AFFILIATION.first], researchWork: carried })

        await userEvent.click(button('Save')!)

        expect(await screen.findByText(PROFILE_REQUIRED_ERRORS.researchWorkDescription)).toBeDefined()
        expect(field(RESEARCH_WORK.fields.url)).toHaveProperty('value', 'https://example.org/old-publication')
        expect(document.activeElement).toBe(field(RESEARCH_WORK.fields.description))
        expect(button('Update')).not.toBeNull()

        await userEvent.type(field(RESEARCH_WORK.fields.description), 'Journal article')
        await userEvent.click(button('Save')!)
        await screen.findByRole('button', { name: 'Edit profile' })

        expect(await savedResearchWork(user.id)).toMatchObject([
            { description: 'Conference poster 2025' },
            { description: 'Journal article', url: 'https://example.org/old-publication' },
        ])
    })

    it('focuses the open row on Save when a closed row before it is also invalid', async () => {
        const carried = ['one', 'two'].map((path) => ({ description: '', url: `https://example.org/${path}` }))
        await renderProfile({ affiliations: [AFFILIATION.first], researchWork: carried })
        await userEvent.click(rowAction('Edit', RESEARCH_WORK, 1))

        await userEvent.click(button('Save')!)

        expect(await screen.findByText(PROFILE_REQUIRED_ERRORS.researchWorkDescription)).toBeDefined()
        expect(field(RESEARCH_WORK.fields.url)).toHaveProperty('value', 'https://example.org/two')
        expect(document.activeElement).toBe(field(RESEARCH_WORK.fields.description))
    })

    it('hides the section in view mode when the saved profile has no research work', async () => {
        await renderProfile({ affiliations: [AFFILIATION.first] })

        await userEvent.click(button('Save')!)
        await screen.findByRole('button', { name: 'Edit profile' })

        expect(screen.queryByRole('heading', { name: 'Research work' })).toBeNull()
        expect(screen.getByRole('heading', { name: 'Current affiliation' })).toBeDefined()
    })
})
