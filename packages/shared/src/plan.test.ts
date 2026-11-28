import { describe, expect, it } from 'vitest'
import { PLAN_END_MARKER, PLAN_START_MARKER, PlanSectionError, readPlanSection, stripPlanSection, writePlanSection } from './plan.js'

const block = (plan: string) => `${PLAN_START_MARKER}\n${plan}\n${PLAN_END_MARKER}`

describe('readPlanSection', () => {
  it('returns null when the description has no plan section', () => {
    expect(readPlanSection('子タスクを並べ替えたい')).toBeNull()
  })

  it('returns null for an empty description', () => {
    expect(readPlanSection('')).toBeNull()
  })

  it('returns the text between the markers without surrounding newlines', () => {
    expect(readPlanSection(`依頼\n\n${block('## 計画\n### T-001')}`)).toBe('## 計画\n### T-001')
  })

  it('reflects a human edit inside the markers', () => {
    const edited = `依頼\n\n${PLAN_START_MARKER}\n人が直した計画\n${PLAN_END_MARKER}\n追記`
    expect(readPlanSection(edited)).toBe('人が直した計画')
  })

  it.each([
    ['start only', `依頼\n${PLAN_START_MARKER}\n計画`],
    ['end only', `依頼\n計画\n${PLAN_END_MARKER}`],
    ['end before start', `${PLAN_END_MARKER}\n計画\n${PLAN_START_MARKER}`],
    ['two sections', `${block('a')}\n${block('b')}`],
  ])('throws broken_markers when the markers are broken (%s)', (_label, description) => {
    expect(() => readPlanSection(description)).toThrow(expect.objectContaining({ reason: 'broken_markers' }))
  })
})

describe('writePlanSection', () => {
  it('appends the section below the request when there is none', () => {
    expect(writePlanSection('依頼文', '## 計画')).toBe(`依頼文\n\n${block('## 計画')}`)
  })

  it('writes only the section when the description is empty', () => {
    expect(writePlanSection('', '## 計画')).toBe(block('## 計画'))
  })

  it('replaces only the section and keeps text before and after it', () => {
    const before = `依頼文\n\n${block('古い計画')}\n\n人のメモ`
    expect(writePlanSection(before, '新しい計画')).toBe(`依頼文\n\n${block('新しい計画')}\n\n人のメモ`)
  })

  it('round-trips with readPlanSection', () => {
    expect(readPlanSection(writePlanSection('依頼文', '  ## 計画\n- T-001  '))).toBe('## 計画\n- T-001')
  })

  it('throws marker_in_plan when the plan itself contains a marker', () => {
    expect(() => writePlanSection('依頼文', `計画 ${PLAN_END_MARKER}`)).toThrow(expect.objectContaining({ reason: 'marker_in_plan' }))
  })

  it('throws PlanSectionError instead of guessing when the existing markers are broken', () => {
    expect(() => writePlanSection(`依頼\n${PLAN_START_MARKER}\n計画`, '新しい計画')).toThrow(PlanSectionError)
  })
})

describe('stripPlanSection', () => {
  it('returns the description unchanged when there is no plan section', () => {
    expect(stripPlanSection('依頼文')).toBe('依頼文')
  })

  it('keeps the request and the notes but drops the plan', () => {
    expect(stripPlanSection(`依頼文\n\n${block('計画')}\n\n人のメモ`)).toBe('依頼文\n\n人のメモ')
  })

  it('returns an empty string when the description is only the plan', () => {
    expect(stripPlanSection(block('計画'))).toBe('')
  })

  it('returns the whole description when the markers are broken so nothing is lost', () => {
    const broken = `依頼\n${PLAN_START_MARKER}\n計画`
    expect(stripPlanSection(broken)).toBe(broken)
  })
})
