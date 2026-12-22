import os from 'node:os'
import path from 'node:path'
import { openDatabase } from './db.js'
import {
  createAnnotationRepo, createAttachmentRepo, createGithubSettingsRepo, createLogRepo, createMediaRepo, createPlayConfigRepo, createPresetRepo,
  createProjectChatRepo, createProjectRepo, createScanRootRepo, createSessionRepo, createTaskRepo,
  type AnnotationRepo, type AttachmentRepo, type GithubSettingsRepo, type LogRepo, type MediaRepo, type PlayConfigRepo, type PresetRepo,
  type ProjectChatRepo, type ProjectRepo, type ScanRootRepo, type SessionRepo, type TaskRepo,
} from './repos.js'

export interface StoreOptions { home?: string }

export interface Store {
  close(): void
  readonly home: string
  projects: ProjectRepo
  projectChat: ProjectChatRepo
  scanRoots: ScanRootRepo
  presets: PresetRepo
  tasks: TaskRepo
  sessions: SessionRepo
  logs: LogRepo
  playConfigs: PlayConfigRepo
  media: MediaRepo
  annotations: AnnotationRepo
  attachments: AttachmentRepo
  githubSettings: GithubSettingsRepo
}

export function openStore(options: StoreOptions = {}): Store {
  const home = path.resolve(options.home ?? process.env.SOMA_KANBAN_HOME ?? path.join(os.homedir(), '.soma-kanban'))
  const db = openDatabase(home)
  return {
    home,
    close: () => db.close(),
    projects: createProjectRepo(db),
    projectChat: createProjectChatRepo(db),
    scanRoots: createScanRootRepo(db),
    presets: createPresetRepo(db),
    tasks: createTaskRepo(db),
    sessions: createSessionRepo(db),
    logs: createLogRepo(db),
    playConfigs: createPlayConfigRepo(db),
    media: createMediaRepo(db),
    annotations: createAnnotationRepo(db),
    attachments: createAttachmentRepo(db),
    githubSettings: createGithubSettingsRepo(db),
  }
}

export type * from './repos.js'
