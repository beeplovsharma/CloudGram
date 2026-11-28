# CloudGram

A personal cloud drive that stores files in your own Telegram channel. Web app first.

**Status:** sign-in is built. Listing and transferring files is not.

## Run

    npm install
    npm run dev      # http://localhost:5173
    npm test
    npm run build

`npm run dev` uses real Telegram. Each user enters their own API ID and hash
(from [my.telegram.org](https://my.telegram.org)) in the app.

`npm run demo` uses a pretend Telegram: API ID `12345`, hash
`0123456789abcdef0123456789abcdef`, code `12345`. A number ending in `00` also
asks for the password `demo`.

## Sign-in

    API ID ─► phone ─► code ─► password (if set) ─► allow storage channel ─► My files
                └────── QR code ──────┘

- The flow is in `src/core/auth/controller.ts`; the Telegram calls are in
  `src/adapters/telegram/`.
- Logging out ends the session and keeps the API ID. "Change API ID" removes it.
- The session and API hash are stored encrypted in IndexedDB. A malicious script on the site
  could still use it, so production builds set a strict content security policy.
  Do not add third-party scripts.
- Not supported: setting up a Telegram login email, and creating new accounts.

## Layout

    src/app/        startup and preferences; chooses the adapters
    src/core/       pure logic and interfaces: no React, no Telegram
    src/features/   screens
    src/adapters/   implementations of what the core needs

`src/core/__tests__/boundaries.test.ts` fails if core code imports anything
outside `src/core`. To swap Telegram libraries or add a platform, write a new
adapter.

## Next

1. Append-only change log for the file catalog, with snapshots, so the cost of
   one change does not grow with the size of the library.
2. Uploads and downloads, including files of 2 GB or more.

## Reference

The approach was informed by studying
[senapati484/teledrive](https://github.com/senapati484/teledrive) (GPL-3.0).
No code is copied from it. Copying its code would put this project under
GPL-3.0.
