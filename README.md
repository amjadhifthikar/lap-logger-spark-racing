# Lap Timers + SpeedBay 24H race strategy

One app for the 24-hour race:

- **Race strategy** (`http://localhost:3000`): stint planner, planned vs live 24-hour bars, rule checks
  (90-min stints, 22 stops, driver minimums, pit closure, back-to-back drivers), ballast, kart ratings,
  and race-day buttons (Green flag, Pit in, Pit out, Red flag, Chequered flag, Replan rest of race).
- **Live timing** (`http://localhost:3000/timing.html`): logs every lap of every team from a Speedhive
  live timing session and shows a lap-by-lap dashboard.

The two are linked: in **Setup → Live timing**, paste the Speedhive link, press **Track** and enter your
kart number. Race day then shows your position, laps, gap and stint lap times; the stint log gets laps,
average and best per stint; lap estimates use each driver's measured lap; and the app prompts you when
the kart seems to have pitted, crossed the line after Pit in, or is lapping slower than usual (possible bad kart).
Pit in / Pit out stay manual so the official stint times are the ones you press.

The plan and race log are saved in `data/strategy/state.json` on the laptop running the app. Any phone or
laptop on the same Wi-Fi can open the address printed at start-up and sees live updates. Use
**Setup → Download backup** before race day.

## Run

```
npm install
npx playwright install chromium   # first time only
npm start                          # strategy at http://localhost:3000, lap dashboard at /timing.html
```

Optionally start tracking straight away: `node server.js <speedhive session link>`.

## Live timing dashboard

1. Paste a link like `https://speedhive.mylaps.com/livetiming/<event>/sessions/<session>` and press **Track**.
2. *(Optional)* **Team names**: one line per kart, `536 = Team Rocket`. Karts you don't list keep the Speedhive name. You can change names at any time.
3. Keep the app running for the whole race. Laps are only captured while it runs.

## How it works

Speedhive's data API needs a private key, so the app opens the public page in a headless Chromium,
reads the timing table once a second, and records a lap whenever a kart's lap count goes up.
The lap time is the change in that kart's *Total Time* (exact), falling back to *Last Lap*.
If a poll is missed and a kart jumps two laps, the skipped lap is worked out from the totals (shown in italics).

- Data is saved to `data/<session-id>.json` after each update, so a restart keeps the history (resume from the dashboard).
- **Export CSV** downloads every logged lap.
- Pit / slow laps are laps over 125% of that team's median lap. They split a team's laps into stints and can be hidden from the chart.
- If the page stops updating for 90 s mid-race, it is reloaded. After the chequered flag plus 3 quiet minutes, logging stops.
