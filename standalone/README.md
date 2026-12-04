# Packing List Checker — standalone web version

This folder is a self-contained copy of the Packing List Checker that can
be hosted on any static host (it is what the Vercel project deploys).

It is the same app as the Muse Space version — same design, same
calculations, same detail-row checker for factory packing lists — with one
difference: instead of the Space's shared storage, each visitor's checks,
signature and settings are saved in their own browser (localStorage).
That makes it safe to share publicly for testing and feedback: nobody can
see anyone else's data.

## Develop

```sh
bun install
bun run dev
```

## Build

```sh
bun run build   # outputs dist/
```

## Vercel

The Vercel project `packing-list-checker` is set with:

- Root Directory: `standalone`
- Framework Preset: Vite

Pushes to `main` deploy to production; pushes to other branches create
preview deployments.
