import { API_PATHS, type ListTaskAnnotationsResponse, type TaskAnnotation } from '@soma-kanban/shared'
import type { ApiClient } from '../../../lib/api/client'

// ApiClient に専用メソッドが無いので、Bearer 付き GET の getBlob を使う
export async function loadReworkHistory(api: Pick<ApiClient, 'getBlob'>, taskId: string): Promise<TaskAnnotation[]> {
  const blob = await api.getBlob(API_PATHS.taskAnnotations(encodeURIComponent(taskId)))
  return (JSON.parse(await blob.text()) as ListTaskAnnotationsResponse).annotations
}
