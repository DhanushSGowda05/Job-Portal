import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildResumePresenceChecklist,
} from '../utils/resumePresenceChecklistService.js'

const LABELS = [
  'Standard Section Headings',
  'Contact Information',
  'Keywords & Skills',
  'Quantified Achievements',
  'Action Verbs',
  'Professional Experience',
  'Education Section',
]

const checklistFor = (text) => buildResumePresenceChecklist(text)
const presentAt = (text, index) => checklistFor(text)[index].present

describe('buildResumePresenceChecklist', () => {
  it('returns the exact seven labels in their original order and object shape', () => {
    const checklist = checklistFor('')

    assert.equal(checklist.length, 7)
    assert.deepEqual(checklist.map(({ label }) => label), LABELS)
    assert.deepEqual(
      checklist.map((item) => Object.keys(item)),
      LABELS.map(() => ['label', 'present']),
    )
    assert.equal(checklist.every((item) => item.present === false), true)
  })

  it('detects standard section headings using the original substring matching', () => {
    assert.equal(presentAt('EDUCATION', 0), true)
    assert.equal(presentAt('experienced candidate', 0), true)
    assert.equal(presentAt('unrelated narrative only', 0), false)
  })

  it('detects contact information tokens and separators', () => {
    for (const contactText of [
      'EMAIL',
      'Phone number',
      'LinkedIn profile',
      'GitHub account',
      'Portfolio',
      'person@example.test',
      'domain.com',
      'domain.net',
      'domain.org',
    ]) {
      assert.equal(presentAt(contactText, 1), true, contactText)
    }

    assert.equal(presentAt('no contact details here', 1), false)
  })

  it('detects keywords and skills with broad substring matching', () => {
    assert.equal(presentAt('JAVASCRIPT developer', 2), true)
    assert.equal(presentAt('JavaScript', 2), true)
    assert.equal(presentAt('nothing relevant', 2), false)
  })

  it('detects numeric achievement patterns', () => {
    for (const achievement of [
      'Improved output by 35%',
      'Led 5 people',
      'Managed a 6 team project',
      'Completed 3 projects',
      'Worked for 4 years',
      'Delivered in 2 months',
      'Saved 100 dollars',
      'Managed $500',
      'Served 200 users',
      'Supported 30 customers',
      'Generated 20 revenue',
      'Achieved 15 growth',
      'Delivered 10 improvement',
      'Created 8 reduction',
      'Drove 7 increase',
      'Reduced 6 decrease',
    ]) {
      assert.equal(presentAt(achievement, 3), true, achievement)
    }

    assert.equal(presentAt('Improved outcomes significantly', 3), false)
  })

  it('detects action verbs using the original broad verb regex', () => {
    assert.equal(presentAt('SPEARHEADED a synthetic project', 4), true)
    assert.equal(presentAt('Produced results', 4), true)
    assert.equal(presentAt('Nothing relevant here', 4), false)
  })

  it('detects professional experience using broad original substring matching', () => {
    assert.equal(presentAt('Occupation: synthetic role', 5), true)
    assert.equal(presentAt('Broadway sample', 5), true)
    assert.equal(presentAt('xyz qqq', 5), false)
  })

  it('detects education terms using the original broad regex', () => {
    assert.equal(presentAt('BACHELOR', 6), true)
    assert.equal(presentAt('Synthetic setup notes', 6), true)
    assert.equal(presentAt('xyz qqq', 6), false)
  })

  it('builds a representative synthetic resume checklist', () => {
    const checklist = checklistFor(`Jordan Example
Senior Software Engineer
jordan@example.test

Experience
Developed a service that improved reliability by 35 percent.

Education
Bachelor of Science in Computer Science

Skills
JavaScript, React, Node.js, AWS`)

    assert.deepEqual(
      checklist.map(({ present }) => present),
      [true, true, true, true, true, true, true],
    )
  })

  it('allows missing education, experience, and quantified achievements', () => {
    const checklist = checklistFor(`A minimal synthetic profile
Email: candidate@example.test
Skills: React and JavaScript`)

    assert.equal(checklist[1].present, true)
    assert.equal(checklist[2].present, true)
    assert.equal(checklist[3].present, false)
    assert.equal(checklist[5].present, false)
    assert.equal(checklist[6].present, false)
  })

  it('returns seven false checklist items for empty, null, undefined, and non-string input', () => {
    for (const input of ['', null, undefined, 0, 42, {}, [], false]) {
      const checklist = checklistFor(input)

      assert.equal(checklist.length, 7)
      assert.equal(checklist.every((item) => item.present === false), true)
    }
  })

  it('returns seven false checklist items for whitespace-only input', () => {
    const checklist = checklistFor(' \t\n\r ')

    assert.equal(checklist.length, 7)
    assert.equal(checklist.every((item) => item.present === false), true)
  })
})
