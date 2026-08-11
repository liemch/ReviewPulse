/** Shared server wiring for AppAuth + GitLab settings + allowlists + AI review. */

import {
  AuditWriter,
  loadSessionPolicy,
  LocalPasswordAuthProvider,
  LockoutService,
  SessionService,
  UserAdminService,
  type SessionPolicy,
} from "@reviewpulse/app-auth";
import {
  createAiReviewProvider,
  loadAiProviderConfig,
} from "@reviewpulse/ai-provider";
import { prisma } from "@reviewpulse/db";
import {
  AiReviewService,
  AllowlistAdminService,
  createDefaultCredentialProvider,
  DashboardQueryService,
  EmailAliasService,
  GitLabConnectionService,
  LiveProjectAccessService,
  MrMutationService,
  MrWorkspaceService,
} from "@reviewpulse/domain";

export type AppServices = {
  policy: SessionPolicy;
  sessions: SessionService;
  auth: LocalPasswordAuthProvider;
  users: UserAdminService;
  lockout: LockoutService;
  audit: AuditWriter;
  connections: GitLabConnectionService;
  projects: LiveProjectAccessService;
  allowlist: AllowlistAdminService;
  dashboard: DashboardQueryService;
  emails: EmailAliasService;
  mrWorkspace: MrWorkspaceService;
  mrMutations: MrMutationService;
  aiReview: AiReviewService;
};

let cached: AppServices | null = null;

export function getServices(
  env: Record<string, string | undefined> = process.env,
): AppServices {
  if (cached) {
    return cached;
  }
  const policy = loadSessionPolicy(env);
  const audit = new AuditWriter(prisma);
  const sessions = new SessionService(prisma, policy, audit);
  const lockout = new LockoutService(prisma, policy.sessionSecret);
  const auth = new LocalPasswordAuthProvider({
    prisma,
    sessions,
    lockout,
    audit,
    policy,
  });
  const users = new UserAdminService(prisma, sessions, audit);
  const credentials = createDefaultCredentialProvider(prisma);
  const connections = new GitLabConnectionService(prisma, credentials);
  const projects = new LiveProjectAccessService(prisma, credentials);
  const allowlist = new AllowlistAdminService(prisma);
  const dashboard = new DashboardQueryService(prisma, projects);
  const emails = new EmailAliasService(prisma);
  const mrWorkspace = new MrWorkspaceService(prisma, projects, credentials);
  const mrMutations = new MrMutationService(
    prisma,
    projects,
    credentials,
    audit,
  );
  const aiConfig = loadAiProviderConfig(env);
  const aiProvider = createAiReviewProvider(env, aiConfig);
  const aiReview = new AiReviewService(
    prisma,
    projects,
    credentials,
    aiProvider,
    aiConfig,
    audit,
  );

  cached = {
    policy,
    sessions,
    auth,
    users,
    lockout,
    audit,
    connections,
    projects,
    allowlist,
    dashboard,
    emails,
    mrWorkspace,
    mrMutations,
    aiReview,
  };
  return cached;
}

/** Test helper. */
export function resetServicesForTests(): void {
  cached = null;
}
