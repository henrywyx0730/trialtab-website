This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Browser smoke tests

Run the isolated Chromium suite with:

```bash
npm run test:e2e
```

The runner uses Node 24.21.0, creates a disposable SQLite database in the
operating system temporary directory, deploys committed migrations, starts a
dedicated local Webpack development server on `127.0.0.1:3417`, and removes the
database after the run. It refuses repository-local databases and never uses
`dev.db`, live email delivery, or a public test-login route.

Playwright reports, traces, screenshots, and saved browser authentication state
are ignored by Git. Install Chromium once with `npx playwright install chromium`
when preparing a new development machine.

The same suite can target the authorized disposable Neon schema database with
`npm run test:e2e:postgresql`. The runner requires the guarded
`TRIALTAB_CONCURRENCY_*` target variables documented in
`docs/testing/postgresql-browser-e2e.md`, plus the exact browser-specific
`TRIALTAB_E2E_CONFIRM_POSTGRES_WRITES=BROWSER_E2E:<database>@<branch-id>`
confirmation. It verifies the canonical database marker, direct and pooled
endpoints, completed baseline migration and checksum, complete schema catalog,
and zero application rows before seeding. Test records use a unique run
identifier and successful cleanup runs in one guarded transaction using only
verified fixture IDs. Failed remote runs preserve their evidence. Connection
URLs are never written to browser fixture state or reports.

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
