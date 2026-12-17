# noma dMRV

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

Open MRV for carbon removal.

noma is open-source dMRV software for biochar plants. dMRV means digital
monitoring, reporting and verification. Your team records each delivery,
production run and draw once. The same records run the plant, get carbon credits
issued and show buyers the proof.

Website: [noma.maji.studio](https://noma.maji.studio). It shows the [product](https://noma.maji.studio/product), explains [why noma is open source](https://noma.maji.studio/why) and is where to [get started](https://noma.maji.studio/get-started).

The project is under active development and is not yet a production system.

## Why it matters

A carbon credit is worth what its records can prove. Buyers and verifiers ask
where a tonne came from. noma answers from the records themselves.

- **Every figure has a source.** Open a figure and follow it back to the
  weighbridge ticket, the moisture reading and the share of each production run.
- **The math is public.** The calculations follow Isometric's biochar protocol
  and live in [`src/lib/calculations`](src/lib/calculations). They cover dry
  mass, transport, durability and the carbon a tonne of biochar stores. You or
  your verifier can read, run and test them.
- **Your data stays yours.** Run noma on your own servers or let us host it.
  The code is the same either way.
- **Built where biochar is made.** We build noma with Dark Earth Carbon at a
  working plant in Mafinga, Tanzania.

## What it does

### Run the plant

- Record feedstock deliveries, production runs and draws on a phone at the
  reactor. Each entry links to the one before it.
- See the stock of every bin: wet mass for feedstock bins, dry biochar and
  moisture for biochar bins. Biochar drawn from a bin stays traced to the
  production runs it came from.
- noma refuses values that cannot be true, such as a dry output above the dry
  input.

### Get credits issued

- Production energy and transport emissions come off the carbon the biochar
  stores. Each amount sits on the record where the work happened.
- Record samples, lab results and durability evidence for each credit batch.
- Each Removal lists its evidence and shows what is missing before you submit
  it to Isometric Certify.

### Sell with proof

- Trace an application back to its feedstock sources, or see where the biochar
  of a production run ended up.
- Tickets, transport documents, photos and lab results sit on the record they
  prove.
- Follow a credit batch on the map, record by record, from the feedstock source
  to the field.

### Across your sites

- One account holds every facility and reactor. Each organization sees only its
  own records.
- Connect your own software and AI tools through the REST and MCP API.

## Technology

- Next.js 16, React 19, and TypeScript
- PostgreSQL with Drizzle ORM
- Better Auth
- React Query, React Hook Form, and Zod
- Tailwind CSS and Base UI
- Vitest and Playwright

## Getting started

### Prerequisites

- Node.js 20+
- [pnpm](https://pnpm.io/)
- Docker Desktop, for the local PostgreSQL database

### Setup

1. Clone the repository:

   ```bash
   git clone https://github.com/Maji-Studio/noma-dmrv.git
   cd noma-dmrv
   ```

2. Install dependencies:

   ```bash
   pnpm install
   ```

3. Create a local environment file and review the documented variables:

   ```bash
   cp .env.example .env.local
   ```

4. Start the development environment:

   ```bash
   pnpm dev
   ```

The development command starts PostgreSQL and runs the app at
[http://localhost:3100](http://localhost:3100). If the local schema is new or
out of date, run `pnpm db:migrate` before starting the app.

## Architecture

Application code follows a layered flow:

```text
UI components
  -> hooks/        React Query client state
  -> fn/           validated server actions
  -> data-access/  authorization and database queries
  -> db/           database connection and schema
```

Each layer imports only from the layer below it. Server actions validate inputs,
and the data-access layer enforces authentication and authorization before every
database operation.

## Common commands

| Command | Purpose |
| --- | --- |
| `pnpm dev` | Start the app and local PostgreSQL database |
| `pnpm build` | Build the production application |
| `pnpm lint` | Run ESLint |
| `pnpm typecheck` | Run the TypeScript compiler without emitting files |
| `pnpm test` | Run the Vitest test suite |
| `pnpm test:e2e` | Run the Playwright end-to-end suite |
| `pnpm db:generate` | Generate Drizzle migrations |
| `pnpm db:migrate` | Apply database migrations |
| `pnpm db:studio` | Open Drizzle Studio |

## Documentation

- [Architecture](docs/architecture.md)
- [Domain glossary](GLOSSARY.md)
- [Adding a feature](TEMPLATE_USAGE.md)
- [Authentication and organization scope](docs/auth.md)
- [Database](docs/database.md)
- [Schema overview](docs/schema-overview.md)
- [Forms](docs/forms.md)
- [Security](docs/security.md)
- [Object storage](docs/storage.md)
- [Testing](docs/testing.md)
- [Traceability](docs/traceability.md)
- [Isometric requirements knowledge base](docs/isometric/README.md)
- [Troubleshooting](docs/troubleshooting.md)

## Contributing

Issues and pull requests are welcome. Please keep changes focused, follow the
existing layered architecture, and run the relevant lint, type, and test checks
before opening a pull request. Development branches target `staging`.

## Security

Do not report security vulnerabilities in a public issue. Contact
[Maji Studio](mailto:kenji@maji.studio) privately instead.

## License

Licensed under the [MIT License](LICENSE).
