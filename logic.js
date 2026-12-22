/* Pure forecast + stargazing logic. No DOM access, so it also runs under Node for tests. */
(function (root) {
  'use strict';

  const MIN = 6e4, HOUR = 36e5, DAY = 864e5;
  const RAD = Math.PI / 180;
  const MOON_H0 = 0.133 * RAD; // same horizon altitude SunCalc uses for moonrise/set
  const SunCalc = root.SunCalc;

  /* ---------- time, always in the place's own time zone ---------- */

  const fmts = new Map();
  function parts(ms, tz) {
    const key = tz || '';
    let f = fmts.get(key);
    if (!f) {
      f = new Intl.DateTimeFormat('en-US', {
        timeZone: tz || undefined, year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23'
      });
      fmts.set(key, f);
    }
    const o = {};
    for (const p of f.formatToParts(new Date(ms))) o[p.type] = p.value;
    return { date: `${o.year}-${o.month}-${o.day}`, h: +o.hour % 24, m: +o.minute, wd: o.weekday };
  }

  function clock(ms, tz, withMinutes) {
    const p = parts(ms, tz);
    const h = p.h % 12 || 12;
    return { t: p.m || withMinutes ? `${h}:${String(p.m).padStart(2, '0')}` : `${h}`, ap: p.h < 12 ? 'am' : 'pm' };
  }
  const time = (ms, tz, withMinutes) => { const c = clock(ms, tz, withMinutes); return `${c.t} ${c.ap}`; };
  function span(a, b, tz) {
    const x = clock(a, tz), y = clock(b, tz);
    return x.ap === y.ap ? `${x.t} – ${y.t} ${y.ap}` : `${x.t} ${x.ap} – ${y.t} ${y.ap}`;
  }
  const round5 = ms => Math.round(ms / (5 * MIN)) * 5 * MIN;
  const mdFmts = new Map();
  function monthDay(ms, tz) {
    const key = tz || '';
    let f = mdFmts.get(key);
    if (!f) mdFmts.set(key, f = new Intl.DateTimeFormat('en-US', { timeZone: tz || undefined, month: 'short', day: 'numeric' }));
    return f.format(new Date(ms));
  }
  const valid = d => d instanceof Date && !isNaN(d);

  /* ---------- weather codes (WMO) ---------- */

  function group(c) {
    if (c <= 1) return 'clear';
    if (c === 2) return 'partly';
    if (c === 3) return 'cloudy';
    if (c === 45 || c === 48) return 'fog';
    if (c >= 95) return 'thunder';
    if ((c >= 71 && c <= 77) || c === 85 || c === 86) return 'snow';
    return 'rain';
  }

  const LABELS = {
    2: 'Partly cloudy', 3: 'Cloudy', 45: 'Fog', 48: 'Freezing fog',
    51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle', 56: 'Freezing drizzle', 57: 'Freezing drizzle',
    61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 66: 'Freezing rain', 67: 'Freezing rain',
    71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains',
    80: 'Showers', 81: 'Showers', 82: 'Heavy showers', 85: 'Snow showers', 86: 'Snow showers',
    95: 'Thunderstorms', 96: 'Thunderstorms, hail', 99: 'Thunderstorms, hail'
  };
  function label(c, isDay) {
    if (c === 0) return isDay ? 'Sunny' : 'Clear';
    if (c === 1) return isDay ? 'Mostly sunny' : 'Mostly clear';
    return LABELS[c] || 'Cloudy';
  }
  function iconName(c, isDay) {
    const g = group(c);
    if (g === 'clear') return isDay ? 'sun' : 'moon';
    if (g === 'partly') return isDay ? 'partly' : 'partlyNight';
    return g;
  }

  /* ---------- background sky ---------- */

  // Where the sun is around sunrise and sunset, for the background sky:
  // 'dawn' twilight (sun 6° below the horizon until sunrise), 'sunrise' (until the sun is 6° up),
  // 'sunset' (from 6° up until sunset), 'dusk' twilight (until 6° below). null the rest of the time.
  // Checks yesterday and tomorrow too, so it is right near midnight in any time zone. Where the sun
  // never gets that low or high (polar summer and winter) a window is skipped or ends at solar noon.
  function sunPhase(now, lat, lon) {
    for (const d of [0, -1, 1]) {
      const t = SunCalc.getTimes(new Date(now + d * DAY), lat, lon);
      const noon = +t.solarNoon;
      const am = valid(t.goldenHourEnd) && +t.goldenHourEnd < noon ? +t.goldenHourEnd : noon;
      const pm = valid(t.goldenHour) && +t.goldenHour > noon ? +t.goldenHour : noon;
      const windows = [['dawn', t.dawn, t.sunrise], ['sunrise', t.sunrise, am], ['sunset', pm, t.sunset], ['dusk', t.sunset, t.dusk]];
      for (const [name, a, b] of windows) {
        if (valid(new Date(+a)) && valid(new Date(+b)) && now >= +a && now < +b) return name;
      }
    }
    return null;
  }

  // Which painted sky to show (img/sky/<theme>-<img>.webp), and the horizon tint over skies that have
  // no sunrise or sunset painting of their own. vis: this hour's visibility in metres; wind in mph.
  function skyScene(code, isDay, phase, vis, wind) {
    let g = group(code);
    if (g === 'thunder') g = 'storm';
    else if ((g === 'clear' || g === 'partly' || g === 'cloudy') && hazeClass(vis ?? Infinity) === 'haze') g = 'haze';
    const painted = !!phase && (g === 'clear' || g === 'partly');
    return { group: g, phase, img: painted ? `${phase}-${g}` : `${isDay ? 'day' : 'night'}-${g}`, tint: painted ? null : phase, windy: wind >= 20 };
  }

  const DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const compass = deg => DIRS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];

  /* ---------- moon ---------- */

  const moonAlt = (ms, lat, lon) => SunCalc.getMoonPosition(new Date(ms), lat, lon).altitude - MOON_H0;

  // First rise and first set after `from`, found by scanning altitude in 10-minute steps.
  function moonEvents(from, hours, lat, lon) {
    const step = 10 * MIN;
    const refine = (a, b) => {
      const up = moonAlt(b, lat, lon) > 0;
      for (let i = 0; i < 8; i++) {
        const m = (a + b) / 2;
        if ((moonAlt(m, lat, lon) > 0) === up) b = m; else a = m;
      }
      return b;
    };
    let rise = null, set = null, prev = moonAlt(from, lat, lon);
    for (let t = from + step; t <= from + hours * HOUR && (rise === null || set === null); t += step) {
      const a = moonAlt(t, lat, lon);
      if (prev <= 0 && a > 0 && rise === null) rise = refine(t - step, t);
      if (prev > 0 && a <= 0 && set === null) set = refine(t - step, t);
      prev = a;
    }
    return { rise, set };
  }

  function phaseName(p) {
    if (p < 0.03 || p > 0.97) return 'New moon';
    if (p < 0.22) return 'Waxing crescent';
    if (p < 0.28) return 'First quarter';
    if (p < 0.47) return 'Waxing gibbous';
    if (p < 0.53) return 'Full moon';
    if (p < 0.72) return 'Waning gibbous';
    if (p < 0.78) return 'Last quarter';
    return 'Waning crescent';
  }

  /* ---------- stargazing ---------- */

  const VERDICTS = {
    great: { text: 'Great', cls: 'good', score: 4 },
    good: { text: 'Good', cls: 'good', score: 3 },
    fairMoon: { text: 'Fair · bright moon', cls: 'fair', score: 2 },
    fair: { text: 'Fair', cls: 'fair', score: 2 },
    poor: { text: 'Poor', cls: 'poor', score: 0 }
  };

  function cloudClass(avg) { return avg <= 20 ? 'Clear' : avg <= 50 ? 'Partly' : 'Cloudy'; }

  // Lowest visibility in the window (metres): under 1 km is fog, under 5 km is haze.
  function hazeClass(minVis) { return minVis < 1000 ? 'fog' : minVis < 5000 ? 'haze' : null; }

  function verdict(sky, bright, maxPop) {
    if (maxPop >= 40 || sky === 'Cloudy') return VERDICTS.poor;
    if (sky === 'Clear') return bright ? VERDICTS.fairMoon : VERDICTS.great;
    return bright ? VERDICTS.fair : VERDICTS.good;
  }

  // Cloud, rain and moon over [start, end), using every hourly slot that overlaps the window.
  function windowStats(w, H, lat, lon) {
    const clouds = [], pops = [], vis = [];
    for (let i = 0; i < H.time.length; i++) {
      const t = H.time[i] * 1000;
      if (t + HOUR > w.start && t < w.end) {
        clouds.push(H.cloud_cover[i]);
        pops.push(H.precipitation_probability[i] ?? 0);
        if (H.visibility && H.visibility[i] != null) vis.push(H.visibility[i]);
      }
    }
    let up = 0, n = 0;
    for (let t = w.start; t <= w.end; t += 10 * MIN, n++) if (moonAlt(t, lat, lon) > 0) up++;
    const lit = SunCalc.getMoonIllumination(new Date((w.start + w.end) / 2)).fraction;
    const moonUpShare = n ? up / n : 0;
    const bright = moonUpShare > 0.5 && lit > 0.5;
    if (!clouds.length) return { ...w, noData: true, bright, moonUpShare, lit };
    const cloud = Math.round(clouds.reduce((a, b) => a + b, 0) / clouds.length);
    const maxPop = Math.max(...pops);
    const sky = cloudClass(cloud);
    const haze = vis.length ? hazeClass(Math.min(...vis)) : null;
    const v = haze === 'fog' ? VERDICTS.poor : verdict(sky, bright, maxPop);
    return { ...w, cloud, maxPop, sky, haze, bright, moonUpShare, lit, verdict: v };
  }

  /* ---------- the whole screen model for one place ---------- */

  function build(place, rec, now) {
    const data = rec.data;
    const tz = data.timezone;
    const H = data.hourly, D = data.daily, C = data.current;
    const { lat, lon } = place;
    const ms = s => s * 1000;

    const today = parts(now, tz).date;
    let ti = D.time.findIndex(t => parts(ms(t) + 12 * HOUR, tz).date === today);
    if (ti < 0) ti = now < ms(D.time[0]) ? 0 : D.time.length - 1;
    const dayStart = i => (i >= 0 && i < D.time.length) ? ms(D.time[i]) : ms(D.time[0]) + i * DAY;
    const sunTimes = i => SunCalc.getTimes(new Date(dayStart(i) + 12 * HOUR), lat, lon);

    const hourAt = new Map();
    H.time.forEach((t, i) => { const p = parts(ms(t), tz); hourAt.set(`${p.date}T${p.h}`, i); });

    const sunrise = ms(D.sunrise[ti]), sunset = ms(D.sunset[ti]);
    // Night for the app means stars could be out: from sunset until this morning's nautical dawn
    // (when the pre-dawn window ends), not until sunrise. Falls back to sunrise where there's no nautical dawn.
    const todayDawn = sunTimes(ti).nauticalDawn;
    const dawnEnd = valid(todayDawn) && +todayDawn < sunrise ? +todayDawn : sunrise;
    const isNight = now >= sunset || now < dawnEnd;

    // Current conditions; once the saved data is over an hour old, the hourly forecast is closer to the truth.
    const cur = {
      temp: C.temperature_2m, feels: C.apparent_temperature, code: C.weather_code, isDay: !!C.is_day,
      cloud: C.cloud_cover, wind: C.wind_speed_10m, dir: compass(C.wind_direction_10m)
    };
    const nowP = parts(now, tz);
    const hi = hourAt.get(`${nowP.date}T${nowP.h}`);
    if (now - rec.fetchedAt > 75 * MIN && hi !== undefined) {
      cur.feels += H.temperature_2m[hi] - cur.temp;
      cur.temp = H.temperature_2m[hi];
      cur.code = H.weather_code[hi];
      cur.isDay = !!H.is_day[hi];
      cur.cloud = H.cloud_cover[hi];
    }
    cur.label = label(cur.code, cur.isDay);
    cur.icon = iconName(cur.code, cur.isDay);
    const vis = hi !== undefined && H.visibility ? H.visibility[hi] : null;
    const sky = skyScene(cur.code, cur.isDay, sunPhase(now, lat, lon), vis, cur.wind);

    // Today card
    const snaps = [['Morning', 7], ['Noon', 12], ['Evening', 18], ['Night', 22]].map(([name, h]) => {
      const i = hourAt.get(`${today}T${h}`);
      if (i === undefined) return { name, missing: true };
      const isDay = !!H.is_day[i];
      return { name, temp: H.temperature_2m[i], pop: H.precipitation_probability[i] ?? 0,
        icon: iconName(H.weather_code[i], isDay), label: label(H.weather_code[i], isDay) };
    });
    const todayCard = {
      hi: D.temperature_2m_max[ti], lo: D.temperature_2m_min[ti], snaps,
      // In the place's own time zone, e.g. "6:35 am"; empty where the sun doesn't rise or set (polar day/night).
      sunrise: isNaN(sunrise) ? '' : time(sunrise, tz, true), sunset: isNaN(sunset) ? '' : time(sunset, tz, true),
      // For the curve on the back of the card: today's hourly temperatures and fractional local hours.
      curve: Array.from({ length: 24 }, (_, h) => { const i = hourAt.get(`${today}T${h}`); return i === undefined ? null : { h, temp: H.temperature_2m[i] }; }).filter(Boolean),
      sunriseH: isNaN(sunrise) ? null : (p => p.h + p.m / 60)(parts(sunrise, tz)),
      sunsetH: isNaN(sunset) ? null : (p => p.h + p.m / 60)(parts(sunset, tz)),
      nowH: nowP.h + nowP.m / 60,
      anyRain: snaps.some(s => !s.missing && s.pop >= 20)
    };

    // 7 days
    const days = [];
    for (let i = ti; i < Math.min(ti + 7, D.time.length); i++) {
      days.push({
        name: i === ti ? 'Today' : parts(dayStart(i) + 12 * HOUR, tz).wd, date: monthDay(dayStart(i) + 12 * HOUR, tz),
        icon: iconName(D.weather_code[i], true), label: label(D.weather_code[i], true),
        pop: D.precipitation_probability_max[i] ?? 0,
        lo: D.temperature_2m_min[i], hi: D.temperature_2m_max[i]
      });
    }

    // Stars: tonight = end of astronomical twilight → 1:00 am; pre-dawn = 4:30 am → nautical dawn.
    const tonight = i => {
      const s = sunTimes(i);
      const start = valid(s.night) ? +s.night : valid(s.nauticalDusk) ? +s.nauticalDusk : +s.sunset + 90 * MIN;
      return { kind: 'tonight', name: 'Tonight', day: i, start, end: dayStart(i) + 25 * HOUR };
    };
    const nauticalDawn = i => { const s = sunTimes(i); return valid(s.nauticalDawn) ? +s.nauticalDawn : NaN; };
    const predawn = i => ({ kind: 'predawn', name: 'Pre-dawn', day: i, start: dayStart(i) + 4.5 * HOUR, end: nauticalDawn(i) });
    const usable = w => w.end > w.start && w.end > now;
    const pick = (make, from) => {
      for (let i = from; i < from + 3; i++) { const w = make(i); if (usable(w)) return w; }
      return null;
    };
    const detailOf = s => `${s.sky} · ${s.cloud}% cloud` + (s.haze ? ` · ${s.haze}` : '');
    const describe = w => {
      if (!w) return { name: '', none: true, when: 'No dark window', verdict: VERDICTS.poor, detail: '' };
      const s = windowStats(w, H, lat, lon);
      const startDate = parts(w.start, tz);
      const prefix = startDate.date > today ? startDate.wd + ' ' : '';
      s.when = prefix + span(round5(w.start), round5(w.end), tz);
      if (s.noData) { s.verdict = { text: 'No data', cls: 'poor', score: -1 }; s.detail = 'Beyond the forecast'; }
      else s.detail = detailOf(s);
      return s;
    };
    const tw = describe(pick(tonight, ti - 1));
    const pw = describe(pick(predawn, ti));

    let best = null;
    for (const w of [tw, pw]) {
      if (w.none || w.noData || w.verdict.score <= 0) continue;
      if (!best || w.verdict.score > best.verdict.score ||
          (w.verdict.score === best.verdict.score && w.cloud < best.cloud)) best = w;
    }

    // Outlook: evening and pre-dawn windows for the next 7 nights. Before sunrise the current night leads.
    const OUTLOOK_NIGHTS = 7, SURE_NIGHTS = 7;
    const slot = w => {
      if (!(w.end > w.start)) return { none: true, when: 'No dark window', verdict: VERDICTS.poor, detail: '' };
      const when = span(round5(w.start), round5(w.end), tz);
      if (w.end <= now) return { ...w, past: true, when, verdict: { text: 'Over', cls: 'poor', score: -1 }, detail: '' };
      const s = windowStats(w, H, lat, lon);
      s.when = when;
      if (s.noData) { s.verdict = { text: 'No data', cls: 'poor', score: -1 }; s.detail = 'Beyond the forecast'; }
      else s.detail = detailOf(s);
      return s;
    };
    // Hour by hour from sunset to sunrise, for the outlook's drill-down chart.
    const nightHours = (i, ev, mo) => {
      const from = +sunTimes(i).sunset, to = +sunTimes(i + 1).sunrise;
      const out = [];
      for (let j = 0; j < H.time.length; j++) {
        const t = ms(H.time[j]);
        if (!(t + HOUR > from && t < to)) continue;
        const c = clock(t, tz);
        const inWin = w => w.end > w.start && t + HOUR > w.start && t < w.end;
        out.push({
          t, label: `${c.t}${c.ap[0]}`, cloud: H.cloud_cover[j], pop: H.precipitation_probability[j] ?? 0,
          haze: H.visibility && H.visibility[j] != null ? hazeClass(H.visibility[j]) : null,
          moonUp: moonAlt(t + 30 * MIN, lat, lon) > 0, evening: inWin(ev), morning: inWin(mo), past: t + HOUR <= now,
          dark: t + HOUR > ev.start && t < (mo.end > mo.start ? mo.end : to)
        });
      }
      return out;
    };
    const early = now < dawnEnd;
    const first = early ? ti - 1 : ti;
    const outlook = [];
    for (let k = 0; k < OUTLOOK_NIGHTS; k++) {
      const i = first + k;
      const noon = dayStart(i) + 12 * HOUR;
      const ev = tonight(i), mo = predawn(i + 1);
      const evening = slot(ev), morning = slot(mo);
      // Later nights: the Moon at local midnight. The current night uses "now", like the moon on the main cards,
      // so the two never disagree (near new moon the lit share changes about 1% every half day).
      const illum = SunCalc.getMoonIllumination(new Date(k === 0 ? now : noon + 12 * HOUR));
      outlook.push({
        name: k === 0 ? (early ? 'Now' : 'Tonight') : k === 1 && early ? 'Tonight' : parts(noon, tz).wd,
        date: monthDay(noon, tz), far: k >= SURE_NIGHTS, evening, morning, hours: nightHours(i, ev, mo),
        moon: { phase: illum.phase, fraction: illum.fraction, pct: Math.round(illum.fraction * 100), name: phaseName(illum.phase) }
      });
    }
    let bestSlot = null;
    for (const n of outlook) {
      if (n.far) continue;
      for (const w of [n.evening, n.morning]) {
        if (w.none || w.past || w.noData || w.verdict.score <= 0) continue;
        if (!bestSlot || w.verdict.score > bestSlot.w.verdict.score ||
            (w.verdict.score === bestSlot.w.verdict.score && w.cloud < bestSlot.w.cloud)) bestSlot = { n, w };
      }
    }
    if (bestSlot) { bestSlot.n.best = true; bestSlot.w.best = true; }

    // Moon right now
    const illum = SunCalc.getMoonIllumination(new Date(now));
    const ev = moonEvents(now, 36, lat, lon);
    const moon = {
      phase: illum.phase, fraction: illum.fraction, waxing: illum.phase < 0.5,
      name: phaseName(illum.phase), pct: Math.round(illum.fraction * 100),
      rise: ev.rise && time(round5(ev.rise), tz), set: ev.set && time(round5(ev.set), tz),
      upNow: moonAlt(now, lat, lon) > 0
    };

    // Night hero: whichever window ends next.
    let hero = null;
    if (isNight) {
      const live = [tw, pw].filter(w => !w.none).sort((a, b) => a.end - b.end);
      const w = live[0];
      if (w) {
        const ref = Math.max(now, w.start);
        let moonPhrase;
        if (moonAlt(ref, lat, lon) > 0) {
          const lit = SunCalc.getMoonIllumination(new Date(ref)).fraction;
          moonPhrase = lit > 0.5 ? 'bright moon up' : `moon up, ${Math.round(lit * 100)}% lit`;
        } else {
          const later = moonEvents(ref, Math.max(0, (w.end - ref) / HOUR), lat, lon);
          let wasUp = false;
          for (let t = ref - 12 * HOUR; t < ref && !wasUp; t += 15 * MIN) wasUp = moonAlt(t, lat, lon) > 0;
          moonPhrase = later.rise ? `moon rises ${time(round5(later.rise), tz)}` : wasUp ? 'moon has set' : 'no moon';
        }
        const darkEnd = w.kind === 'predawn' ? w.end : nauticalDawn(w.day + 1);
        const dark = now < w.start
          ? `Dark sky ${span(round5(w.start), round5(darkEnd), tz)}`
          : `Dark sky until ${time(round5(darkEnd), tz)}`;
        hero = {
          // "now" only inside a dark window; otherwise say when it starts.
          title: now >= w.start && now < w.end ? 'Stars now'
            : w.kind === 'tonight' ? 'Stars tonight' : `Stars from ${time(round5(w.start), tz)}`,
          win: w,
          other: w === tw ? pw : tw,
          // The clear-sky % sits beside the meter, so the summary covers what else matters.
          summary: w.noData ? 'Beyond the forecast'
            : [moonPhrase, w.haze, w.maxPop >= 40 && `${w.maxPop}% chance of rain`].filter(Boolean).join(' · '),
          dark: isNaN(darkEnd) ? '' : dark
        };
      }
    }

    return {
      tz, isNight, cur, sky, today: todayCard, days,
      stars: { tonight: tw, predawn: pw, best, hero, moon, outlook }
    };
  }

  /* ---------- place search ---------- */

  const fold = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  const US_STATES = { al: 'alabama', ak: 'alaska', az: 'arizona', ar: 'arkansas', ca: 'california', co: 'colorado', ct: 'connecticut',
    de: 'delaware', fl: 'florida', ga: 'georgia', hi: 'hawaii', id: 'idaho', il: 'illinois', in: 'indiana', ia: 'iowa', ks: 'kansas',
    ky: 'kentucky', la: 'louisiana', me: 'maine', md: 'maryland', ma: 'massachusetts', mi: 'michigan', mn: 'minnesota', ms: 'mississippi',
    mo: 'missouri', mt: 'montana', ne: 'nebraska', nv: 'nevada', nh: 'new hampshire', nj: 'new jersey', nm: 'new mexico', ny: 'new york',
    nc: 'north carolina', nd: 'north dakota', oh: 'ohio', ok: 'oklahoma', or: 'oregon', pa: 'pennsylvania', ri: 'rhode island',
    sc: 'south carolina', sd: 'south dakota', tn: 'tennessee', tx: 'texas', ut: 'utah', vt: 'vermont', va: 'virginia', wa: 'washington',
    wv: 'west virginia', wi: 'wisconsin', wy: 'wyoming', dc: 'district of columbia' };
  const ALIASES = { uk: 'gb', 'great britain': 'gb', britain: 'gb', england: 'gb', usa: 'us', america: 'us', 'u.s.': 'us', 'u.s.a.': 'us' };

  // Ways to read a search: "London, United" -> name "London" narrowed by "united".
  // Without a comma, trailing words may also be a country or state ("London UK", "Paris Texas").
  function placeQueries(q) {
    const parts = String(q).split(',').map(s => s.trim()).filter(Boolean);
    if (!parts.length) return [];
    if (parts.length > 1) return [{ name: parts[0], quals: parts.slice(1).map(fold) }];
    const words = parts[0].split(/\s+/);
    const out = [{ name: parts[0], quals: [] }];
    for (let i = words.length - 1; i >= 1; i--) out.push({ name: words.slice(0, i).join(' '), quals: [fold(words.slice(i).join(' '))] });
    return out;
  }

  // Does a geocoding result fit every qualifier? Each must start the country, state, county,
  // country code or a word in them; "UK", "USA" and US state codes are understood.
  function placeMatches(r, quals) {
    const fields = [r.country, r.admin1, r.admin2, r.country_code].map(fold).filter(Boolean);
    return quals.every(q => {
      const want = [q, ALIASES[q], US_STATES[q]].filter(Boolean);
      return want.some(w => fields.some(f => f === w || f.startsWith(w) || f.split(' ').some(x => x.startsWith(w))));
    });
  }

  // Best first: exact name, then names that start with the search as a whole word ("London Colney"
  // before "Londonderry"), then bigger places. The geocoder also returns loose prefix matches.
  function rankPlaces(list, name) {
    const n = fold(name);
    const tier = r => { const f = fold(r.name); return f === n ? 0 : f.startsWith(n + ' ') ? 1 : 2; };
    return list.map((r, i) => ({ r, i, t: tier(r), pop: r.population || 0 }))
      .sort((a, b) => a.t - b.t || b.pop - a.pop || a.i - b.i)
      .map(x => x.r);
  }

  // What besides cloud is costing a rated window: a bright moon, haze or fog, likely rain.
  function slotMarks(w) {
    if (!w || w.none || w.past || w.noData) return [];
    return [w.bright && w.verdict.score > 0 && 'moon', w.haze && 'haze', w.maxPop >= 40 && 'rain'].filter(Boolean);
  }

  /* ---------- share text for the star outlook ---------- */

  // "tonight", "Sat evening", "early tomorrow morning", "early Sun morning", "this morning".
  function windowLabel(n, w, tz) {
    const current = n.name === 'Tonight' || n.name === 'Now';
    if (w.kind === 'tonight') return current ? 'tonight' : `${n.name} evening`;
    if (n.name === 'Now') return 'this morning';
    return n.name === 'Tonight' ? 'early tomorrow morning' : `early ${parts(w.start, tz).wd} morning`;
  }

  // Points to the next window rated Great; otherwise the best one; otherwise says none look good.
  function shareText(placeName, outlook, tz) {
    const slots = [];
    for (const n of outlook) for (const w of [n.evening, n.morning]) {
      if (!w.none && !w.past && !w.noData && w.verdict.score > 0) slots.push({ n, w });
    }
    const head = `Stargazing in ${placeName} 🌌`;
    const great = slots.find(s => s.w.verdict.score >= 4);
    if (great) return `${head}\nNext great window: ${windowLabel(great.n, great.w, tz)}, ${great.w.when} (${100 - great.w.cloud}% clear sky).`;
    const best = slots.find(s => s.w.best) || slots[0];
    if (best) return `${head}\nNo great windows in the next ${outlook.length} nights. Best bet: ${windowLabel(best.n, best.w, tz)}, ${best.w.when} (${best.w.verdict.text.split(' · ')[0]}, ${100 - best.w.cloud}% clear sky).`;
    return `${head}\nNo good windows in the next ${outlook.length} nights.`;
  }

  // Next new and full moon after `now`: hourly scan of SunCalc's phase (0 new, 0.5 full), refined to the minute.
  // Dates and "in N days" are counted in the place's own time zone.
  function nextPhases(now, tz) {
    const ph = t => SunCalc.getMoonIllumination(new Date(t)).phase;
    const crosses = (a, b, target) => target === 0 ? a > 0.75 && b < 0.25 : a < target && b >= target;
    const find = target => {
      let t = now, a = ph(t);
      for (let i = 0; i < 24 * 31; i++) {
        const u = t + HOUR, b = ph(u);
        if (crosses(a, b, target)) {
          let lo = t, hi = u;
          while (hi - lo > MIN) { const mid = (lo + hi) / 2; if (crosses(ph(lo), ph(mid), target)) hi = mid; else lo = mid; }
          return hi;
        }
        t = u; a = b;
      }
      return null;
    };
    const dayNo = ms => { const [y, mo, d] = parts(ms, tz).date.split('-').map(Number); return Date.UTC(y, mo - 1, d) / 864e5; };
    const describe = ms => {
      if (ms == null) return null;
      const n = Math.round(dayNo(ms) - dayNo(now));
      return { ms, date: monthDay(ms, tz), days: n, when: n === 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days` };
    };
    return { newMoon: describe(find(0)), fullMoon: describe(find(0.5)) };
  }

  /* ---------- next Starship launch (Launch Library 2 data) ---------- */

  const LAUNCH_AHEAD = 14 * DAY, LAUNCH_AFTER = 2 * HOUR, FLIGHT_MAX = 3 * DAY, CATCH_BEFORE = HOUR, CATCH_AFTER = 90 * MIN;
  const FINAL = new Set(['SUCCESS', 'FAILURE', 'PARTIAL FAILURE']), FLYING = new Set(['IN FLIGHT', 'DEPLOYED']);
  const abbrevOf = l => String((l.status && l.status.abbrev) || '').toUpperCase();

  // ISO 8601 duration as used in launch timelines ("PT22H32M9S", "-PT50M", "P1DT2H") in ms, or null.
  function isoDur(s) {
    const m = /^(-)?P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?)?$/.exec(String(s || ''));
    if (!m) return null;
    return (m[1] ? -1 : 1) * ((+m[2] || 0) * DAY + (+m[3] || 0) * HOUR + (+m[4] || 0) * MIN + Math.round((+m[5] || 0) * 1000));
  }

  // The ship's return (catch, landing or splashdown) after liftoff: from Launch Library's events list (its own time
  // and streams; not linked to the launch, so matched by time), else from the launch's own timeline.
  // Only one still worth showing: not more than 90 min past.
  function shipReturn(l, events, now) {
    const t0 = Date.parse(l.net);
    const kind = s => /catch/i.test(s) ? 'catch' : /splash/i.test(s) ? 'splashdown' : /landing/i.test(s) ? 'landing' : null;
    const out = [];
    for (const e of events || []) {
      const t = Date.parse(e.date), k = kind(e.name || '');
      if (!k || !/starship/i.test(e.name) || /booster|super heavy/i.test(e.name) || isNaN(t) || t < t0 + 10 * MIN || t > t0 + FLIGHT_MAX) continue;
      out.push({ kind: k, t, vid_urls: e.vid_urls || [] });
    }
    if (!out.length) {
      const steps = (l.timeline || []).filter(x => /^starship (catch|landing)$|splashdown/i.test(x.type || '') && isoDur(x.rel) > 10 * MIN);
      const last = steps[steps.length - 1];
      if (last) out.push({ kind: kind(last.type), t: t0 + isoDur(last.rel), vid_urls: [] });
    }
    return out.filter(x => x.t + CATCH_AFTER > now).sort((a, b) => a.t - b.t)[0] || null;
  }

  // The Starship flight to show, or null: the next launch within 14 days, or one already flying: on screen for
  // 2 h after liftoff, until 90 min after the ship's return, or while still in flight (up to 3 days).
  // The result is a copy of the launch with `next` set to the ship's return, if known.
  function pickStarship(results, now, events) {
    const list = [];
    for (const l of results || []) {
      const rocket = (l.rocket && l.rocket.configuration && (l.rocket.configuration.full_name || l.rocket.configuration.name)) || '';
      const t = Date.parse(l.net);
      if (!/starship/i.test(rocket + ' ' + (l.name || '')) || isNaN(t) || t > now + LAUNCH_AHEAD || t < now - FLIGHT_MAX) continue;
      const next = t < now + LAUNCH_AFTER ? shipReturn(l, events, now) : null;
      // Still flying: past liftoff, not final, and not past the end of its timeline.
      const end = Math.max(0, ...(l.timeline || []).map(x => isoDur(x.rel) || 0));
      const flying = FLYING.has(abbrevOf(l)) && (!end || now < t + end + CATCH_AFTER);
      if (t > now || now < t + LAUNCH_AFTER || next || flying) list.push({ ...l, next });
    }
    return list.sort((a, b) => Date.parse(a.net) - Date.parse(b.net))[0] || null;
  }

  // "3d 05h", "2h 17m", "17 min" (minutes rounded up for a countdown, down for elapsed time).
  function dur(ms, up) {
    ms = Math.max(0, ms);
    const pad = n => String(n).padStart(2, '0');
    if (ms >= DAY) return `${Math.floor(ms / DAY)}d ${pad(Math.floor(ms / HOUR) % 24)}h`;
    if (ms >= HOUR) return `${Math.floor(ms / HOUR)}h ${pad(Math.floor(ms / MIN) % 60)}m`;
    return `${up ? Math.max(1, Math.ceil(ms / MIN)) : Math.floor(ms / MIN)} min`;
  }

  // The stream to link: official webcast first, then Launch Library's own priority.
  function bestStream(vids) {
    const rank = v => (/^official/i.test((v.type && v.type.name) || '') ? 0 : 1000) + (v.priority ?? 99);
    return (vids || []).filter(v => v && v.url).sort((a, b) => rank(a) - rank(b))[0] || null;
  }

  // Display fields for the launch card, times in the city's time zone. Phases:
  //   pre     before liftoff: countdown (stream live → "Liftoff in …")
  //   liftoff first 2 h: mission clock, live
  //   coast   in orbit: countdown to the ship's return, or mission clock if none is known
  //   return  1 h before to 90 min after the ship's return: live
  function launchInfo(l, now, tz) {
    const t0 = Date.parse(l.net), left = t0 - now, next = l.next || null;
    const part = String(l.name || '').split('|').pop().trim();
    const flight = part.match(/flight\s*(\d+)/i);
    const title = flight ? 'Starship Flight ' + flight[1] : /starship/i.test(part) ? part : 'Starship ' + part;
    const site = String((l.pad && l.pad.location && l.pad.location.name) || '').replace(/^SpaceX\s+/i, '').replace(/,\s*(USA|United States)$/i, '').trim();
    const st = abbrevOf(l);
    let status = st === 'GO' ? 'go' : FINAL.has(st) ? 'done' : FLYING.has(st) ? 'flight' : st === 'HOLD' ? 'hold' : 'tbd';
    const stamp = t => `${monthDay(t, tz) === monthDay(now, tz) ? 'Today' : `${parts(t, tz).wd} ${monthDay(t, tz)}`} · ${time(t, tz)}`;
    const RET = { catch: ['Ship catch', 'Catch'], landing: ['Ship landing', 'Landing'], splashdown: ['Splashdown', 'Splashdown'] };
    let phase, label, countdown, live = false, when = stamp(t0), vids = l.vid_urls;
    if (left > 0) {
      phase = 'pre'; live = !!l.webcast_live;
      label = live ? `Liftoff in ${dur(left, true)}` : status === 'go' ? 'Go for launch' : status === 'hold' ? 'On hold' : 'Date tentative';
      countdown = live ? 'Live now' : dur(left, true);
    } else if (next && now >= next.t - CATCH_BEFORE) {
      const [name, verb] = RET[next.kind];  // after the return: "Catch 13 min ago"
      phase = 'return'; live = true; status = 'flight'; when = `${name} · ${stamp(next.t)}`;
      label = now < next.t ? `${verb} in ${dur(next.t - now, true)}` : now - next.t < MIN ? `${verb} now` : `${verb} ${dur(now - next.t)} ago`;
      countdown = 'Live now';
      if (next.vid_urls.length) vids = next.vid_urls;
    } else if (-left < LAUNCH_AFTER) {
      phase = 'liftoff'; live = true;
      label = st === 'SUCCESS' ? 'Success' : st === 'FAILURE' || st === 'PARTIAL FAILURE' ? 'Mission ended' : `T+ ${dur(-left)}`;
      countdown = 'Live now';
    } else {
      phase = 'coast'; status = 'flight'; label = 'In orbit';
      if (next) { when = `${RET[next.kind][0]} · ${stamp(next.t)}`; countdown = dur(next.t - now, true); if (next.vid_urls.length) vids = next.vid_urls; }
      else countdown = `T+ ${clock(-left)}`;
    }
    const v = bestStream(vids), url = v ? v.url : 'https://www.spacex.com/launches/';
    let host = 'spacex.com'; try { host = new URL(url).hostname.replace(/^www\./, ''); } catch { /* keep */ }
    return { title, site, status, phase, url, host, live, countdown, label, when };
  }

  root.SWLogic = { pickStarship, launchInfo, isoDur, nextPhases, slotMarks, shareText, placeQueries, placeMatches, rankPlaces, build, parts, time, span, group, sunPhase, skyScene, label, iconName, compass, phaseName, verdict, cloudClass, hazeClass, moonEvents };
})(typeof window !== 'undefined' ? window : globalThis);
