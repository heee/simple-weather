// Run: node tests/stars.test.js
// Builds synthetic Open-Meteo responses for Houston and checks the stargazing verdicts.
'use strict';
const assert = require('assert');
const path = require('path');
globalThis.SunCalc = require(path.join(__dirname, '..', 'vendor', 'suncalc.js'));
require(path.join(__dirname, '..', 'logic.js'));
const L = globalThis.SWLogic;

const TZ = 'America/Chicago';
const HOUSTON = { id: 'h', name: 'Houston', region: 'TX', lat: 29.76, lon: -95.37 };
const HOUR = 36e5;

// Local midnight (CDT, UTC-5) of the first forecast day.
function fixture(firstDayUTCMidnight, cloudAt, popAt = () => 0, days = 8) {
  const t0 = firstDayUTCMidnight / 1000;
  const hourly = { time: [], temperature_2m: [], precipitation_probability: [], cloud_cover: [], weather_code: [], is_day: [] };
  for (let i = 0; i < days * 24; i++) {
    const t = t0 + i * 3600;
    const ms = t * 1000;
    const p = L.parts(ms, TZ);
    hourly.time.push(t);
    hourly.temperature_2m.push(70);
    hourly.precipitation_probability.push(popAt(p, ms));
    hourly.cloud_cover.push(cloudAt(p, ms));
    hourly.weather_code.push(0);
    hourly.is_day.push(p.h >= 7 && p.h < 19 ? 1 : 0);
  }
  const daily = { time: [], weather_code: [], temperature_2m_max: [], temperature_2m_min: [], precipitation_probability_max: [], sunrise: [], sunset: [] };
  for (let d = 0; d < days; d++) {
    const t = t0 + d * 86400;
    const s = SunCalc.getTimes(new Date(t * 1000 + 12 * HOUR), HOUSTON.lat, HOUSTON.lon);
    daily.time.push(t);
    daily.weather_code.push(0);
    daily.temperature_2m_max.push(84);
    daily.temperature_2m_min.push(66);
    daily.precipitation_probability_max.push(0);
    daily.sunrise.push(Math.round(+s.sunrise / 1000));
    daily.sunset.push(Math.round(+s.sunset / 1000));
  }
  const current = { temperature_2m: 70, apparent_temperature: 70, weather_code: 0, cloud_cover: 0, wind_speed_10m: 5, wind_direction_10m: 180, is_day: 1 };
  return { timezone: TZ, hourly, daily, current };
}

const at = iso => Date.parse(iso);
const run = (data, nowISO) => L.build(HOUSTON, { fetchedAt: at(nowISO), data }, at(nowISO));
let passed = 0;
function check(name, fn) { fn(); passed++; console.log('ok  ' + name); }

// ---- Night 1: Wed 21 Oct 2026, waxing gibbous (full moon 26 Oct), clear all night ----
const oct21 = at('2026-10-21T05:00:00Z');
const clear = fixture(oct21, () => 6);

// Reference values from the US Naval Observatory almanac (aa.usno.navy.mil), Houston 29.76 N 95.37 W, CDT:
//   21 Oct: sunset 18:45, end civil twilight 19:09, moonrise 16:07, waxing gibbous 78%
//   22 Oct: moonset 03:50, begin civil twilight 07:04, sunrise 07:28
//    9 Nov: new moon, 0% (CST: moonrise 08:07, moonset 18:32)
const near = (ms, iso, minutes, what) =>
  assert.ok(Math.abs(ms - at(iso)) <= minutes * 6e4, `${what}: got ${new Date(ms).toISOString()}, expected ≈ ${iso}`);

check('astronomy for Houston, 21–22 Oct 2026 matches the USNO almanac', () => {
  const s = SunCalc.getTimes(new Date(oct21 + 12 * HOUR), HOUSTON.lat, HOUSTON.lon);
  near(+s.sunset, '2026-10-21T23:45:00Z', 2, 'sunset');
  near(+s.dusk, '2026-10-22T00:09:00Z', 2, 'end of civil twilight');
  const s22 = SunCalc.getTimes(new Date(oct21 + 36 * HOUR), HOUSTON.lat, HOUSTON.lon);
  near(+s22.dawn, '2026-10-22T12:04:00Z', 2, 'begin civil twilight');
  near(+s22.sunrise, '2026-10-22T12:28:00Z', 2, 'sunrise');
  const ev = L.moonEvents(at('2026-10-21T17:00:00Z'), 24, HOUSTON.lat, HOUSTON.lon);
  near(ev.rise, '2026-10-21T21:07:00Z', 5, 'moonrise');
  near(ev.set, '2026-10-22T08:50:00Z', 5, 'moonset');
  const ill = SunCalc.getMoonIllumination(new Date(at('2026-10-21T17:00:00Z')));
  assert.strictEqual(L.phaseName(ill.phase), 'Waxing gibbous');
  assert.ok(Math.abs(ill.fraction - 0.78) < 0.04, 'about 78% lit, got ' + ill.fraction);
});

check('afternoon: tonight is bright-moon Fair, pre-dawn Great, best is pre-dawn', () => {
  const m = run(clear, '2026-10-21T20:00:00Z'); // 3 pm CDT
  assert.strictEqual(m.isNight, false);
  const { tonight, predawn, best } = m.stars;
  assert.strictEqual(tonight.verdict.text, 'Fair · bright moon');
  assert.strictEqual(tonight.detail, 'Clear · 6% cloud');
  assert.ok(tonight.bright && tonight.moonUpShare > 0.5);
  assert.strictEqual(predawn.verdict.text, 'Great');
  assert.ok(!predawn.bright, 'moon has set before 4:30 am');
  assert.ok(/^Thu 4:30 – 6:[34][05] am$/.test(predawn.when), predawn.when);
  assert.ok(/^8(:0[05])? pm – 1 am$/.test(tonight.when), tonight.when);
  assert.strictEqual(best.kind, 'predawn');
});

check('9 pm: night layout, inside the evening window so "Stars now"', () => {
  const m = run(clear, '2026-10-22T02:00:00Z'); // 9 pm CDT
  assert.strictEqual(m.isNight, true);
  const h = m.stars.hero;
  assert.strictEqual(h.title, 'Stars now');
  assert.strictEqual(h.win.kind, 'tonight');
  assert.strictEqual(h.other.kind, 'predawn');
  assert.ok(/bright moon up/.test(h.summary), h.summary);
});

check('5:42 am: hero is pre-dawn, "Stars now", moon has set, dark until nautical dawn', () => {
  const m = run(clear, '2026-10-22T10:42:00Z');
  const h = m.stars.hero;
  assert.strictEqual(m.isNight, true);
  assert.strictEqual(h.title, 'Stars now');
  assert.strictEqual(h.win.kind, 'predawn');
  assert.strictEqual(h.win.verdict.text, 'Great');
  assert.strictEqual(h.summary, 'moon has set');
  assert.ok(/^Dark sky until 6:[34][05] am$/.test(h.dark), h.dark);
  assert.strictEqual(h.other.kind, 'tonight');
  assert.ok(h.other.start > at('2026-10-22T10:42:00Z'), 'next tonight, not the one that passed');
});

check('2 am: passed tonight window rolls to the next night', () => {
  const m = run(clear, '2026-10-22T07:00:00Z');
  assert.strictEqual(L.parts(m.stars.tonight.start, TZ).date, '2026-10-22');
  assert.strictEqual(L.parts(m.stars.predawn.start, TZ).date, '2026-10-22');
});

check('rain chance of 40% or more forces Poor', () => {
  const wet = fixture(oct21, () => 5, p => (p.h >= 4 && p.h < 7 ? 45 : 0));
  const m = run(wet, '2026-10-21T20:00:00Z');
  assert.strictEqual(m.stars.predawn.verdict.text, 'Poor');
  assert.strictEqual(m.stars.best.kind, 'tonight');
});

check('partly cloudy and dark is Good; cloudy is Poor; both Poor drops the pill', () => {
  const partly = fixture(oct21, p => (p.h >= 4 && p.h < 7 ? 35 : 80));
  const m = run(partly, '2026-10-21T20:00:00Z');
  assert.strictEqual(m.stars.predawn.verdict.text, 'Good');
  assert.strictEqual(m.stars.predawn.detail, 'Partly · 35% cloud');
  assert.strictEqual(m.stars.tonight.verdict.text, 'Poor');
  const overcast = run(fixture(oct21, () => 90), '2026-10-21T20:00:00Z');
  assert.strictEqual(overcast.stars.best, null);
});

// ---- Night 2: Mon 9 Nov 2026, new moon — tonight should be dark ----
check('new moon night: clear tonight is Great', () => {
  const nov9 = at('2026-11-09T06:00:00Z'); // CST, UTC-6
  const m = run(fixture(nov9, () => 10), '2026-11-09T20:00:00Z');
  assert.ok(m.stars.moon.pct < 5, 'moon almost new, got ' + m.stars.moon.pct + '%');
  assert.strictEqual(m.stars.tonight.verdict.text, 'Great');
  assert.strictEqual(m.stars.moon.name, 'New moon');
});

// ---- 7-night outlook ----
check('outlook: 7 nights from tonight, all sure, one best', () => {
  const data = fixture(oct21, () => 6, undefined, 11);
  const o = run(data, '2026-10-21T20:00:00Z').stars.outlook; // 3 pm CDT
  assert.strictEqual(o.length, 7);
  assert.deepStrictEqual(o.slice(0, 3).map(n => n.name), ['Tonight', 'Thu', 'Fri']);
  assert.strictEqual(o[0].date, 'Oct 21');
  assert.ok(o.every(n => !n.far));
  assert.strictEqual(o[0].evening.verdict.text, 'Fair · bright moon');
  assert.strictEqual(o[0].morning.verdict.text, 'Great');
  assert.ok(o.every(n => !n.evening.noData && !n.morning.noData), '11 days covers every night');
  const best = o.filter(n => n.best);
  assert.strictEqual(best.length, 1);
  assert.ok(!best[0].far);
});

check('outlook: before sunrise the current night leads as "Now" with its evening over', () => {
  const o = run(fixture(oct21, () => 6, undefined, 11), '2026-10-22T08:00:00Z').stars.outlook; // 3 am CDT
  assert.strictEqual(o[0].name, 'Now');
  assert.strictEqual(o[0].date, 'Oct 21');
  assert.strictEqual(o[0].evening.verdict.text, 'Over');
  assert.notStrictEqual(o[0].morning.verdict.text, 'Over');
  assert.strictEqual(o[1].name, 'Tonight');
});

check('outlook: nights past the forecast say "No data"', () => {
  const o = run(fixture(oct21, () => 6, undefined, 5), '2026-10-21T20:00:00Z').stars.outlook; // only 5 days
  assert.strictEqual(o[6].evening.verdict.text, 'No data');
  assert.strictEqual(o[6].morning.detail, 'Beyond the forecast');
});

check('fog makes a window Poor; haze is only noted', () => {
  const data = fixture(oct21, () => 6);
  data.hourly.visibility = data.hourly.time.map(t => {
    const p = L.parts(t * 1000, TZ);
    return p.date === '2026-10-22' && p.h >= 4 && p.h < 7 ? 600 : p.h >= 20 ? 3000 : 24000;
  });
  const m = run(data, '2026-10-21T20:00:00Z');
  assert.strictEqual(m.stars.predawn.verdict.text, 'Poor');
  assert.strictEqual(m.stars.predawn.detail, 'Clear · 6% cloud · fog');
  assert.strictEqual(m.stars.tonight.verdict.text, 'Fair · bright moon');
  assert.strictEqual(m.stars.tonight.detail, 'Clear · 6% cloud · haze');
  assert.strictEqual(L.hazeClass(999), 'fog');
  assert.strictEqual(L.hazeClass(4999), 'haze');
  assert.strictEqual(L.hazeClass(5000), null);
});

check('outlook: hourly detail runs sunset to sunrise with windows and moon flagged', () => {
  const o = run(fixture(oct21, () => 6, undefined, 11), '2026-10-21T20:00:00Z').stars.outlook;
  const hrs = o[0].hours;
  assert.ok(hrs.length >= 12 && hrs.length <= 14, 'hours: ' + hrs.length);
  assert.strictEqual(hrs[0].label, '6p');
  assert.strictEqual(hrs[hrs.length - 1].label, '7a');
  assert.ok(!hrs[0].dark && hrs.find(h => h.label === '10p').dark, 'twilight is not dark, 10 pm is');
  assert.ok(hrs.find(h => h.label === '10p').evening && hrs.find(h => h.label === '5a').morning);
  assert.ok(hrs.find(h => h.label === '9p').moonUp, 'waxing gibbous up in the evening');
  assert.ok(!hrs.find(h => h.label === '5a').moonUp, 'and set by 5 am');
});

check('verdict table', () => {
  assert.strictEqual(L.verdict('Clear', false, 0).text, 'Great');
  assert.strictEqual(L.verdict('Clear', true, 0).text, 'Fair · bright moon');
  assert.strictEqual(L.verdict('Partly', false, 0).text, 'Good');
  assert.strictEqual(L.verdict('Partly', true, 0).text, 'Fair');
  assert.strictEqual(L.verdict('Cloudy', false, 0).text, 'Poor');
  assert.strictEqual(L.cloudClass(20), 'Clear');
  assert.strictEqual(L.cloudClass(21), 'Partly');
  assert.strictEqual(L.cloudClass(50), 'Partly');
  assert.strictEqual(L.cloudClass(51), 'Cloudy');
});

check('hero title: "Stars tonight" before the evening window, "Stars from …" between windows', () => {
  const dusk = run(clear, '2026-10-22T00:15:00Z').stars.hero; // 7:15 pm CDT, after sunset, before dark
  assert.strictEqual(dusk.title, 'Stars tonight');
  assert.strictEqual(dusk.win.kind, 'tonight');
  const gap = run(clear, '2026-10-22T07:30:00Z').stars.hero; // 2:30 am CDT, evening window over at 1 am
  assert.strictEqual(gap.title, 'Stars from 4:30 am');
  assert.strictEqual(gap.win.kind, 'predawn');
});

check('after nautical dawn the day layout returns: no hero, outlook starts with "Tonight"', () => {
  const m = run(clear, '2026-10-22T12:10:00Z'); // 7:10 am CDT: after nautical dawn (~6:35), before sunrise (~7:30)
  assert.strictEqual(m.isNight, false);
  assert.strictEqual(m.stars.hero, null);
  assert.strictEqual(m.stars.outlook[0].name, 'Tonight');
  assert.strictEqual(m.stars.outlook[0].date, 'Oct 22');
});

check('today card: sunrise and sunset in the place\'s time zone', () => {
  const t = run(clear, '2026-10-21T20:00:00Z').today; // Houston, 21 Oct: sunrise ~7:28 am, sunset ~6:45 pm (USNO)
  assert.ok(/^7:2\d am$/.test(t.sunrise), t.sunrise);
  assert.ok(/^6:4\d pm$/.test(t.sunset), t.sunset);
});

// The app shows dates only. SunCalc's phase is approximate (to a few hours), so times get a tolerance.
check('next new and full moon: Nov 9 and Nov 24, 2026, with "in N days" counted in local days', () => {
  const n = L.nextPhases(at('2026-11-05T15:00:00Z'), TZ); // Nov 5, 9 am CST
  assert.strictEqual(n.newMoon.date, 'Nov 9'); assert.strictEqual(n.newMoon.when, 'in 4 days');
  assert.ok(Math.abs(n.newMoon.ms - at('2026-11-09T07:02:00Z')) < 30 * 60000, new Date(n.newMoon.ms).toISOString());
  assert.strictEqual(n.fullMoon.date, 'Nov 24'); assert.strictEqual(n.fullMoon.when, 'in 19 days');
  assert.ok(Math.abs(n.fullMoon.ms - at('2026-11-24T15:00:00Z')) < 4 * 3600000, new Date(n.fullMoon.ms).toISOString());
  const later = L.nextPhases(at('2026-11-23T15:00:00Z'), TZ); // day before full
  assert.strictEqual(later.fullMoon.when, 'tomorrow');
  assert.strictEqual(later.newMoon.date, 'Dec 8'); // next cycle
});

check('moon: the outlook\'s current night matches the main card; later nights use local midnight', () => {
  const now = at('2026-11-09T19:00:00Z'); // 1 pm CST, a day after new moon
  const m = run(fixture(at('2026-11-09T06:00:00Z'), () => 6, undefined, 11), '2026-11-09T19:00:00Z');
  assert.strictEqual(m.stars.outlook[0].moon.pct, m.stars.moon.pct);
  assert.strictEqual(m.stars.outlook[0].moon.name, m.stars.moon.name);
  const mid = Math.round(SunCalc.getMoonIllumination(new Date(at('2026-11-11T06:00:00Z'))).fraction * 100);
  assert.strictEqual(m.stars.outlook[1].moon.pct, mid);
});

// ---- Starship launch card ----
check('launch: picks the next Starship within 14 days and formats it in the city\'s time', () => {
  const now = at('2026-12-20T19:00:00Z');
  const res = [
    { name: 'Falcon 9 Block 5 | Starlink', net: '2026-12-21T00:00:00Z', rocket: { configuration: { full_name: 'Falcon 9 Block 5' } } },
    { name: 'Starship | Flight 13', net: '2027-01-30T00:30:00Z', rocket: { configuration: { full_name: 'Starship' } } },
    { name: 'Starship | Flight 12', net: '2026-12-24T00:30:00Z', status: { abbrev: 'Go' }, rocket: { configuration: { full_name: 'Starship' } },
      pad: { location: { name: 'SpaceX Starbase, TX, USA' } }, vid_urls: [{ priority: 10, url: 'https://x.com/SpaceX' }, { priority: 1, url: 'https://www.spacex.com/launches/starship-flight-12/' }] }
  ];
  const l = L.pickStarship(res, now);
  assert.strictEqual(l.name, 'Starship | Flight 12');
  const x = L.launchInfo(l, now, TZ);
  assert.strictEqual(x.title, 'Starship Flight 12');
  assert.strictEqual(x.site, 'Starbase, TX');
  assert.strictEqual(x.when, 'Wed Dec 23 · 6:30 pm');
  assert.strictEqual(x.countdown, '3d 05h');
  assert.strictEqual(x.status, 'go');
  assert.strictEqual(x.host, 'spacex.com');
  assert.ok(x.url.endsWith('starship-flight-12/'));
  assert.strictEqual(L.launchInfo(l, at('2026-12-23T22:13:00Z'), TZ).countdown, '2h 17m');
  assert.strictEqual(L.launchInfo(l, at('2026-12-24T00:13:00Z'), TZ).countdown, '17 min');
  assert.strictEqual(x.label, 'Go for launch');
  const lv = L.launchInfo(l, at('2026-12-24T00:42:00Z'), TZ);
  assert.strictEqual(lv.countdown, 'Live now');
  assert.strictEqual(lv.label, 'T+ 12 min');
  assert.strictEqual(lv.when, 'Today · 6:30 pm', 'today shows "Today", not the date');
  assert.strictEqual(L.launchInfo(l, at('2026-12-24T01:45:00Z'), TZ).label, 'T+ 1h 15m');
  assert.strictEqual(L.launchInfo({ ...l, status: { abbrev: 'TBD' } }, now, TZ).label, 'Date tentative');
  assert.strictEqual(L.launchInfo({ ...l, status: { abbrev: 'Success' } }, at('2026-12-24T01:00:00Z'), TZ).label, 'Success');
  assert.strictEqual(L.launchInfo({ ...l, name: 'Starship | Starlink Group 31-3 (Starship Flight 16)' }, now, TZ).title, 'Starship Flight 16');
  assert.strictEqual(L.pickStarship(res, at('2026-12-24T03:00:00Z')), null, 'gone 2 h after, next one too far out');
  assert.strictEqual(L.launchInfo({ ...l, status: { abbrev: 'TBD' }, vid_urls: [] }, now, TZ).url, 'https://www.spacex.com/launches/');
});

check('launch: follows a flight into orbit and on to the ship catch (Flight 16, Dec 2026)', () => {
  // Shapes as stored by the app, values from Launch Library 2 on 22 Dec 2026.
  const official = { priority: 10, type: { name: 'Official Webcast' }, url: 'https://x.com/i/broadcasts/2YRrVkRznZoApm' };
  const launch = { name: 'Starship | Starlink Group 31-3 (Starship Flight 16)', net: '2026-12-21T21:13:57Z', status: { abbrev: 'Deployed' },
    rocket: { configuration: { full_name: 'Starship' } }, pad: { location: { name: 'SpaceX Starbase, TX, USA' } },
    vid_urls: [{ priority: 9, type: { name: 'Unofficial Re-stream' }, url: 'https://www.youtube.com/watch?v=sZ1Q-9AcoAs' }, official],
    timeline: [{ rel: 'P0D', type: 'Liftoff' }, { rel: 'PT6M29S', type: 'Stage 1 Landing' }, { rel: 'PT22H32M8S', type: 'Starship Landing' }, { rel: 'PT22H32M9S', type: 'Starship Catch' }] };
  const later = { name: 'Starship | Starlink Group 30-1 (Starship Flight 17)', net: '2027-01-31T00:00:00Z', status: { abbrev: 'TBD' }, rocket: { configuration: { full_name: 'Starship' } } };
  const events = [{ id: 1584, name: 'Starship Ship 43 RTLS Catch Attempt', date: '2026-12-22T19:46:06Z',
    vid_urls: [{ priority: 12, type: { name: 'Unofficial Webcast' }, url: 'https://www.youtube.com/watch?v=rxC6JHX25Do' }, official] }];
  const show = (iso, ev = events) => { const l = L.pickStarship([launch, later], at(iso), ev); return l && L.launchInfo(l, at(iso), TZ); };

  assert.strictEqual(L.isoDur('PT22H32M9S'), (22 * 3600 + 32 * 60 + 9) * 1000);
  assert.strictEqual(L.isoDur('-PT50M'), -50 * 60000);
  assert.strictEqual(L.isoDur('P1DT2H'), 26 * 3600000);

  let x = show('2026-12-22T14:49:00Z');                       // the morning after: in orbit, catch this afternoon
  assert.strictEqual(x.title, 'Starship Flight 16');
  assert.strictEqual(x.phase, 'coast');
  assert.strictEqual(x.label, 'In orbit');
  assert.strictEqual(x.when, 'Ship catch · Today · 1:46 pm');
  assert.strictEqual(x.countdown, '4h 57m');
  assert.strictEqual(x.live, false);
  assert.strictEqual(x.host, 'x.com', 'official webcast first');

  x = show('2026-12-22T19:00:00Z');                           // an hour out: live
  assert.strictEqual(x.phase, 'return');
  assert.strictEqual(x.label, 'Catch in 47 min');
  assert.strictEqual(x.countdown, 'Live now');
  assert.ok(x.live);
  assert.strictEqual(show('2026-12-22T20:00:00Z').label, 'Catch 13 min ago');
  assert.strictEqual(show('2026-12-22T21:10:00Z').label, 'Catch 1h 23m ago', 'still up 84 min after');
  assert.strictEqual(show('2026-12-22T21:30:00Z'), null, 'gone 90 min after the catch (Flight 17 is more than 14 days out)');

  // No catch event listed: the launch timeline still gives the time.
  x = show('2026-12-22T14:49:00Z', []);
  assert.strictEqual(x.when, 'Ship catch · Today · 1:46 pm');
  assert.strictEqual(x.host, 'x.com');

  // Liftoff day: unchanged, then in orbit once the 2 h launch window is over.
  assert.strictEqual(show('2026-12-21T21:30:00Z').label, 'T+ 16 min');
  assert.strictEqual(show('2026-12-21T23:30:00Z').label, 'In orbit');
  assert.strictEqual(show('2026-12-21T23:30:00Z').when, 'Ship catch · Tue Dec 22 · 1:46 pm');

  // Stream already live before liftoff.
  x = L.launchInfo({ ...launch, status: { abbrev: 'Go' }, webcast_live: true }, at('2026-12-21T21:01:00Z'), TZ);
  assert.strictEqual(x.label, 'Liftoff in 13 min');
  assert.strictEqual(x.countdown, 'Live now');

  // Status final with no return pending: gone after the launch window.
  assert.strictEqual(L.pickStarship([{ ...launch, status: { abbrev: 'Success' } }], at('2026-12-22T21:30:00Z'), []), null);
});

// ---- share text ----
check('share text: next Great window, else best, else none', () => {
  const w = (kind, score, text, extra = {}) => ({ kind, start: at('2026-10-24T10:00:00Z'), when: kind === 'tonight' ? '7:05 pm – 1 am' : '4:30 – 6:10 am', cloud: 5, verdict: { score, text }, ...extra });
  const night = (name, ev, mo) => ({ name, evening: ev, morning: mo });
  const o = [night('Tonight', w('tonight', 2, 'Fair · bright moon'), w('predawn', 3, 'Good')),
    night('Fri', w('tonight', 4, 'Great'), w('predawn', 4, 'Great'))];
  assert.strictEqual(L.shareText('Houston', o, TZ), 'Stargazing in Houston 🌌\nNext great window: Fri evening, 7:05 pm – 1 am (95% clear sky).');
  o[1].evening = w('tonight', 0, 'Poor');
  assert.strictEqual(L.shareText('Houston', o, TZ), 'Stargazing in Houston 🌌\nNext great window: early Sat morning, 4:30 – 6:10 am (95% clear sky).');
  o[1].morning = w('predawn', 0, 'Poor'); o[0].morning.best = true;
  assert.strictEqual(L.shareText('Houston', o, TZ), 'Stargazing in Houston 🌌\nNo great windows in the next 2 nights. Best bet: early tomorrow morning, 4:30 – 6:10 am (Good, 95% clear sky).');
  o[0].evening = w('tonight', 0, 'Poor'); o[0].morning = w('predawn', -1, 'Over', { past: true });
  assert.strictEqual(L.shareText('Houston', o, TZ), 'Stargazing in Houston 🌌\nNo good windows in the next 2 nights.');
  const now = [night('Now', w('tonight', -1, 'Over', { past: true }), w('predawn', 4, 'Great'))];
  assert.ok(L.shareText('Houston', now, TZ).includes('this morning'));
});

check('slot marks: bright moon, haze/fog, likely rain; none for unrated windows', () => {
  const base = { verdict: { score: 2 }, bright: false, haze: null, maxPop: 0 };
  assert.deepStrictEqual(L.slotMarks({ ...base, bright: true }), ['moon']);
  assert.deepStrictEqual(L.slotMarks({ ...base, haze: 'fog', maxPop: 60 }), ['haze', 'rain']);
  assert.deepStrictEqual(L.slotMarks({ ...base, bright: true, verdict: { score: 0 } }), [], 'a bright moon on a Poor night is not the reason');
  assert.deepStrictEqual(L.slotMarks({ ...base, past: true, bright: true }), []);
  assert.deepStrictEqual(L.slotMarks({ none: true }), []);
});

console.log(`\n${passed} checks passed`);
