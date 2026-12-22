/** テスト用。mount 済みの RunView へ taskId の切替を伝えるための、リアクティブな props */
export function createRunViewProps<T extends object>(initial: T): T {
  const props = $state(initial)
  return props
}
