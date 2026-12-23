-- ADM-08: Per-session tracking and administration
-- Additive table with ON DELETE RESTRICT to prevent ADM-07 deletion of users with session history.

CREATE TABLE "user_sessions" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastActiveAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(6) NOT NULL,
    "revokedAt" TIMESTAMPTZ(6),
    "deviceLabel" VARCHAR(120),
    "refreshVersion" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "user_sessions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "user_sessions_organizationId_userId_revokedAt_expiresAt_idx"
    ON "user_sessions"("organizationId", "userId", "revokedAt", "expiresAt");

CREATE INDEX "user_sessions_userId_createdAt_idx"
    ON "user_sessions"("userId", "createdAt");

ALTER TABLE "user_sessions"
    ADD CONSTRAINT "user_sessions_organizationId_fkey"
    FOREIGN KEY ("organizationId") REFERENCES "organizations"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "user_sessions"
    ADD CONSTRAINT "user_sessions_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
