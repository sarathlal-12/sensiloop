//! SQLite history store. Each sample tick is one row: (time, packed [sensor id u16, value f32] pairs).
//! Packing keeps the database small (~600 bytes per tick for ~100 sensors).
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::collections::HashMap;
use std::path::Path;

/// Two samples further apart than this mean the app wasn't running in between.
pub const GAP_MS: i64 = 35_000;

#[derive(Serialize, Clone)]
pub struct Sensor {
    pub sid: u16,
    pub key: String,
    pub name: String,
    pub kind: String,
    pub unit: String,
    pub hw: String,
    pub ht: String,
    pub sh: String,
}

#[derive(Serialize)]
pub struct Stat {
    pub sid: u16,
    pub min: f32,
    pub max: f32,
    pub avg: f32,
    pub min_t: i64,
    pub max_t: i64,
}

#[derive(Serialize)]
pub struct Range {
    pub from: i64,
    pub to: i64,
    pub samples: usize,
    /// Milliseconds actually covered by recordings (excludes gaps).
    pub recorded_ms: i64,
    pub gaps: Vec<(i64, i64)>,
    pub stats: Vec<Stat>,
    /// Bucket start times; series values are per bucket (None = no data).
    pub t: Vec<i64>,
    pub series: HashMap<u16, SeriesData>,
}

#[derive(Serialize, Default)]
pub struct SeriesData {
    pub avg: Vec<Option<f32>>,
    pub max: Vec<Option<f32>>,
}

pub struct Store {
    conn: Connection,
    ids: HashMap<String, u16>,
}

impl Store {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        let conn = Connection::open(path)?;
        conn.execute_batch(
            "PRAGMA journal_mode=WAL;
             PRAGMA synchronous=NORMAL;
             CREATE TABLE IF NOT EXISTS sensors(
               sid INTEGER PRIMARY KEY, key TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
               kind TEXT NOT NULL, unit TEXT NOT NULL, hw TEXT NOT NULL, ht TEXT NOT NULL, sh TEXT NOT NULL);
             CREATE TABLE IF NOT EXISTS ticks(t INTEGER PRIMARY KEY, d BLOB NOT NULL);",
        )?;
        let mut ids = HashMap::new();
        {
            let mut st = conn.prepare("SELECT key, sid FROM sensors")?;
            let rows = st.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, u16>(1)?)))?;
            for r in rows.flatten() {
                ids.insert(r.0, r.1);
            }
        }
        Ok(Self { conn, ids })
    }

    /// Returns the sensor id for a key, registering the sensor the first time it is seen.
    pub fn sensor_id(&mut self, s: &Sensor) -> rusqlite::Result<(u16, bool)> {
        if let Some(id) = self.ids.get(&s.key) {
            return Ok((*id, false));
        }
        let next: u16 = self
            .conn
            .query_row("SELECT COALESCE(MAX(sid), 0) + 1 FROM sensors", [], |r| r.get(0))?;
        self.conn.execute(
            "INSERT INTO sensors(sid,key,name,kind,unit,hw,ht,sh) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
            params![next, s.key, s.name, s.kind, s.unit, s.hw, s.ht, s.sh],
        )?;
        self.ids.insert(s.key.clone(), next);
        Ok((next, true))
    }

    pub fn sensors(&self) -> rusqlite::Result<Vec<Sensor>> {
        let mut st = self
            .conn
            .prepare("SELECT sid,key,name,kind,unit,hw,ht,sh FROM sensors ORDER BY sid")?;
        let rows = st.query_map([], |r| {
            Ok(Sensor {
                sid: r.get(0)?,
                key: r.get(1)?,
                name: r.get(2)?,
                kind: r.get(3)?,
                unit: r.get(4)?,
                hw: r.get(5)?,
                ht: r.get(6)?,
                sh: r.get(7)?,
            })
        })?;
        Ok(rows.flatten().collect())
    }

    pub fn insert_tick(&self, t: i64, values: &[(u16, f32)]) -> rusqlite::Result<()> {
        let mut d = Vec::with_capacity(values.len() * 6);
        for (sid, v) in values {
            d.extend_from_slice(&sid.to_le_bytes());
            d.extend_from_slice(&v.to_le_bytes());
        }
        self.conn
            .execute("INSERT OR REPLACE INTO ticks(t,d) VALUES(?1,?2)", params![t, d])?;
        Ok(())
    }

    pub fn prune(&self, older_than: i64) -> rusqlite::Result<usize> {
        self.conn.execute("DELETE FROM ticks WHERE t < ?1", params![older_than])
    }

    pub fn clear(&self) -> rusqlite::Result<()> {
        self.conn.execute_batch("DELETE FROM ticks; VACUUM;")
    }

    pub fn bounds(&self) -> rusqlite::Result<(Option<i64>, Option<i64>, i64)> {
        self.conn
            .query_row("SELECT MIN(t), MAX(t), COUNT(*) FROM ticks", [], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .optional()
            .map(|o| o.unwrap_or((None, None, 0)))
    }

    /// Stats over every raw sample plus a bucketed series (avg and max per bucket) for charts.
    pub fn range(&self, from: i64, to: i64, filter: Option<&[u16]>, buckets: usize) -> rusqlite::Result<Range> {
        let buckets = buckets.clamp(10, 4000);
        let span = (to - from).max(1);
        let width = (span as f64 / buckets as f64).max(1.0);
        let want = |sid: u16| filter.is_none_or(|f| f.contains(&sid));

        struct Acc {
            min: f32,
            max: f32,
            sum: f64,
            n: u64,
            min_t: i64,
            max_t: i64,
            b_sum: Vec<f32>,
            b_n: Vec<u32>,
            b_max: Vec<f32>,
        }
        let mut acc: HashMap<u16, Acc> = HashMap::new();
        let mut samples = 0usize;
        let mut gaps = Vec::new();
        let mut recorded = 0i64;
        let mut prev: Option<i64> = None;

        let mut st = self
            .conn
            .prepare_cached("SELECT t, d FROM ticks WHERE t >= ?1 AND t <= ?2 ORDER BY t")?;
        let mut rows = st.query(params![from, to])?;
        while let Some(row) = rows.next()? {
            let t: i64 = row.get(0)?;
            let d: Vec<u8> = row.get(1)?;
            samples += 1;
            if let Some(p) = prev {
                let dt = t - p;
                if dt > GAP_MS {
                    gaps.push((p, t));
                } else {
                    recorded += dt;
                }
            }
            prev = Some(t);
            let b = (((t - from) as f64 / width) as usize).min(buckets - 1);
            for c in d.chunks_exact(6) {
                let sid = u16::from_le_bytes([c[0], c[1]]);
                if !want(sid) {
                    continue;
                }
                let v = f32::from_le_bytes([c[2], c[3], c[4], c[5]]);
                let a = acc.entry(sid).or_insert_with(|| Acc {
                    min: f32::MAX,
                    max: f32::MIN,
                    sum: 0.0,
                    n: 0,
                    min_t: t,
                    max_t: t,
                    b_sum: vec![0.0; buckets],
                    b_n: vec![0; buckets],
                    b_max: vec![f32::MIN; buckets],
                });
                if v < a.min {
                    a.min = v;
                    a.min_t = t;
                }
                if v > a.max {
                    a.max = v;
                    a.max_t = t;
                }
                a.sum += v as f64;
                a.n += 1;
                a.b_sum[b] += v;
                a.b_n[b] = a.b_n[b].saturating_add(1);
                if v > a.b_max[b] {
                    a.b_max[b] = v;
                }
            }
        }

        let t: Vec<i64> = (0..buckets).map(|i| from + (i as f64 * width) as i64).collect();
        let mut stats = Vec::with_capacity(acc.len());
        let mut series = HashMap::with_capacity(acc.len());
        for (sid, a) in acc {
            stats.push(Stat {
                sid,
                min: a.min,
                max: a.max,
                avg: (a.sum / a.n.max(1) as f64) as f32,
                min_t: a.min_t,
                max_t: a.max_t,
            });
            let mut s = SeriesData::default();
            for i in 0..buckets {
                if a.b_n[i] == 0 {
                    s.avg.push(None);
                    s.max.push(None);
                } else {
                    s.avg.push(Some(a.b_sum[i] / a.b_n[i] as f32));
                    s.max.push(Some(a.b_max[i]));
                }
            }
            series.insert(sid, s);
        }
        stats.sort_by_key(|s| s.sid);
        Ok(Range { from, to, samples, recorded_ms: recorded, gaps, stats, t, series })
    }
}
