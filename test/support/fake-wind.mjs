// Stand-ins for Open-Meteo and PacIOOS. Every hour's wind is from 60 degrees; its speed names the
// source: PacIOOS O'ahu 10 kn, Maui to O'ahu 12, Hawaii 14; Open-Meteo 20, with gusts of 25.
// answerWind(url) gives {status, body}, or null for a URL that is not a forecast.
const H = 3600;
const PACIOOS = { wrf_oa: [10, 40], wrf_mo: [12, 140], wrf_hi: [14, 140] };   // knots, hours ahead
const OM_HOURS = { gfs_hrrr: 48, ncep_rrfs_conus: 84, ncep_nbm_conus: 260, best_match: 380, ecmwf_ifs: 350, gfs_global: 380, icon_global: 180 };
const US_ONLY = ["gfs_hrrr", "ncep_rrfs_conus", "ncep_nbm_conus"];

export function answerWind(url, { now = Date.now(), pacioosDown = false, gust = 25 } = {}) {
  const u = new URL(url);
  const hour0 = Math.floor(now / 1000 / H) * H;
  if (u.hostname === "api.open-meteo.com") {
    const q = u.searchParams;
    const lats = q.get("latitude").split(",").map(Number);
    const lons = q.get("longitude").split(",").map(Number);
    const hawaii = q.get("timezone") === "Pacific/Honolulu" || (q.get("timezone") === "auto" && lons[0] < -140);
    const off = (hawaii ? -10 : -8) * H;
    const day0 = q.get("start_date") ? Date.parse(q.get("start_date")) / 1000 - off : Math.floor((hour0 + off) / 86400) * 86400 - off;
    const times = Array.from({ length: q.get("start_date") ? 24 : 384 }, (_, i) => day0 + i * H);
    const one = (lat, lon) => {
      const hourly = { time: times };
      for (const id of q.get("models").split(",")) {
        if (US_ONLY.includes(id) && lon < -140) continue;
        const has = (t) => t <= hour0 + OM_HOURS[id] * H;
        hourly[`wind_speed_10m_${id}`] = times.map((t) => (has(t) ? 20 : null));
        hourly[`wind_direction_10m_${id}`] = times.map((t) => (has(t) ? 60 : null));
        hourly[`wind_gusts_10m_${id}`] = times.map((t) => (has(t) ? gust : null));
      }
      return { latitude: lat, longitude: lon, timezone: hawaii ? "Pacific/Honolulu" : "America/Los_Angeles", hourly };
    };
    const list = lats.map((lat, i) => one(lat, lons[i]));
    return { status: 200, type: "application/json", body: JSON.stringify(list.length === 1 ? list[0] : list) };
  }
  if (u.hostname === "pae-paha.pacioos.hawaii.edu") {
    if (pacioosDown) return { status: 503, type: "text/plain", body: "Error {" };
    const [kn, ahead] = PACIOOS[/(wrf_\w+)\.csv0/.exec(u.pathname)[1]];
    const axes = [...decodeURIComponent(u.search).split(",Vwind")[0].matchAll(/\[([^\]]+)\]/g)].map((m) => m[1].split(":(").map((x) => x.replace(/[()]/g, "")));
    const last = hour0 + ahead * H;
    const from = Date.parse(axes[0][0]) / 1000;
    const to = axes[0][1] === undefined || axes[0][1] === "last" ? last : Math.min(last, Date.parse(axes[0][1]) / 1000);
    const range = ([a, b]) => {
      const lo = parseFloat(a);
      if (b === undefined) return [lo];
      const hi = parseFloat(b);
      return Array.from({ length: 5 }, (_, i) => lo + ((hi - lo) * i) / 4);
    };
    const v = (kn * 1852) / 3600;
    const uv = `${-v * Math.sin(Math.PI / 3)},${-v * Math.cos(Math.PI / 3)}`;
    const rows = [];
    for (let t = from; t <= to; t += H) for (const la of range(axes[1])) for (const lo of range(axes[2])) rows.push(`${new Date(t * 1000).toISOString().replace(".000", "")},${la.toFixed(4)},${lo.toFixed(4)},${uv}`);
    return { status: 200, type: "text/csv", body: rows.join("\n") };
  }
  return null;
}
