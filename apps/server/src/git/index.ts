export { GitError } from './exec.js'
export { scanRoot, syncScanRoot, resolveManualProject, type DiscoveredRepo } from './scan.js'
export {
  createWorktreeService, worktreeBaseDir, taskBranchName, ensureSomaExcluded, type WorktreeService,
} from './worktree.js'
export {
  createIntegrationService, assertIntegrationBranch, assertAllowedIntegrationGit,
  type IntegrationService, type IntegrationSource, type IntegrationOutcome,
} from './integration.js'
export { GhError, runGh, describeGithubFailure, type GhRunner } from './gh.js'
export { createGithubCli, mediaBranchName, type GithubCli, type GithubIssue, type MediaBlob } from './github-cli.js'
