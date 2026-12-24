# ADR 0001 — Locked stack, pinned stable majors

Date: 2026-12-24 · Status: Accepted (owner-approved plan)

The technology stack in `docs/IMPLEMENTATION_PLAN.md` §1 is locked and must not
change without owner approval.

Within that stack, Phase 0 pins the latest **stable, widely-supported majors**
rather than bleeding-edge releases, for commercial reliability:

| Piece                      | Pinned              | Note                                                        |
| -------------------------- | ------------------- | ----------------------------------------------------------- |
| Next.js                    | 15.x                | App Router, React 19                                        |
| NestJS                     | 11.x                |                                                             |
| Prisma                     | 6.x                 |                                                             |
| Tailwind CSS               | 3.4.x               | Classic shadcn/ui setup (`components.json`, CSS variables)  |
| TypeScript                 | 5.9.x               | Strict mode everywhere                                      |
| Zod                        | 3.x                 | Frontend + env validation; backend DTOs use class-validator |
| BullMQ / ioredis           | 5.x / 5.x           | Worker is a separate process/entrypoint                     |
| Vitest / Jest / Playwright | 3.x / 29.x / 1.x    |                                                             |
| Node.js                    | >=22 (CI on 22 LTS) | Muse VM runs Node 24; no Node-24-only APIs                  |

Upgrading a major later is a deliberate, tested change — not a drive-by.
Tooling choices approved with the plan: pnpm workspaces monorepo
(`apps/web`, `apps/api`, `packages/db`, `packages/shared`), no Turborepo yet.
