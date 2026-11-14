# Lap Timers

Logs every lap of every team from a Speedhive live timing session and shows a lap-by-lap dashboard.

## Run

```
npm install
npx playwright install chromium   # first time only
npm start                          # dashboard at http://localhost:3000
```

Optionally start tracking straight away: `node server.js <speedhive session link>`.

## Use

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
