// 親（coordinator）の計画は、タスクの概要（description）の目印の間に置く。
// 人が書いた依頼文と同じ欄に置くのは、データの形を変えずに今の編集ダイアログで人が直せるようにするため。
// 親は目印の中だけを書き換え、目印の外（依頼文・人のメモ）には触れない
export const PLAN_START_MARKER = '<!-- plan:start -->'
export const PLAN_END_MARKER = '<!-- plan:end -->'

/**
 * broken_markers: 目印が壊れている（片方だけ・逆順・複数）。どこが計画か推測で決めると人の文章を消しうるので、人に直してもらう
 * marker_in_plan: 計画の本文に目印が入っている（そのまま書くと次から計画欄を読めなくなる）
 */
export class PlanSectionError extends Error {
  constructor(readonly reason: 'broken_markers' | 'marker_in_plan', message: string) {
    super(message)
  }
}

interface PlanSection {
  before: string
  plan: string
  after: string
}

function countOccurrences(text: string, needle: string): number {
  return text.split(needle).length - 1
}

function locatePlanSection(description: string): PlanSection | null {
  const startCount = countOccurrences(description, PLAN_START_MARKER)
  const endCount = countOccurrences(description, PLAN_END_MARKER)
  if (startCount === 0 && endCount === 0) return null
  const start = description.indexOf(PLAN_START_MARKER)
  const end = description.indexOf(PLAN_END_MARKER)
  if (startCount !== 1 || endCount !== 1 || end < start) {
    throw new PlanSectionError('broken_markers', '計画欄の目印が壊れています。概要の <!-- plan:start --> と <!-- plan:end --> を 1 組に直してください')
  }
  return {
    before: description.slice(0, start),
    plan: description.slice(start + PLAN_START_MARKER.length, end),
    after: description.slice(end + PLAN_END_MARKER.length),
  }
}

/** 計画欄の中身。計画欄が無ければ null */
export function readPlanSection(description: string): string | null {
  const section = locatePlanSection(description)
  return section === null ? null : section.plan.trim()
}

/** 計画欄だけを plan に差し替えた概要を返す。計画欄が無ければ依頼文の下に足す */
export function writePlanSection(description: string, plan: string): string {
  if (plan.includes(PLAN_START_MARKER) || plan.includes(PLAN_END_MARKER)) {
    throw new PlanSectionError('marker_in_plan', '計画の本文に計画欄の目印を含めることはできません')
  }
  const block = `${PLAN_START_MARKER}\n${plan.trim()}\n${PLAN_END_MARKER}`
  const section = locatePlanSection(description)
  if (section === null) {
    const request = description.trimEnd()
    return request === '' ? block : `${request}\n\n${block}`
  }
  return `${section.before}${block}${section.after}`
}

/** 計画欄を除いた概要（人が書いた依頼文とメモ）。目印が壊れていたら、何も落とさないよう概要をそのまま返す */
export function stripPlanSection(description: string): string {
  try {
    const section = locatePlanSection(description)
    if (section === null) return description
    return `${section.before.trimEnd()}\n\n${section.after.trimStart()}`.trim()
  } catch (error) {
    if (error instanceof PlanSectionError) return description
    throw error
  }
}
