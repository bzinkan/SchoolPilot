# Share my screen

A teacher shows their own screen, a window or a browser tab to students in their
live class. Each student sees it in a normal browser tab on `school-pilot.net`.
There is no new student software: the installed ClassPilot extension already
opens a page when a teacher sends one.

It is off everywhere until a school is named (see [Turning it on](#turning-it-on)).

## What a teacher and a student see

1. In a live class the teacher presses **Share my screen**, checks who will see
   it, and Chrome asks what to share.
2. A tab opens on each chosen Chromebook with the teacher's screen in it.
3. A red bar stays on every ClassPilot page while sharing: who is watching, who
   has not opened it, **Send again**, and **Stop sharing**.
4. After Stop, students' tabs say it ended and close themselves.

A student in Focus or a Flight Path may be held on other pages, so they might not
see the share. The teacher is told before sharing. Share my screen never lifts or
changes a restriction.

## Rules the server enforces

- Only an admin or teacher who teaches the live class may share, and only with
  students signed in to that class. This is rechecked when each student is
  invited, at every teacher heartbeat, and through the ordinary command path.
- The recipients are the ones the teacher confirmed. They are never widened.
- A student can only watch. The server gives a student's page no way to send a
  picture and refuses an answer that offers one.
- A student who signs out, changes class or is removed is cut off at the video
  service, not just in the page. The student is looked up again each time their
  page connects.
- **If that cut-off cannot be confirmed, the share stops for everyone** and the
  teacher is told why. They choose the screen and the students again to go on.
  "Already closed" is not taken as proof: the service gives the same answer for
  a picture it did not close, so its own list of open pictures decides.
- A share ends when the teacher stops it, signs out or changes school, the class
  ends, or a limit is reached: 50 students, 60 minutes, and 500 GB for a school in
  a calendar month (`src/config/classpilotScreenShare.ts`).
- A share also ends within 45 seconds of the last word from the teacher's page, on
  a clock of the server's own, so it does not depend on any page still asking. A
  late word never brings it back. A share that never gets started ends after 90
  seconds.
- Picture only. No sound, camera or microphone, and SchoolPilot records nothing.

## How it works

- **Video** goes through Cloudflare Realtime: the teacher's Chrome sends one copy
  and Cloudflare passes it to each student. When a network blocks direct video,
  the same picture goes over an encrypted web connection on port 443.
- **SchoolPilot's API** makes every call to Cloudflare. The Cloudflare secret never
  reaches a browser. Browsers get connection details that belong to one share.
- **The state of a share** is one short-lived record in Redis
  (`src/services/classpilotScreenShareStore.ts`). There is no database table. Two
  API tasks can change the same record safely, because a write that lost a race
  is redone on the new record.
- **The students' link** is an ordinary `open-tab` command whose stored address is
  only `/classpilot/watch`. Each student's own one-use code is added to their
  frame as it is sent (`src/services/classpilotScreenShareLink.ts`). It is spent
  when that student's page connects, lapses after 10 minutes, and leaves the
  address at once. If a Chromebook reports the address before that, the server
  drops the code before anything is saved.
  The same is done to everything a Chromebook answers to a command, whichever way
  the answer arrives, and again when staff read it.
- **Cutting off** runs in the background and is claimed by one request, so a class
  ending does not repeat the work. One that is not confirmed stays on the share's
  record and is tried again, a few seconds later at first, until it is.
- **The clock**: every API task looks every two seconds at the shares that are due
  (one sorted list in Redis). It ends those that are over and repeats unfinished
  cut-offs. Any task can do it, so a restart loses nothing.

| Part | Where |
| --- | --- |
| Rules, with no network or storage | `src/services/classpilotScreenShareRules.ts` |
| One share from start to end | `src/services/classpilotScreenShare.ts` |
| Calls to Cloudflare | `src/services/cloudflareRealtime.ts` |
| Routes | `src/routes/classpilot/screenShare.ts` |
| Teacher's button and bar | `schoolpilot-app/src/products/classpilot/screenShare/`, `components/ScreenShareButton.jsx` |
| Student page | `schoolpilot-app/src/products/classpilot/pages/ScreenShareWatch.jsx` |

## What Cloudflare receives

The live picture of whatever the teacher shares, and the network address of each
device. No student name, email, ID or class is sent to it. A teacher who shares a
page with student information on it shows that information to the class and passes
it through Cloudflare, so the sharing window should be chosen with that in mind.

ClassPilot's ordinary screenshots of a student's Chromebook are separate. While a
student has the shared screen open, those can show it like any other tab.

Cloudflare is listed under Service Providers on the privacy page. **SchoolPilot has
promised schools 30 days' notice before adding a provider that processes student
personal information.** Settle that notice, and Cloudflare's agreement for student
data, before a school's real students use this.

## Turning it on

1. **Credentials.** In Cloudflare, make a Realtime app and a TURN key for
   production, separate from any trial. Put the four values in a private file
   outside the repository (`CF_APP_ID`, `CF_APP_SECRET`, `CF_TURN_KEY_ID`,
   `CF_TURN_KEY_SECRET`) and store them:

   ```bash
   node scripts/store-screen-share-credentials.mjs --from <private file> --profile <SchoolPilot profile>
   ```

   They become one SSM SecureString,
   `/schoolpilot/production/CLOUDFLARE_REALTIME_CREDENTIALS`. Never paste them in
   a chat, a commit or a command line. Delete the file afterwards.
2. **Release the API** with the one-release flag, then the web app as usual:

   ```bash
   ./scripts/deploy.sh production --backend --activate-emergency --enable-screen-share-video
   ```

   The flag adds the reference to the API, emergency API and worker, and checks all
   three. Later deploys carry it, so leave the flag out. It turns nothing on.
3. **Name the school** with `scripts/deploy-product-runtime-config.ps1`
   ([operations](PRODUCT_RUNTIME_CONFIG_OPERATIONS.md)):

   ```json
   { "schemaVersion": 1, "environment": {
       "CLASSPILOT_SCREEN_SHARE_MODE": "on",
       "CLASSPILOT_SCREEN_SHARE_SCHOOL_IDS": "<school id>" } }
   ```

   Adding a school later means listing every school that should have it. An empty
   list means none.

**Turning it off:** set `CLASSPILOT_SCREEN_SHARE_MODE` to `off`. The button goes,
and nobody new can join a share or start one.

## What a school's network must allow

- `school-pilot.net`, already allowed for ClassPilot.
- `turn.cloudflare.com` on TCP 443. This one is enough: it is the backup route.
- For a quicker, steadier picture, also outgoing UDP, at least to
  `turn.cloudflare.com` and `stun.cloudflare.com` on port 3478.
- If the web filter inspects encrypted traffic, exempt `turn.cloudflare.com`.
- Cloudflare publishes the [ports](https://developers.cloudflare.com/realtime/realtimekit/network-allowlist)
  and, in its [TURN questions](https://developers.cloudflare.com/realtime/turn/faq/),
  the addresses for a firewall that needs numbers. They can change.
- The teacher's Chrome must be allowed to capture the screen
  (`ScreenCaptureAllowed`). Students need no Chrome policy.

## Cost

Cloudflare includes 1,000 GB a month for the whole account, then charges $0.05 a
GB (read on 2026-12-22). The page aims for about 0.8 Mbps a student, so 25
students for 15 minutes is about 2 GB. A still slide uses much less.

## If something looks wrong

| What the teacher sees | Likely cause |
| --- | --- |
| No button | The school is not named, the credentials are incomplete, or there is no live class |
| "Not opened" for one student | Asleep, offline, or held in Focus. **Send again** makes a fresh link |
| Everyone "Connecting…" | The school network blocks `turn.cloudflare.com` as well as direct video |
| It ended by itself | The bar says why: class ended, time, data, a student who could not be cut off for certain, or the teacher's page lost its connection |

The API logs a line starting `[ScreenShare]` when Cloudflare refuses a call or a
cut-off fails. It never holds a name, a link or a credential.

## Tests

- `tests/classpilot-screen-share.test.ts` (rules and service),
  `…-routes.integration.test.ts` (who may do what, on Postgres),
  `…-redis.integration.test.ts` (two tasks changing one share).
- `schoolpilot-app`: `npm run test:classpilot-screen-share-browser` runs both pages
  in Chrome with real video between them.

Not proven by those tests: a real Chromebook, a real school network, a share longer
than a few minutes, and a Chromebook that sleeps and wakes.
