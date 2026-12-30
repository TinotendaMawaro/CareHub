// Run: npm run test:db
import { test, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, as } from './harness.mjs';

const U = {
  admin:  '00000000-0000-0000-0000-0000000000a1',
  office: '00000000-0000-0000-0000-0000000000a2',
  w1:     '00000000-0000-0000-0000-0000000000b1',
  w2:     '00000000-0000-0000-0000-0000000000b2',
  w3:     '00000000-0000-0000-0000-0000000000b3',
  nobody: '00000000-0000-0000-0000-0000000000ff',
};
const CG = { w1: '10000000-0000-0000-0000-0000000000b1', w2: '10000000-0000-0000-0000-0000000000b2', w3: '10000000-0000-0000-0000-0000000000b3' };
const CL = [1, 2, 3, 4].map((n) => `20000000-0000-0000-0000-00000000000${n}`);
const SYD = { lat: -33.8688, lng: 151.2093 };
const MON = '2027-03-01'; // a Monday; Sydney is on daylight time (UTC+11)

let db;
const q = async (sql, params) => (await db.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];
const rpc = (user, fn, args = []) =>
  as(db, user, async () => {
    const ph = args.map((_, i) => `$${i + 1}`).join(', ');
    const r = await db.query(`select public.${fn}(${ph}) as r`, args.map((a) => (a !== null && typeof a === 'object' && !Array.isArray(a) ? JSON.stringify(a) : a)));
    return r.rows[0].r;
  });
const rejects = (p, re) => assert.rejects(p, (e) => (re.test(e.message) ? true : (console.error('got:', e.message), false)));
const create = (p) => rpc(U.office, 'create_shifts', [p]);

before(async () => {
  db = await createDb();
  await db.exec(`
    insert into auth.users (id, email) values
      ('${U.admin}','admin@x.test'),('${U.office}','office@x.test'),('${U.w1}','w1@x.test'),
      ('${U.w2}','w2@x.test'),('${U.w3}','w3@x.test'),('${U.nobody}','nobody@x.test');
    insert into public.profiles (id,email,first_name,last_name,role) values
      ('${U.admin}','admin@x.test','Ada','Admin','admin'),('${U.office}','office@x.test','Olly','Office','office'),
      ('${U.w1}','w1@x.test','Wendy','One','caregiver'),('${U.w2}','w2@x.test','Walt','Two','caregiver'),
      ('${U.w3}','w3@x.test','Wren','Three','caregiver'),('${U.nobody}','nobody@x.test','No','Body','caregiver');
    insert into public.caregivers (id,user_id,name,email,worker_level) values
      ('${CG.w1}','${U.w1}','Wendy One','w1@x.test','level_2'),
      ('${CG.w2}','${U.w2}','Walt Two','w2@x.test','level_2'),
      ('${CG.w3}','${U.w3}','Wren Three','w3@x.test','level_2');
    insert into public.sites (id,name,kind,address,lat,lng) values
      ('30000000-0000-0000-0000-000000000001','Maple House','sil_home','1 Maple St',${SYD.lat},${SYD.lng});
    insert into public.clients (id,first_name,last_name,email,state,lat,lng) values
      ('${CL[0]}','Cara','Client','c1@x.test','NSW',${SYD.lat},${SYD.lng}),
      ('${CL[1]}','Dev','Client','c2@x.test','NSW',${SYD.lat},${SYD.lng}),
      ('${CL[2]}','Eli','Client','c3@x.test','NSW',${SYD.lat},${SYD.lng}),
      ('${CL[3]}','Fay','NoCoords','c4@x.test','NSW',null,null);
    insert into public.support_families (family_key,label,default_worker_level) values ('community','Community access','level_2'),('sil','SIL','level_2');
    insert into public.support_items (item_number,name,family_key,time_band,ratio,unit,is_sleepover,price_national) values
      ('WD11','Weekday day','community','weekday_day','1:1','Hour',false,60),
      ('WE11','Weekday evening','community','weekday_evening','1:1','Hour',false,66),
      ('WN11','Weekday night','community','weekday_night','1:1','Hour',false,70),
      ('SA11','Saturday','community','saturday','1:1','Hour',false,85),
      ('SU11','Sunday','community','sunday','1:1','Hour',false,110),
      ('PH11','Public holiday','community','public_holiday','1:1','Hour',false,130),
      ('WD12','Weekday day group','community','weekday_day','1:2','Hour',false,35),
      ('SLP1','Sleepover','sil','any','1:1','Each',true,300);
    insert into public.pay_rates (worker_level,time_band,hourly_rate,each_rate,effective_from) values
      ('level_2','weekday_day',40,null,'2026-01-01'),('level_2','weekday_evening',44,null,'2026-01-01'),
      ('level_2','weekday_night',46,null,'2026-01-01'),('level_2','saturday',55,null,'2026-01-01'),
      ('level_2','sunday',70,null,'2026-01-01'),('level_2','public_holiday',80,null,'2026-01-01'),
      ('level_2','any',40,150,'2026-01-01');
    insert into public.public_holidays (date,state,name) values ('2027-03-03','NSW','Test Holiday');
  `);
});

const local = (col, fmt = 'YYYY-MM-DD HH24:MI') => `to_char(${col} at time zone 'Australia/Sydney','${fmt}')`;

describe('security / RLS', () => {
  test('anonymous users see nothing and cannot call RPCs', async () => {
    await as(db, null, async () => {
      assert.equal((await db.query('select * from public.clients')).rows.length, 0);
      assert.equal((await db.query('select * from public.organisation_public')).rows.length, 1);
    });
    await rejects(as(db, null, () => db.query(`select public.create_shifts('{}')`)), /permission denied/);
  });

  test('a worker cannot create shifts, read other workers or escalate their role', async () => {
    await rejects(rpc(U.w1, 'create_shifts', [{}]), /forbidden/);
    await as(db, U.w1, async () => {
      assert.equal((await db.query('select * from public.caregivers')).rows.length, 1);
      assert.equal((await db.query('select * from public.invoices')).rows.length, 0);
      assert.equal((await db.query('select * from public.pay_rates')).rows.length, 0);
    });
    await rejects(as(db, U.w1, () => db.query(`update public.profiles set role='admin' where id='${U.w1}'`)), /forbidden/);
    await rejects(as(db, U.w1, () => db.query(`update public.caregivers set worker_level='level_9' where id='${CG.w1}'`)), /forbidden/);
  });

  test('only admins can edit the organisation; branding is public', async () => {
    await as(db, U.office, () => db.query(`update public.organisation set name='Nope'`));
    assert.notEqual((await one('select name from public.organisation')).name, 'Nope');
    await as(db, U.admin, () => db.query(`update public.organisation set name='Bright Care', brand_color='#112233', logo_url='https://x/logo.png'`));
    const pub = await as(db, null, async () => (await db.query('select * from public.organisation_public')).rows[0]);
    assert.deepEqual([pub.name, pub.brand_color, pub.logo_url], ['Bright Care', '#112233', 'https://x/logo.png']);
  });

  test('2FA status: office sees who has it on, workers see nothing, unverified factors do not count', async () => {
    await db.exec(`insert into auth.mfa_factors (user_id, status) values ('${U.w1}','verified'),('${U.w2}','unverified')`);
    const office = await as(db, U.office, async () => (await db.query('select * from public.mfa_enabled_users() u')).rows.map((r) => r.u));
    assert.deepEqual(office, [U.w1]);
    const worker = await as(db, U.w1, async () => (await db.query('select * from public.mfa_enabled_users()')).rows);
    assert.equal(worker.length, 0);
    await rejects(as(db, null, () => db.query('select public.mfa_enabled_users()')), /permission denied/);
    assert.equal((await one(`select require_mfa from public.organisation`)).require_mfa, false);
    await db.exec(`delete from auth.mfa_factors`);
  });
});

describe('creating shifts', () => {
  test('multiple blocks per day, each with its own cost code (morning / afternoon / sleepover)', async () => {
    const r = await create({
      client_ids: [CL[0]], worker_ids: [CG.w1], date: MON,
      blocks: [
        { start_time: '06:00', end_time: '14:00', item_number: 'WD11' },
        { start_time: '14:00', end_time: '22:00', item_number: 'WE11' },
        { start_time: '22:00', end_time: '06:00', support_family: 'sil', is_sleepover: true },
      ],
    });
    assert.equal(r.shift_ids.length, 3);
    const rows = await q(
      `select ${local('s.start_time')} st, ${local('s.end_time')} en, s.item_number, s.is_sleepover,
              (select string_agg(ss.item_number || ':' || ss.units || ':' || ss.bill_amount, ',' order by ss.seg_start) from public.shift_segments ss where ss.shift_id = s.id) segs
       from public.shifts s where s.id = any($1) order by s.start_time`, [r.shift_ids]);
    assert.deepEqual(rows.map((x) => [x.st, x.en]), [
      ['2027-03-01 06:00', '2027-03-01 14:00'], ['2027-03-01 14:00', '2027-03-01 22:00'], ['2027-03-01 22:00', '2027-03-02 06:00']]);
    assert.equal(rows[0].segs, 'WD11:8.00:480.00');   // morning billed on the weekday-day code
    assert.equal(rows[1].segs, 'WE11:8.00:528.00');   // afternoon billed on the evening code
    assert.equal(rows[2].segs, 'SLP1:1.00:300.00');   // sleepover is one flat unit
    assert.equal(rows[2].is_sleepover, true);
  });

  test('recurring weekly shifts across weekdays, one series per block', async () => {
    const r = await create({
      client_ids: [CL[1]], worker_ids: [CG.w2], date: MON, support_family: 'community',
      blocks: [{ start_time: '09:00', end_time: '12:00' }],
      repeat: { freq: 'weekly', weekdays: [1, 3, 5], until: '2027-03-14' },
    });
    assert.equal(r.shift_ids.length, 6); // Mon/Wed/Fri x 2 weeks
    assert.equal(r.series_ids.length, 1);
    const days = await q(`select ${local('start_time', 'Dy')} d from public.shifts where series_id = $1 order by start_time`, [r.series_ids[0]]);
    assert.deepEqual(days.map((d) => d.d), ['Mon', 'Wed', 'Fri', 'Mon', 'Wed', 'Fri']);
  });

  test('every-other-week and count limits', async () => {
    const r = await create({
      client_ids: [CL[2]], worker_ids: [CG.w3], date: MON, support_family: 'community',
      blocks: [{ start_time: '09:00', end_time: '10:00' }],
      repeat: { freq: 'weekly', interval: 2, weekdays: [1], count: 3 },
    });
    const d = await q(`select start_time::date from public.shifts where id = any($1) order by start_time`, [r.shift_ids]);
    assert.equal(r.shift_ids.length, 3);
    assert.deepEqual(d.map((x) => x.start_time.toISOString().slice(0, 10)), ['2027-02-28', '2027-03-14', '2027-03-28']); // UTC dates of 09:00 AEDT
  });

  test('worker clash blocks creation unless skip_conflicts, which reports what it skipped', async () => {
    await rejects(
      create({ client_ids: [CL[2]], worker_ids: [CG.w1], date: MON, support_family: 'community', blocks: [{ start_time: '10:00', end_time: '12:00' }] }),
      /worker_clash/);
    const r = await create({
      client_ids: [CL[2]], worker_ids: [CG.w1], date: MON, support_family: 'community', skip_conflicts: true,
      blocks: [{ start_time: '10:00', end_time: '12:00' }], repeat: { freq: 'daily', until: '2027-03-03' },
    });
    assert.equal(r.skipped.length, 1); // Monday clashes with w1's 06:00-14:00 shift
    assert.equal(r.shift_ids.length, 2);
  });

  test('validation: nobody, no blocks, bad range', async () => {
    await rejects(create({ client_ids: [], date: MON, blocks: [{ start_time: '09:00', end_time: '10:00' }] }), /at least one participant/);
    await rejects(create({ client_ids: [CL[0]], date: MON, blocks: [] }), /at least one shift block/);
    await rejects(create({ client_ids: [CL[0]], date: MON, blocks: [{ start_time: '09:00', end_time: '10:00' }], repeat: { freq: 'daily', until: '2025-01-01' } }), /before the start date/);
  });
});

describe('ratios: many workers on a participant, many participants per worker', () => {
  test('two workers on one participant (2:1 support)', async () => {
    const r = await create({ client_ids: [CL[0]], worker_ids: [CG.w2, CG.w3], date: '2027-03-09', support_family: 'community',
      blocks: [{ start_time: '09:00', end_time: '11:00' }] });
    const w = await q('select caregiver_id, role from public.shift_workers where shift_id = $1 order by role', [r.shift_ids[0]]);
    assert.equal(w.length, 2);
    assert.deepEqual(w.map((x) => x.role).sort(), ['primary', 'support']);
    assert.equal((await one('select required_workers from public.shifts where id = $1', [r.shift_ids[0]])).required_workers, 2);
  });

  test('1:4 SIL home — one worker, four participants, each participant billed', async () => {
    const r = await create({ client_ids: CL, worker_ids: [CG.w1], ratio: '1:4', date: '2027-03-10', support_family: 'community',
      blocks: [{ start_time: '09:00', end_time: '11:00' }] });
    assert.equal((await one('select count(*)::int n from public.shift_clients where shift_id = $1', [r.shift_ids[0]])).n, 4);
    assert.equal((await one('select count(distinct client_id)::int n from public.shift_segments where shift_id = $1', [r.shift_ids[0]])).n, 4);
  });

  test('ratio cannot be exceeded', async () => {
    await rejects(create({ client_ids: CL.slice(0, 3), worker_ids: [CG.w1], ratio: '1:2', date: '2027-03-11', support_family: 'community',
      blocks: [{ start_time: '09:00', end_time: '10:00' }] }), /ratio_exceeded/);
    // ...but two workers legitimately cover three participants at 1:2
    const ok = await create({ client_ids: CL.slice(0, 3), worker_ids: [CG.w1, CG.w2], ratio: '1:2', date: '2027-03-11', support_family: 'community',
      blocks: [{ start_time: '09:00', end_time: '10:00' }] });
    assert.equal(ok.shift_ids.length, 1);
  });

  test('1:2 shifts are priced on the group item', async () => {
    const r = await create({ client_ids: CL.slice(0, 2), worker_ids: [CG.w3], ratio: '1:2', date: '2027-03-12', support_family: 'community',
      blocks: [{ start_time: '09:00', end_time: '11:00' }] });
    const segs = await q('select item_number, bill_amount from public.shift_segments where shift_id = $1', [r.shift_ids[0]]);
    assert.deepEqual(segs.map((s) => s.item_number), ['WD12', 'WD12']);
    assert.equal(Number(segs[0].bill_amount), 70);
  });

  test('add a second worker / extra participant to a recurring series', async () => {
    const r = await create({ client_ids: [CL[2]], worker_ids: [CG.w1], ratio: '1:2', date: '2027-04-05', support_family: 'community',
      blocks: [{ start_time: '15:00', end_time: '16:00' }], repeat: { freq: 'daily', count: 3 } });
    const a = await rpc(U.office, 'add_shift_worker', [r.shift_ids[0], CG.w2, 'all']);
    assert.equal(a.added, 3);
    const c = await rpc(U.office, 'add_shift_client', [r.shift_ids[0], CL[0], 'following']);
    assert.equal(c.added, 3);
    const c2 = await rpc(U.office, 'add_shift_client', [r.shift_ids[1], CL[1], 'this']); // 3 clients, 2 workers @1:2 -> ok
    assert.equal(c2.added, 1);
    // 1:1 with one worker is full as soon as a second participant is added
    const solo = await create({ client_ids: [CL[2]], worker_ids: [CG.w3], date: '2027-04-12', support_family: 'community', blocks: [{ start_time: '15:00', end_time: '16:00' }] });
    await rejects(rpc(U.office, 'add_shift_client', [solo.shift_ids[0], CL[0], 'this']), /ratio_exceeded/);
  });
});

describe('pricing: time bands, public holidays, region', () => {
  test('a shift crossing 20:00 is split into day and evening segments', async () => {
    const r = await create({ client_ids: [CL[0]], worker_ids: [], date: '2027-03-02', support_family: 'community', blocks: [{ start_time: '18:00', end_time: '22:00' }] });
    const segs = await q('select item_number, units, bill_amount from public.shift_segments where shift_id = $1 order by seg_start', [r.shift_ids[0]]);
    assert.deepEqual(segs.map((s) => [s.item_number, Number(s.units), Number(s.bill_amount)]), [['WD11', 2, 120], ['WE11', 2, 132]]);
  });
  test('public holiday, saturday and sunday use their own rates', async () => {
    const ph = await create({ client_ids: [CL[0]], worker_ids: [], date: '2027-03-03', support_family: 'community', blocks: [{ start_time: '10:00', end_time: '12:00' }] });
    const sa = await create({ client_ids: [CL[0]], worker_ids: [], date: '2027-03-06', support_family: 'community', blocks: [{ start_time: '10:00', end_time: '12:00' }] });
    const su = await create({ client_ids: [CL[0]], worker_ids: [], date: '2027-03-07', support_family: 'community', blocks: [{ start_time: '10:00', end_time: '12:00' }] });
    const f = async (r) => (await one('select item_number from public.shift_segments where shift_id = $1', [r.shift_ids[0]])).item_number;
    assert.deepEqual([await f(ph), await f(sa), await f(su)], ['PH11', 'SA11', 'SU11']);
  });
  test('a shift with no family or cost code is flagged, not silently free', async () => {
    const r = await create({ client_ids: [CL[0]], worker_ids: [], date: '2027-03-02', blocks: [{ start_time: '13:00', end_time: '14:00' }] });
    const s = await one('select pricing_warning from public.shifts where id = $1', [r.shift_ids[0]]);
    assert.match(s.pricing_warning, /choose a support family or a cost code/);
  });
});

describe('splitting', () => {
  test('split one shift; second half takes a different cost code and keeps staffing', async () => {
    const r = await create({ client_ids: [CL[0]], worker_ids: [CG.w3], date: '2027-05-03', blocks: [{ start_time: '06:00', end_time: '14:00', item_number: 'WD11' }] });
    const second = await rpc(U.office, 'split_shift', [r.shift_ids[0], '2027-05-03T00:00:00Z', 'WE11']); // 10:00 AEST
    const rows = await q(`select ${local('start_time', 'HH24:MI')} st, ${local('end_time', 'HH24:MI')} en, item_number,
         (select string_agg(units::text || '@' || item_number, ',') from public.shift_segments x where x.shift_id = s.id) segs,
         (select count(*)::int from public.shift_workers w where w.shift_id = s.id) workers
       from public.shifts s where id in ($1, $2) order by start_time`, [r.shift_ids[0], second]);
    assert.deepEqual(rows.map((x) => [x.st, x.en, x.item_number, x.workers]), [['06:00', '10:00', 'WD11', 1], ['10:00', '14:00', 'WE11', 1]]);
    assert.equal(rows[0].segs, '4.00@WD11');
    assert.equal(rows[1].segs, '4.00@WE11');
    assert.equal((await one('select split_from from public.shifts where id = $1', [second])).split_from, r.shift_ids[0]);
  });

  test('split cannot happen outside the shift or once started', async () => {
    const r = await create({ client_ids: [CL[0]], worker_ids: [CG.w3], date: '2027-05-04', blocks: [{ start_time: '06:00', end_time: '14:00', item_number: 'WD11' }] });
    await rejects(rpc(U.office, 'split_shift', [r.shift_ids[0], '2027-05-03T00:00:00Z']), /inside the shift/); // 10:00 AEST on the 3rd
    await db.query(`update public.shift_workers set clock_in_time = now() where shift_id = $1`, [r.shift_ids[0]]);
    await rejects(rpc(U.office, 'split_shift', [r.shift_ids[0], '2027-05-03T23:00:00Z']), /not_splittable/);
  });

  test('split a recurring series at 12:00 — this / following / all', async () => {
    const mk = () => create({ client_ids: [CL[1]], worker_ids: [CG.w2], date: '2027-06-07', blocks: [{ start_time: '08:00', end_time: '16:00', item_number: 'WD11' }],
      repeat: { freq: 'daily', count: 5 } });
    const a = await mk();
    const r = await rpc(U.office, 'split_series', [a.shift_ids[2], '12:00', 'following', 'WE11']);
    assert.equal(r.new_shift_ids.length, 3); // days 3,4,5
    const b = await mk().catch(() => null); // same worker/time would clash; only the first series is used below
    assert.equal(b, null);
    const left = await q(`select ${local('start_time', 'DD HH24:MI')} st, ${local('end_time', 'HH24:MI')} en, item_number from public.shifts where series_id = $1 order by start_time`, [a.series_ids[0]]);
    assert.deepEqual(left.map((x) => [x.st, x.en]), [['07 08:00', '16:00'], ['08 08:00', '16:00'], ['09 08:00', '12:00'], ['10 08:00', '12:00'], ['11 08:00', '12:00']]);
    const news = await q('select distinct series_id, item_number from public.shifts where id = any($1)', [r.new_shift_ids]);
    assert.equal(news.length, 1);                      // second halves share one new series
    assert.notEqual(news[0].series_id, a.series_ids[0]);
    assert.equal(news[0].item_number, 'WE11');
    // now split ALL of the original series at 10:00: earlier full-length days split, the already-short ones can't hold 10:00?
    const all = await rpc(U.office, 'split_series', [a.shift_ids[0], '10:00', 'all']);
    assert.equal(all.new_shift_ids.length, 5);
    // 'this' only touches one
    const t = await rpc(U.office, 'split_series', [r.new_shift_ids[0], '14:00', 'this']);
    assert.equal(t.new_shift_ids.length, 1);
  });

  test('series split skips shifts that already started and says why', async () => {
    const a = await create({ client_ids: [CL[0]], worker_ids: [CG.w1], date: '2027-07-05', blocks: [{ start_time: '08:00', end_time: '16:00', item_number: 'WD11' }], repeat: { freq: 'daily', count: 3 } });
    await db.query(`update public.shift_workers set clock_in_time = now() where shift_id = $1`, [a.shift_ids[0]]);
    const r = await rpc(U.office, 'split_series', [a.shift_ids[0], '12:00', 'all']);
    assert.equal(r.new_shift_ids.length, 2);
    assert.equal(r.skipped.length, 1);
    assert.equal(r.skipped[0].reason, 'not_splittable');
  });
});

describe('starting and ending a shift', () => {
  let sid;
  test('inside the geofence: starts and records distance', async () => {
    sid = (await one(`insert into public.shifts (client_id, caregiver_id, start_time, end_time, support_family)
      values ('${CL[0]}','${CG.w1}', now() - interval '30 minutes', now() + interval '3 hours','community') returning id`)).id;
    const r = await rpc(U.w1, 'start_shift', [sid, SYD.lat + 0.0003, SYD.lng, 8]); // ~33 m away
    assert.ok(r.distance_m < 60);
    const s = await one('select status, clock_in_time from public.shifts where id = $1', [sid]);
    assert.equal(s.status, 'In Progress');
    assert.ok(s.clock_in_time);
    await rejects(rpc(U.w1, 'start_shift', [sid, SYD.lat, SYD.lng]), /already_started/);
  });

  test('outside the geofence is refused with the distance', async () => {
    const s = (await one(`insert into public.shifts (client_id, caregiver_id, start_time, end_time, support_family)
      values ('${CL[0]}','${CG.w2}', now() - interval '10 minutes', now() + interval '2 hours','community') returning id`)).id;
    await rejects(rpc(U.w2, 'start_shift', [s, SYD.lat + 0.01, SYD.lng]), /outside_geofence: you are \d+ m from Cara Client/);
    await rejects(rpc(U.w2, 'start_shift', [s, null, null]), /location_required/);
    assert.equal((await one('select status from public.shifts where id = $1', [s])).status, 'Late'); // still not started
  });

  test('geofence is optional per shift and by organisation default', async () => {
    const s = (await one(`insert into public.shifts (client_id, caregiver_id, start_time, end_time, support_family, geofence_required)
      values ('${CL[1]}','${CG.w2}', now() - interval '10 minutes', now() + interval '2 hours','community', false) returning id`)).id;
    const r = await rpc(U.w2, 'start_shift', [s, null, null]);
    assert.equal(r.geofence_checked, false);
    await rpc(U.w2, 'end_shift', [s]).catch(() => {});
    // organisation-wide off
    await as(db, U.admin, () => db.query('update public.organisation set default_geofence_required = false'));
    const s2 = (await one(`insert into public.shifts (client_id, caregiver_id, start_time, end_time, support_family)
      values ('${CL[1]}','${CG.w3}', now() - interval '10 minutes', now() + interval '2 hours','community') returning id`)).id;
    await rpc(U.w3, 'start_shift', [s2, null, null]);
    await as(db, U.admin, () => db.query('update public.organisation set default_geofence_required = true'));
  });

  test('participant without coordinates: clear error rather than a free pass', async () => {
    const s = (await one(`insert into public.shifts (client_id, caregiver_id, start_time, end_time, support_family)
      values ('${CL[3]}','${CG.w3}', now() - interval '10 minutes', now() + interval '2 hours','community') returning id`)).id;
    await rejects(rpc(U.w3, 'start_shift', [s, SYD.lat, SYD.lng]), /no_client_location/);
  });

  test('site coordinates take priority for group shifts', async () => {
    const s = (await one(`insert into public.shifts (client_id, caregiver_id, site_id, start_time, end_time, support_family)
      values ('${CL[3]}','${CG.w3}','30000000-0000-0000-0000-000000000001', now() - interval '10 minutes', now() + interval '2 hours','community') returning id`)).id;
    const r = await rpc(U.w3, 'start_shift', [s, SYD.lat, SYD.lng]);
    assert.equal(r.distance_m, 0);
  });

  test('too early / not assigned / too late', async () => {
    const early = (await one(`insert into public.shifts (client_id, caregiver_id, start_time, end_time, support_family)
      values ('${CL[0]}','${CG.w2}', now() + interval '3 hours', now() + interval '5 hours','community') returning id`)).id;
    await rejects(rpc(U.w2, 'start_shift', [early, SYD.lat, SYD.lng]), /too_early/);
    await rejects(rpc(U.w1, 'start_shift', [early, SYD.lat, SYD.lng]), /not_assigned/);
    await rejects(rpc(U.nobody, 'start_shift', [early, SYD.lat, SYD.lng]), /no support worker profile/);
    const past = (await one(`insert into public.shifts (client_id, caregiver_id, start_time, end_time, support_family)
      values ('${CL[0]}','${CG.w2}', now() - interval '5 hours', now() - interval '3 hours','community') returning id`)).id;
    await rejects(rpc(U.w2, 'start_shift', [past, SYD.lat, SYD.lng]), /too_late/);
  });

  test('ending requires a shift note for every participant, then records hours', async () => {
    const s = (await one(`insert into public.shifts (client_id, caregiver_id, start_time, end_time, support_family, ratio)
      values ('${CL[0]}','${CG.w3}', now() - interval '3 hours', now() + interval '1 hour','community','1:2') returning id`)).id;
    await db.query(`insert into public.shift_clients (shift_id, client_id) values ($1,'${CL[1]}')`, [s]);
    await rpc(U.w3, 'start_shift', [s, SYD.lat, SYD.lng]);
    await db.query(`update public.shift_workers set clock_in_time = now() - interval '2 hours' where shift_id = $1`, [s]);
    await rejects(rpc(U.w3, 'end_shift', [s, SYD.lat, SYD.lng, 0]), /notes_required: write a shift note for .*Cara Client.*Dev Client|notes_required.*Dev Client.*Cara/);
    // a worker can only note participants on their own shift
    await as(db, U.w3, () => db.query(`insert into public.shift_notes (shift_id, client_id, caregiver_id, note) values ($1,'${CL[0]}','${CG.w3}','Cara had a good morning')`, [s]));
    await rejects(as(db, U.w3, () => db.query(`insert into public.shift_notes (shift_id, client_id, caregiver_id, note) values ($1,'${CL[2]}','${CG.w3}','not on this shift')`, [s])), /row-level security/);
    await rejects(as(db, U.w1, () => db.query(`insert into public.shift_notes (shift_id, client_id, caregiver_id, note) values ($1,'${CL[0]}','${CG.w1}','not my shift')`, [s])), /row-level security/);
    await rejects(rpc(U.w3, 'end_shift', [s, SYD.lat, SYD.lng, 0]), /notes_required.*Dev Client/);
    await as(db, U.w3, () => db.query(`insert into public.shift_notes (shift_id, client_id, caregiver_id, note, category, follow_up) values ($1,'${CL[1]}','${CG.w3}','Dev joined the walk','activity', true)`, [s]));
    const r = await rpc(U.w3, 'end_shift', [s, SYD.lat, SYD.lng, 30]);
    assert.equal(Number(r.hours_worked), 1.5); // 2h - 30m break
    const row = await one('select status, hours_worked from public.shifts where id = $1', [s]);
    assert.equal(row.status, 'Completed');
    assert.equal(Number(row.hours_worked), 1.5);
    await rejects(rpc(U.w3, 'end_shift', [s]), /already_ended/);
  });

  test('two workers: shift completes only when both have ended', async () => {
    const r = await create({ client_ids: [CL[0]], worker_ids: [CG.w1, CG.w2], date: '2027-08-02', support_family: 'community', blocks: [{ start_time: '09:00', end_time: '12:00' }] });
    const s = r.shift_ids[0];
    await db.query(`update public.shifts set start_time = now() - interval '1 hour', end_time = now() + interval '2 hours' where id = $1`, [s]);
    await db.query(`update public.shift_workers set clock_in_time = now() - interval '1 hour' where shift_id = $1`, [s]);
    await db.query(`update public.organisation set require_note_on_end = false`);
    await rpc(U.w1, 'end_shift', [s]);
    assert.equal((await one('select status from public.shifts where id = $1', [s])).status, 'In Progress');
    await rpc(U.w2, 'end_shift', [s]);
    assert.equal((await one('select status from public.shifts where id = $1', [s])).status, 'Completed');
    await db.query(`update public.organisation set require_note_on_end = true`);
  });

  test('a worker cannot edit shifts directly', async () => {
    await as(db, U.w1, () => db.query(`update public.shifts set notes='hacked'`));
    assert.equal((await one(`select count(*)::int n from public.shifts where notes = 'hacked'`)).n, 0);
  });

  test('workers only see shifts and participants they are on', async () => {
    await as(db, U.w3, async () => {
      const shifts = (await db.query('select caregiver_id from public.shifts')).rows;
      assert.ok(shifts.length > 0);
            const mine = (await db.query(`select count(*)::int n from public.shift_workers where caregiver_id <> '${CG.w3}'`)).rows[0].n;
      assert.equal(mine, 0);
    });
    await as(db, U.nobody, async () => {
      assert.equal((await db.query('select * from public.shifts')).rows.length, 0);
      assert.equal((await db.query('select * from public.clients')).rows.length, 0);
    });
  });
});

describe('open shifts', () => {
  test('office publishes, a worker accepts, a second worker cannot', async () => {
    const r = await create({ client_ids: [CL[1]], worker_ids: [], date: '2027-09-06', support_family: 'community', blocks: [{ start_time: '09:00', end_time: '11:00' }] });
    await rpc(U.office, 'publish_shift', [r.shift_ids[0]]);
    await as(db, U.w2, async () => assert.equal((await db.query('select id from public.shifts where id = $1', [r.shift_ids[0]])).rows.length, 1));
    await rpc(U.w2, 'accept_offered_shift', [r.shift_ids[0]]);
    await rejects(rpc(U.w3, 'accept_offered_shift', [r.shift_ids[0]]), /no longer available/);
    assert.equal((await one('select caregiver_id from public.shifts where id = $1', [r.shift_ids[0]])).caregiver_id, CG.w2);
    assert.equal((await one(`select count(*)::int n from public.notifications where user_id = '${U.w2}' and type='shift'`)).n > 0, true);
  });
});

describe('approval, timesheets, invoices, Xero', () => {
  let done = []; // approved-able shifts

  test('approve needs completion; computes pay by band; locks the shift', async () => {
    // Monday 2027-10-04: 18:00-22:00 => 2h day @40 + 2h evening @44 = 168 pay; billed 120 + 132 = 252
    const r = await create({ client_ids: [CL[0]], worker_ids: [CG.w1], date: '2027-10-04', support_family: 'community', blocks: [{ start_time: '18:00', end_time: '22:00' }] });
    const s = r.shift_ids[0];
    await rejects(rpc(U.office, 'approve_shift', [s]), /not_complete/);
    await rejects(rpc(U.w1, 'approve_shift', [s]), /forbidden/);
    await db.query(`update public.shift_workers set clock_in_time = '2027-10-04 18:00+11', clock_out_time = '2027-10-04 22:00+11' where shift_id = $1`, [s]);
    await rpc(U.office, 'approve_shift', [s]);
    const w = await one('select approved_hours, pay_amount from public.shift_workers where shift_id = $1', [s]);
    assert.deepEqual([Number(w.approved_hours), Number(w.pay_amount)], [4, 168]);
    const sh = await one('select approval_status, approved_by from public.shifts where id = $1', [s]);
    assert.equal(sh.approval_status, 'approved');
    await rejects(db.query(`update public.shifts set end_time = end_time + interval '1 hour' where id = $1`, [s]), /shift_locked/);
    await rejects(rpc(U.office, 'split_shift', [s, '2027-10-04T08:00:00Z']), /not_splittable/);
    // workers can no longer touch notes on an approved shift
    await rpc(U.office, 'unapprove_shift', [s]);
    await rpc(U.office, 'approve_shift', [s]);
    done.push(s);
  });

  test('sleepover pays the flat each-rate', async () => {
    const r = await create({ client_ids: [CL[1]], worker_ids: [CG.w2], date: '2027-10-05', support_family: 'sil', is_sleepover: true, blocks: [{ start_time: '22:00', end_time: '06:00' }] });
    await rpc(U.office, 'approve_shift', [r.shift_ids[0], true]); // use scheduled times
    assert.equal(Number((await one('select pay_amount from public.shift_workers where shift_id = $1', [r.shift_ids[0]])).pay_amount), 150);
    done.push(r.shift_ids[0]);
  });

  test('bulk approve reports failures instead of aborting', async () => {
    const r = await create({ client_ids: [CL[2]], worker_ids: [CG.w3], date: '2027-10-06', support_family: 'community', blocks: [{ start_time: '09:00', end_time: '10:00' }] });
    const res = await rpc(U.office, 'approve_shifts', [[done[0], r.shift_ids[0]]]);
    assert.equal(res.approved, 1);
    assert.equal(res.failed.length, 1);
    assert.match(res.failed[0].error, /not_complete/);
  });

  test('rejecting a shift notifies the worker', async () => {
    const r = await create({ client_ids: [CL[2]], worker_ids: [CG.w3], date: '2027-10-07', support_family: 'community', blocks: [{ start_time: '09:00', end_time: '10:00' }] });
    await rejects(rpc(U.office, 'reject_shift', [r.shift_ids[0], '']), /give a reason/);
    await rpc(U.office, 'reject_shift', [r.shift_ids[0], 'Please add your break']);
    const n = await one(`select message from public.notifications where user_id = '${U.w3}' and type = 'approval'`);
    assert.equal(n.message, 'Please add your break');
  });

  test('timesheet: pending shifts block approval, then totals add up', async () => {
    await db.query('select public.ensure_pay_periods($1::date, $2::date)', ['2027-09-27', '2027-10-31']);
    const pp = await one(`select id, period_start::text from public.pay_periods where date '2027-10-04' between period_start and period_end`);
    await rpc(U.office, 'ensure_timesheets', [pp.id]);
    const ts = await one('select id from public.timesheets where pay_period_id = $1 and caregiver_id = $2', [pp.id, CG.w1]);
    // a completed-but-unapproved shift in the period blocks the timesheet
    const r = await create({ client_ids: [CL[0]], worker_ids: [CG.w1], date: '2027-10-08', support_family: 'community', blocks: [{ start_time: '09:00', end_time: '11:00' }] });
    await db.query(`update public.shift_workers set clock_in_time='2027-10-08 09:00+11', clock_out_time='2027-10-08 11:00+11' where shift_id=$1`, [r.shift_ids[0]]);
    await rpc(U.w1, 'submit_timesheet', [ts.id]);
    await rejects(rpc(U.office, 'approve_timesheet', [ts.id]), /pending_shifts/);
    await rpc(U.office, 'approve_timesheet', [ts.id, true]); // approves the pending shift too
    const t = await one('select * from public.timesheet_totals where timesheet_id = $1', [ts.id]);
    assert.equal(t.status, 'approved');
    assert.equal(Number(t.gross_pay_segments), 168 + 80); // 4h evening shift + 2h weekday = 168 + 2*40
    assert.equal(t.pending_shifts, 0);
    // approved timesheet locks its shifts against un-approval
    await rejects(rpc(U.office, 'unapprove_shift', [done[0]]), /timesheet_locked/);
    await rpc(U.office, 'reopen_timesheet', [ts.id]);
    // workers see their own timesheet only
    await as(db, U.w2, async () => assert.equal((await db.query('select * from public.timesheets where caregiver_id = $1', [CG.w1])).rows.length, 0));
  });

  test('invoices: generated per participant from approved shifts only, once', async () => {
    const ids = await rpc(U.office, 'generate_invoices', ['2027-10-01', '2027-10-31']);
    const inv = await q('select i.*, c.first_name from public.invoices i join public.clients c on c.id = i.client_id order by c.first_name');
    assert.equal(ids.length, inv.length);
    const cara = inv.find((i) => i.first_name === 'Cara');
    // Cara: 18:00-22:00 shift (120+132) + 09:00-11:00 shift (120)
    assert.equal(Number(cara.subtotal), 372);
    assert.equal(Number(cara.gst_amount), 0);
    assert.match(cara.number, /^INV-\d{5}$/);
    const dev = inv.find((i) => i.first_name === 'Dev');
    assert.equal(Number(dev.subtotal), 300); // the sleepover
    // unapproved shift (Eli's) is not invoiced
    assert.equal(inv.find((i) => i.first_name === 'Eli'), undefined);
    // idempotent
    assert.deepEqual(await rpc(U.office, 'generate_invoices', ['2027-10-01', '2027-10-31']), []);
    // invoiced shifts cannot be un-approved or repriced
    await rejects(rpc(U.office, 'unapprove_shift', [done[0]]), /shift_invoiced/);
    await rejects(db.query(`update public.shifts set support_family = 'sil' where id = $1`, [done[0]]), /shift_locked|shift_invoiced/);
  });

  test('invoice workflow, GST, Xero export view, void', async () => {
    await as(db, U.admin, () => db.query(`update public.organisation set gst_rate = 0.10`));
    const cara = await one(`select id from public.invoices where client_id = '${CL[0]}'`);
    await rpc(U.office, 'set_invoice_status', [cara.id, 'approved']);
    const draftOne = await one(`select id from public.invoices where client_id = '${CL[1]}'`);
    await rejects(rpc(U.office, 'set_invoice_status', [draftOne.id, 'paid']), /cannot move an invoice from draft to paid/);
    const rows = await as(db, U.office, async () => (await db.query('select * from public.xero_invoice_export')).rows);
    assert.ok(rows.length >= 2);
    assert.equal(rows[0].contact_name, 'Cara Client');
    assert.equal(rows[0].account_code, '200');
    assert.equal(rows[0].tax_type, 'GST Free Income');
    assert.equal(await rpc(U.office, 'mark_invoices_exported', [[cara.id], 'XERO-123']), 1);
    // draft invoices are not exported
    const dev = await one(`select id, status from public.invoices where client_id = '${CL[1]}'`);
    assert.equal(dev.status, 'draft');
    assert.equal(rows.filter((r) => r.invoice_id === dev.id).length, 0);
    // void frees segments for re-invoicing
    await rejects(rpc(U.office, 'void_invoice', [dev.id, '']), /reason/);
    await rpc(U.office, 'void_invoice', [dev.id, 'Wrong participant']);
    assert.equal((await one(`select count(*)::int n from public.shift_segments where client_id = '${CL[1]}' and invoice_line_id is not null`)).n, 0);
    const again = await rpc(U.office, 'generate_invoices', ['2027-10-01', '2027-10-31', [CL[1]]]);
    assert.equal(again.length, 1);
    await as(db, U.admin, () => db.query(`update public.organisation set gst_rate = 0`));
  });

  test('only office can see invoices', async () => {
    await as(db, U.w1, async () => assert.equal((await db.query('select * from public.invoices')).rows.length, 0));
    await rejects(rpc(U.w1, 'generate_invoices', ['2027-10-01', '2027-10-31']), /forbidden/);
  });
});

describe('chat', () => {
  test('DMs are private and idempotent', async () => {
    const a = await rpc(U.w1, 'get_or_create_dm', [U.w2]);
    const b = await rpc(U.w2, 'get_or_create_dm', [U.w1]);
    assert.equal(a, b);
    await as(db, U.w1, () => db.query(`insert into public.chat_messages (channel_id, sender_id, body) values ($1, '${U.w1}', 'hi Walt')`, [a]));
    await as(db, U.w2, async () => assert.equal((await db.query('select body from public.chat_messages where channel_id = $1', [a])).rows[0].body, 'hi Walt'));
    await as(db, U.w3, async () => assert.equal((await db.query('select * from public.chat_messages where channel_id = $1', [a])).rows.length, 0));
    await rejects(as(db, U.w3, () => db.query(`insert into public.chat_messages (channel_id, sender_id, body) values ($1, '${U.w3}', 'sneaky')`, [a])), /row-level security/);
    await rejects(as(db, U.w1, () => db.query(`insert into public.chat_messages (channel_id, sender_id, body) values ($1, '${U.w2}', 'spoofed')`, [a])), /row-level security/);
  });

  test('office creates channels; staff join public ones; private ones need an invite', async () => {
    await rejects(rpc(U.w1, 'create_channel', ['general']), /only office staff/);
    const gen = await rpc(U.office, 'create_channel', ['General', 'channel', [], false, 'Everyone']);
    const priv = await rpc(U.office, 'create_channel', ['Managers', 'channel', [U.admin], true]);
    await rejects(rpc(U.office, 'create_channel', ['general']), /already exists/);
    await rpc(U.w1, 'join_channel', [gen]);
    await rejects(rpc(U.w1, 'join_channel', [priv]), /invite only/);
    await as(db, U.w1, async () => {
      const names = (await db.query('select name from public.chat_channels order by name')).rows.map((r) => r.name);
      assert.ok(names.includes('General') && !names.includes('Managers'));
    });
    await as(db, U.w1, () => db.query(`insert into public.chat_messages (channel_id, sender_id, body) values ($1, '${U.w1}', 'hello team')`, [gen]));
    await as(db, U.office, () => db.query(`select public.join_channel($1)`, [gen]));
    const ov = await as(db, U.office, async () => (await db.query('select name, unread from public.chat_overview where channel_id = $1', [gen])).rows[0]);
    assert.equal(Number(ov.unread), 1);
    await rpc(U.office, 'mark_channel_read', [gen]);
  });

  test('any worker can start a private group chat', async () => {
    const g = await rpc(U.w1, 'create_channel', ['Morning crew', 'group', [U.w2, U.w3]]);
    await as(db, U.w3, async () => assert.equal((await db.query('select count(*)::int n from public.chat_members where channel_id = $1', [g])).rows[0].n, 3));
    await as(db, U.nobody, async () => assert.equal((await db.query('select * from public.chat_channels where id = $1', [g])).rows.length, 0));
  });
});

describe('onboarding and terms', () => {
  test('new staff must accept the terms before they are cleared; office reviews uploads', async () => {
    const n = await rpc(U.office, 'start_onboarding', [U.w1, null]);
    assert.equal(n, 8);
    assert.equal(await rpc(U.office, 'start_onboarding', [U.w1, null]), 0); // idempotent
    const before = await rpc(U.w1, 'my_onboarding');
    assert.equal(before.complete, false);
    assert.equal(before.needs_terms, true);

    const docs = await as(db, U.w1, async () => (await db.query('select * from public.pending_legal_documents()')).rows);
    assert.deepEqual(docs.map((d) => d.kind).sort(), ['code_of_conduct', 'privacy', 'terms']);
    assert.ok(docs.every((d) => d.audience !== 'client' && d.audience !== 'office'));
    await rejects(rpc(U.w1, 'accept_document', [docs[0].id, 'x']), /type your full name/);
    for (const d of docs) await rpc(U.w1, 'accept_document', [d.id, 'Wendy One']);
    const mid = await rpc(U.w1, 'my_onboarding');
    assert.equal(mid.needs_terms, false);
    assert.equal(mid.complete, false); // uploads still outstanding

    // upload steps need a file, then office approval
    const tasks = await as(db, U.w1, async () => (await db.query(`select id, step_key, status from public.onboarding_tasks where profile_id = '${U.w1}'`)).rows);
    assert.equal(tasks.filter((t) => t.status === 'approved').length, 3);
    for (const t of tasks.filter((t) => t.status === 'todo' && ['id', 'screening'].includes(t.step_key))) {
      await rejects(rpc(U.w1, 'submit_onboarding_task', [t.id, {}, null]), /attach a file/);
      await rpc(U.w1, 'submit_onboarding_task', [t.id, {}, `${U.w1}/${t.step_key}.pdf`]);
    }
    for (const t of tasks.filter((t) => t.step_key === 'emergency')) await rpc(U.w1, 'submit_onboarding_task', [t.id, { name: 'Sam', phone: '0400' }, null]);
    for (const t of tasks.filter((t) => t.step_key === 'induction')) await rpc(U.office, 'submit_onboarding_task', [t.id, {}, null]); // office marks it done
    const submitted = await q(`select id, step_key from public.onboarding_tasks where profile_id = '${U.w1}' and status = 'submitted'`);
    assert.equal(submitted.length, 3);
    await rejects(rpc(U.office, 'review_onboarding_task', [submitted[0].id, false, '']), /say what needs fixing/);
    await rpc(U.office, 'review_onboarding_task', [submitted[0].id, false, 'Photo is blurry']);
    for (const t of submitted.slice(1)) await rpc(U.office, 'review_onboarding_task', [t.id, true, null]);
    assert.equal((await rpc(U.w1, 'my_onboarding')).complete, false); // one rejected
    await rpc(U.w1, 'submit_onboarding_task', [submitted[0].id, {}, `${U.w1}/retry.pdf`]);
    await rpc(U.office, 'review_onboarding_task', [submitted[0].id, true, null]);
    assert.equal((await rpc(U.w1, 'my_onboarding')).complete, true); // optional first-aid step is not required
    // another worker cannot touch w1's task
    await rejects(rpc(U.w2, 'submit_onboarding_task', [submitted[1].id, {}, 'x']), /not your task|already approved/);
  });

  test('participants are onboarded by the office, signing on their behalf', async () => {
    assert.equal(await rpc(U.office, 'start_onboarding', [null, CL[0]]), 6);
    const sa = await one(`select id from public.legal_documents where kind = 'service_agreement'`);
    await rejects(rpc(U.w1, 'accept_document', [sa.id, 'Cara Client', CL[0]]), /forbidden/);
    await rpc(U.office, 'accept_document', [sa.id, 'Cara Client', CL[0]]);
    assert.equal((await one(`select status from public.onboarding_tasks where client_id = '${CL[0]}' and step_key = 'service_agreement'`)).status, 'approved');
    assert.equal((await one(`select count(*)::int n from public.legal_acceptances where client_id = '${CL[0]}'`)).n, 1);
  });

  test('publishing a new terms version asks everyone to accept again', async () => {
    const t = await one(`select id from public.legal_documents where kind = 'terms' and audience = 'staff'`);
    const next = (await one(`select max(version)::int + 1 v from public.legal_documents where kind = 'terms' and audience = 'staff'`)).v;
    await as(db, U.admin, () => db.query(`insert into public.legal_documents (kind, title, audience, version, body) values ('terms','Staff Terms of Use','staff',$1,'new text')`, [next]));
    const pend = await as(db, U.w1, async () => (await db.query(`select version from public.pending_legal_documents() where kind = 'terms'`)).rows);
    assert.deepEqual(pend.map((p) => p.version), [next]);
    assert.equal((await rpc(U.w1, 'my_onboarding')).needs_terms, true);
    await as(db, U.office, async () => assert.equal((await db.query(`select count(*)::int n from public.legal_documents`)).rows[0].n > 0, true));
    assert.ok(t.id);
  });
});

describe('participant privacy', () => {
  test('a worker with no shifts for a participant cannot see them', async () => {
    await as(db, U.nobody, async () => assert.equal((await db.query('select * from public.clients')).rows.length, 0));
    await as(db, U.w3, async () => {
      const seen = (await db.query('select first_name from public.clients')).rows.map((r) => r.first_name);
      assert.ok(seen.includes('Eli')); // w3 has had shifts with Eli
    });
  });
});

describe('mobile app read/write paths (support worker under RLS)', () => {
  test('every view and RPC the mobile app calls works for a worker and is scoped to them', async () => {
    await as(db, U.w2, async () => {
      const q1 = async (sql) => (await db.query(sql)).rows;
      assert.equal((await q1('select * from public.organisation_public')).length, 1);
      assert.ok((await q1('select * from public.staff_directory')).length >= 5);
      assert.ok((await q1('select name from public.shift_team')).every((r) => r.name));
      const team = await q1('select distinct shift_id from public.shift_team');
      const mine = await q1(`select distinct shift_id from public.shift_workers where caregiver_id = '${CG.w2}'`);
      assert.deepEqual(team.map((r) => r.shift_id).sort(), mine.map((r) => r.shift_id).sort()); // only shifts I am on
      await q1('select * from public.chat_overview');
      await q1('select * from public.timesheet_totals');
      assert.equal((await q1(`select count(*)::int n from public.timesheet_totals t where t.caregiver_id <> '${CG.w2}'`))[0].n, 0);
      await q1('select * from public.pending_legal_documents()');
      assert.equal(typeof (await q1('select public.my_onboarding() r'))[0].r.complete, 'boolean');
    });
  });

  test('a worker can file an incident on their own shift, but not on someone else\'s', async () => {
    const own = await one(`select shift_id from public.shift_workers where caregiver_id = '${CG.w2}' limit 1`);
    await as(db, U.w2, () => db.query(
      `insert into public.incidents (shift_id, client_id, caregiver_id, incident_type, severity, description, photo_urls)
       values ($1, '${CL[0]}', '${CG.w2}', 'Fall', 'Low', 'Slipped on the kitchen floor', array['${U.w2}/a.jpg'])`, [own.shift_id]));
    const other = await one(`select shift_id from public.shift_workers where caregiver_id = '${CG.w3}' and shift_id not in (select shift_id from public.shift_workers where caregiver_id = '${CG.w2}') limit 1`);
    await rejects(as(db, U.w2, () => db.query(
      `insert into public.incidents (shift_id, caregiver_id, incident_type, description) values ($1, '${CG.w2}', 'Fall', 'x')`, [other.shift_id])), /row-level security/);
    await rejects(as(db, U.w2, () => db.query(
      `insert into public.incidents (caregiver_id, incident_type, description) values ('${CG.w3}', 'Fall', 'as someone else')`)), /row-level security/);
    // office sees it on the dashboard
    const seen = await as(db, U.office, async () => (await db.query(`select count(*)::int n from public.incidents where description like 'Slipped%'`)).rows[0].n);
    assert.equal(seen, 1);
    // another worker cannot read it
    await as(db, U.w3, async () => assert.equal((await db.query(`select * from public.incidents where description like 'Slipped%'`)).rows.length, 0));
  });

  test('time off: a worker requests, office approves, the worker cannot approve themselves', async () => {
    await as(db, U.w2, () => db.query(`insert into public.time_off_requests (caregiver_id, start_date, end_date, reason) values ('${CG.w2}','2027-12-20','2027-12-24','Holiday')`));
    await rejects(as(db, U.w2, () => db.query(`insert into public.time_off_requests (caregiver_id, start_date, end_date, status) values ('${CG.w2}','2027-12-27','2027-12-28','Approved')`)), /row-level security/);
    await as(db, U.w2, () => db.query(`update public.time_off_requests set status = 'Approved'`));
    assert.equal((await one(`select count(*)::int n from public.time_off_requests where status = 'Approved'`)).n, 0);
    await as(db, U.office, () => db.query(`update public.time_off_requests set status = 'Approved'`));
    assert.equal((await one(`select count(*)::int n from public.time_off_requests where status = 'Approved'`)).n, 1);
  });

  test('workers can mark their own notifications read and nobody else\'s', async () => {
    await as(db, U.w2, () => db.query(`update public.notifications set read = true`));
    assert.equal((await one(`select count(*)::int n from public.notifications where user_id = '${U.w2}' and not read`)).n, 0);
    assert.ok((await one(`select count(*)::int n from public.notifications where user_id <> '${U.w2}' and read`)).n === 0);
  });

  test('uploads go to the worker\'s own folder only', async () => {
    await as(db, U.w2, () => db.query(`insert into storage.objects (bucket_id, name, owner) values ('onboarding', '${U.w2}/id.jpg', '${U.w2}')`));
    await rejects(as(db, U.w2, () => db.query(`insert into storage.objects (bucket_id, name) values ('onboarding', '${U.w3}/steal.jpg')`)), /row-level security/);
    await as(db, U.w3, async () => assert.equal((await db.query(`select * from storage.objects where name like '${U.w2}/%'`)).rows.length, 0));
    await as(db, U.office, async () => assert.equal((await db.query(`select * from storage.objects where name like '${U.w2}/%'`)).rows.length, 1));
    await rejects(as(db, U.w2, () => db.query(`insert into storage.objects (bucket_id, name) values ('branding', '${U.w2}/logo.png')`)), /row-level security/);
  });
});

describe('create_shifts input validation', () => {
  test('empty or unknown participant / worker ids give a clear message', async () => {
    const base = { date: '2031-02-03', support_family: 'community', blocks: [{ start_time: '09:00', end_time: '10:00' }] };
    await rejects(create({ ...base, client_ids: [CL[0]], worker_ids: [null] }), /id is empty/);
    await rejects(create({ ...base, client_ids: ['99999999-0000-0000-0000-000000000000'], worker_ids: [] }), /participants does not exist/);
    await rejects(create({ ...base, client_ids: [CL[0]], worker_ids: ['99999999-0000-0000-0000-000000000000'] }), /workers does not exist/);
  });
});

describe('documents hub', () => {
  const D = (n) => `40000000-0000-0000-0000-0000000000${String(n).padStart(2, '0')}`;
  const ids = (rows) => rows.map((r) => r.id).sort();
  const seeAs = (user) => as(db, user, async () => ids((await db.query('select id from public.documents')).rows));
  const W4 = '00000000-0000-0000-0000-0000000000b4', CG4 = '10000000-0000-0000-0000-0000000000b4';
  const soon = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);

  before(async () => {
    await db.exec(`insert into auth.users (id, email) values ('${W4}','w4@x.test');
      insert into public.profiles (id,email,first_name,last_name,role) values ('${W4}','w4@x.test','Wes','Four','caregiver');
      insert into public.caregivers (id,user_id,name,email,worker_level) values ('${CG4}','${W4}','Wes Four','w4@x.test','level_2')`);
    await as(db, U.office, () => db.query(`
      insert into public.documents (id, title, category, caregiver_id, client_id, file_path, file_name, visible_to_staff, expiry_date) values
        ('${D(1)}', 'Wendy screening check', 'NDIS Worker Screening', '${CG.w1}', null, 'office/1.pdf', '1.pdf', false, current_date - 1),
        ('${D(2)}', 'Cara behaviour support plan', 'Behaviour Support Plan', null, '${CL[0]}', 'office/2.pdf', '2.pdf', true, current_date + 10),
        ('${D(3)}', 'Cara NDIS plan (office only)', 'NDIS Plan', null, '${CL[0]}', 'office/3.pdf', '3.pdf', false, null),
        ('${D(4)}', 'Dev risk assessment', 'Risk Assessment', null, '${CL[1]}', 'office/4.pdf', '4.pdf', true, null),
        ('${D(5)}', 'Code of conduct', 'Policy', null, null, 'office/5.pdf', '5.pdf', true, null),
        ('${D(6)}', 'Board minutes', 'Other', null, null, 'office/6.pdf', '6.pdf', false, null)`));
    await db.exec(`insert into public.client_caregivers (client_id, caregiver_id) values ('${CL[0]}', '${CG.w1}')`);
  });

  test('office sees everything; workers see own, shared org docs and shared docs of participants they support', async () => {
    assert.equal((await seeAs(U.office)).length, 6);
    assert.deepEqual(await seeAs(U.w1), [D(1), D(2), D(5)].sort());
    assert.deepEqual(await seeAs(W4), [D(5)]);
    assert.deepEqual(await seeAs(null), []);
  });

  test('being rostered with a participant soon also shares their documents', async () => {
    await create({ client_ids: [CL[1]], worker_ids: [CG4], date: soon, support_family: 'community', blocks: [{ start_time: '09:00', end_time: '11:00' }] });
    assert.deepEqual(await seeAs(W4), [D(4), D(5)].sort());
  });

  test('worker uploads are forced to pending review, own-only, and cannot be edited or deleted', async () => {
    await as(db, U.w1, () => db.query(`insert into public.documents (id, title, category, caregiver_id, file_path, file_name, status, visible_to_staff)
      values ('${D(7)}', 'My first aid', 'First Aid', '${CG.w1}', '${U.w1}/fa.pdf', 'fa.pdf', 'approved', true)`));
    const row = await one(`select status, visible_to_staff, uploaded_by from public.documents where id = '${D(7)}'`);
    assert.deepEqual([row.status, row.visible_to_staff, row.uploaded_by], ['pending_review', false, U.w1]);
    await rejects(as(db, U.w1, () => db.query(`insert into public.documents (title, caregiver_id, file_path, file_name) values ('x', '${CG.w2}', '${U.w1}/x.pdf', 'x.pdf')`)), /row-level security|forbidden/);
    await rejects(as(db, U.w1, () => db.query(`insert into public.documents (title, caregiver_id, client_id, file_path, file_name) values ('x', '${CG.w1}', '${CL[0]}', '${U.w1}/y.pdf', 'y.pdf')`)), /row-level security|forbidden/);
    await as(db, U.w1, () => db.query(`update public.documents set status = 'approved' where id = '${D(7)}'`));
    await as(db, U.w1, () => db.query(`delete from public.documents where id = '${D(1)}'`));
    assert.equal((await one(`select status from public.documents where id = '${D(7)}'`)).status, 'pending_review');
    assert.equal((await one(`select count(*)::int n from public.documents where id = '${D(1)}'`)).n, 1);
  });

  test('office review stamps who approved it and when', async () => {
    await as(db, U.office, () => db.query(`update public.documents set status = 'approved' where id = '${D(7)}'`));
    const r = await one(`select status, reviewed_by, reviewed_at from public.documents where id = '${D(7)}'`);
    assert.equal(r.status, 'approved');
    assert.equal(r.reviewed_by, U.office);
    assert.ok(r.reviewed_at);
  });

  test('files: workers upload to their own folder and can only read files of documents they can see', async () => {
    await db.exec(`insert into storage.objects (bucket_id, name) values ('documents', 'office/2.pdf'), ('documents', 'office/3.pdf'), ('documents', 'office/4.pdf')`);
    await as(db, U.w1, () => db.query(`insert into storage.objects (bucket_id, name) values ('documents', '${U.w1}/fa.pdf')`));
    await rejects(as(db, U.w1, () => db.query(`insert into storage.objects (bucket_id, name) values ('documents', '${U.w2}/evil.pdf')`)), /row-level security/);
    const files = await as(db, U.w1, async () => (await db.query(`select name from storage.objects where bucket_id = 'documents' order by name`)).rows.map((r) => r.name));
    assert.deepEqual(files, [`${U.w1}/fa.pdf`, 'office/2.pdf']);
  });

  test('approving a renewal archives the older copy of the same kind; other kinds and other people are untouched', async () => {
    await as(db, U.office, () => db.query(`
      insert into public.documents (id, title, category, caregiver_id, file_path, file_name, expiry_date, created_at) values
        ('${D(20)}', 'Old CPR', 'CPR', '${CG.w3}', 'office/20.pdf', '20.pdf', current_date - 5, now() - interval '2 days'),
        ('${D(21)}', 'Degree', 'Qualification', '${CG.w3}', 'office/21.pdf', '21.pdf', null, now() - interval '2 days'),
        ('${D(22)}', 'Other worker CPR', 'CPR', '${CG.w1}', 'office/22.pdf', '22.pdf', current_date - 5, now() - interval '2 days')`));
    // Worker uploads the renewal: pending, so nothing is archived yet.
    await as(db, U.w3, () => db.query(`insert into public.documents (id, title, category, caregiver_id, file_path, file_name, expiry_date)
      values ('${D(23)}', 'New CPR', 'CPR', '${CG.w3}', '${U.w3}/cpr.pdf', 'cpr.pdf', current_date + 365)`));
    assert.equal((await one(`select archived from public.documents where id = '${D(20)}'`)).archived, false);
    await as(db, U.office, () => db.query(`update public.documents set status = 'approved' where id = '${D(23)}'`));
    const a = Object.fromEntries((await q(`select id, archived from public.documents where id in ('${D(20)}','${D(21)}','${D(22)}','${D(23)}')`)).map((r) => [r.id, r.archived]));
    assert.deepEqual([a[D(20)], a[D(21)], a[D(22)], a[D(23)]], [true, false, false, false]);
    // A second qualification never replaces the first.
    await as(db, U.office, () => db.query(`insert into public.documents (title, category, caregiver_id, file_path, file_name) values ('Cert IV', 'Qualification', '${CG.w3}', 'office/24.pdf', '24.pdf')`));
    assert.equal((await one(`select archived from public.documents where id = '${D(21)}'`)).archived, false);
    await as(db, U.office, () => db.query(`delete from public.documents where id in ('${D(20)}','${D(21)}','${D(22)}','${D(23)}') or file_path = 'office/24.pdf'`));
  });

  test('expiry summary counts expired, expiring soon and pending review within what the caller can see', async () => {
    const office = await as(db, U.office, async () => (await db.query('select * from public.document_expiry_summary(30)')).rows[0]);
    assert.deepEqual([Number(office.expired), Number(office.expiring), Number(office.pending_review)], [1, 1, 0]);
    const w2 = await as(db, W4, async () => (await db.query('select * from public.document_expiry_summary(30)')).rows[0]);
    assert.deepEqual([Number(w2.expired), Number(w2.expiring)], [0, 0]);
  });
});

describe('rescheduling shifts', () => {
  const times = async (id) => one(`select ${local('start_time')} st, ${local('end_time')} en from public.shifts where id = $1`, [id]);
  const resched = (user, id, s, e, scope = 'this', date = null) => rpc(user, 'reschedule_shift', [id, s, e, scope, date]);

  test('office changes the times of one shift; it is repriced for the new length', async () => {
    const { shift_ids: [id] } = await create({ client_ids: [CL[2]], worker_ids: [CG.w3], date: '2032-03-01', support_family: 'community', blocks: [{ start_time: '09:00', end_time: '11:00' }] });
    const r = await resched(U.office, id, '10:00', '13:00');
    assert.equal(r.updated, 1);
    assert.deepEqual(await times(id), { st: '2032-03-01 10:00', en: '2032-03-01 13:00' });
    assert.equal(Number((await one(`select sum(units) u from public.shift_segments where shift_id = $1`, [id])).u), 3);
    assert.equal((await one(`select action from public.activity_log where shift_id = $1 order by id desc limit 1`, [id])).action, 'rescheduled');
  });

  test('a single shift can move to another day, and an earlier end time means overnight', async () => {
    const { shift_ids: [id] } = await create({ client_ids: [CL[2]], worker_ids: [CG.w3], date: '2032-03-02', support_family: 'community', blocks: [{ start_time: '09:00', end_time: '11:00' }] });
    await resched(U.office, id, '22:00', '06:00', 'this', '2032-03-04');
    assert.deepEqual(await times(id), { st: '2032-03-04 22:00', en: '2032-03-05 06:00' });
  });

  test('a series keeps each shift on its own day', async () => {
    const r = await create({ client_ids: [CL[2]], worker_ids: [], date: '2032-04-05', support_family: 'community',
      blocks: [{ start_time: '09:00', end_time: '10:00' }], repeat: { freq: 'weekly', weekdays: [1], count: 3 } });
    assert.equal(r.shift_ids.length, 3);
    const res = await resched(U.office, r.shift_ids[0], '08:00', '10:30', 'all');
    assert.equal(res.updated, 3);
    const rows = await q(`select ${local('start_time')} st, ${local('end_time')} en from public.shifts where id = any($1) order by start_time`, [r.shift_ids]);
    assert.deepEqual(rows.map((x) => x.st), ['2032-04-05 08:00', '2032-04-12 08:00', '2032-04-19 08:00']);
    assert.ok(rows.every((x) => x.en.endsWith('10:30')));
    await rejects(resched(U.office, r.shift_ids[0], '08:00', '09:00', 'all', '2032-05-01'), /bad_scope/);
  });

  test('refuses to double-book an assigned worker, and skips started shifts', async () => {
    const a = (await create({ client_ids: [CL[2]], worker_ids: [CG.w3], date: '2032-03-08', support_family: 'community', blocks: [{ start_time: '09:00', end_time: '11:00' }] })).shift_ids[0];
    await create({ client_ids: [CL[1]], worker_ids: [CG.w3], date: '2032-03-08', support_family: 'community', blocks: [{ start_time: '13:00', end_time: '15:00' }] });
    await rejects(resched(U.office, a, '12:00', '14:00'), /worker_clash/);
    assert.deepEqual(await times(a), { st: '2032-03-08 09:00', en: '2032-03-08 11:00' });
    await db.query(`update public.shift_workers set clock_in_time = now() where shift_id = $1`, [a]);
    await rejects(resched(U.office, a, '09:30', '11:00'), /started/);
    await rejects(resched(U.office, a, 'nine', '11:00'), /bad_time/);
  });

  test('support workers cannot reschedule', async () => {
    const { shift_ids: [id] } = await create({ client_ids: [CL[2]], worker_ids: [], date: '2032-03-10', support_family: 'community', blocks: [{ start_time: '09:00', end_time: '11:00' }] });
    await rejects(resched(U.w3, id, '10:00', '12:00'), /forbidden/);
  });
});

describe('profile photos', () => {
  const url = (uid, f = 'me.jpg') => `https://example.supabase.co/storage/v1/object/public/avatars/${uid}/${f}`;

  test('a worker sets their own photo and it appears on their staff record', async () => {
    await as(db, U.w2, () => db.query(`update public.profiles set avatar_url = $1 where id = $2`, [url(U.w2), U.w2]));
    assert.equal((await one(`select profile_picture_url from public.caregivers where id = $1`, [CG.w2])).profile_picture_url, url(U.w2));
  });

  test('photos must come from our avatars bucket', async () => {
    await rejects(as(db, U.w2, () => db.query(`update public.profiles set avatar_url = 'https://evil.example/pixel.gif' where id = $1`, [U.w2])), /avatar_url_check/);
    await rejects(as(db, U.w2, () => db.query(`update public.profiles set avatar_url = $1 where id = $2`, [url(U.w2, '../x.jpg'), U.w2])), /avatar_url_check/);
  });

  test("workers cannot change someone else's photo; admins can", async () => {
    await as(db, U.w2, () => db.query(`update public.profiles set avatar_url = $1 where id = $2`, [url(U.w3), U.w3]));
    assert.equal((await one(`select avatar_url from public.profiles where id = $1`, [U.w3])).avatar_url, null);
    await as(db, U.admin, () => db.query(`update public.profiles set avatar_url = $1 where id = $2`, [url(U.w3), U.w3]));
    assert.equal((await one(`select profile_picture_url from public.caregivers where id = $1`, [CG.w3])).profile_picture_url, url(U.w3));
  });

  test('uploads: own folder only, and office may upload for anyone', async () => {
    await as(db, U.w2, () => db.query(`insert into storage.objects (bucket_id, name) values ('avatars', '${U.w2}/a.jpg')`));
    await rejects(as(db, U.w2, () => db.query(`insert into storage.objects (bucket_id, name) values ('avatars', '${U.w3}/b.jpg')`)), /row-level security/);
    await as(db, U.office, () => db.query(`insert into storage.objects (bucket_id, name) values ('avatars', '${U.w3}/c.jpg')`));
  });
});

describe('staff suggestions', () => {
  test("the client's team comes first; people on leave or double-booked are left out", async () => {
    await db.exec(`insert into public.client_caregivers (client_id, caregiver_id) values ('${CL[3]}', '${CG.w2}') on conflict do nothing`);
    const { shift_ids: [target] } = await create({ client_ids: [CL[3]], worker_ids: [], date: '2033-01-03', support_family: 'community', blocks: [{ start_time: '09:00', end_time: '12:00' }] });
    // w3 is busy at the same time; w1 is on approved leave that day.
    await create({ client_ids: [CL[1]], worker_ids: [CG.w3], date: '2033-01-03', support_family: 'community', blocks: [{ start_time: '10:00', end_time: '11:00' }] });
    await db.exec(`insert into public.time_off_requests (caregiver_id, start_date, end_date, status) values ('${CG.w1}', '2033-01-02', '2033-01-04', 'Approved')`);
    const rows = await as(db, U.office, async () => (await db.query(`select * from public.suggest_staff($1, 10)`, [target])).rows);
    const ids = rows.map((r) => r.caregiver_id);
    assert.equal(ids[0], CG.w2);
    assert.equal(rows[0].on_team, true);
    assert.ok(rows[0].reasons.some((r) => /team/.test(r)));
    assert.ok(!ids.includes(CG.w1), 'on leave');
    assert.ok(!ids.includes(CG.w3), 'double-booked');
  });

  test('support workers cannot see suggestions', async () => {
    const { shift_ids: [id] } = await create({ client_ids: [CL[3]], worker_ids: [], date: '2033-01-10', support_family: 'community', blocks: [{ start_time: '09:00', end_time: '10:00' }] });
    await rejects(as(db, U.w1, () => db.query(`select * from public.suggest_staff($1)`, [id])), /forbidden/);
  });
});

describe('leave from the dashboard', () => {
  test('office records approved leave for a worker; the decision is stamped', async () => {
    const r = await as(db, U.office, async () => (await db.query(
      `insert into public.time_off_requests (caregiver_id, start_date, end_date, status, leave_type, reason)
       values ($1, '2034-02-01', '2034-02-03', 'Approved', 'Sick leave', 'Flu') returning id, approved_by, approved_at, leave_type`, [CG.w3])).rows[0]);
    assert.equal(r.approved_by, U.office);
    assert.ok(r.approved_at);
    assert.equal(r.leave_type, 'Sick leave');
    await as(db, U.office, () => db.query(`delete from public.time_off_requests where id = $1`, [r.id]));
    assert.equal((await one(`select count(*)::int n from public.time_off_requests where id = $1`, [r.id])).n, 0);
  });

  test('workers request leave for themselves only, and cannot record it as approved', async () => {
    await rejects(as(db, U.w3, () => db.query(`insert into public.time_off_requests (caregiver_id, start_date, end_date, status) values ($1, '2034-03-01', '2034-03-01', 'Approved')`, [CG.w3])), /row-level security/);
    await rejects(as(db, U.w3, () => db.query(`insert into public.time_off_requests (caregiver_id, start_date, end_date) values ($1, '2034-03-01', '2034-03-01')`, [CG.w2])), /row-level security/);
    await rejects(as(db, U.office, () => db.query(`insert into public.time_off_requests (caregiver_id, start_date, end_date, leave_type) values ($1, '2034-03-01', '2034-03-01', 'Holiday')`, [CG.w3])), /leave_type_check/);
  });
});

describe('scheduler upgrades', () => {
  const live = async (worker = CG.w1) => (await one(`insert into public.shifts (client_id, caregiver_id, start_time, end_time, support_family)
    values ('${CL[0]}','${worker}', now() - interval '1 hour', now() + interval '2 hours','community') returning id`)).id;

  test('office sets type, bonus, break, drop-off and tasks on many shifts at once; workers cannot', async () => {
    const { shift_ids: ids } = await create({ client_ids: [CL[0]], worker_ids: [], date: '2035-01-08', support_family: 'community', blocks: [{ start_time: '09:00', end_time: '12:00' }], repeat: { freq: 'daily', count: 2 } });
    const type = await one(`select id from public.shift_types where name = 'Community access'`);
    const n = await rpc(U.office, 'set_shift_details', [ids, { shift_type_id: type.id, bonus_amount: 25, planned_break_minutes: 30, break_paid: false, dropoff_address: 'Bondi Beach', tasks: [{ label: 'Give medication', mandatory: true }, { label: 'Tidy kitchen' }] }]);
    assert.equal(n, 2);
    const row = await one(`select shift_type_id, bonus_amount, planned_break_minutes, dropoff_address from public.shifts where id = $1`, [ids[1]]);
    assert.equal(row.shift_type_id, type.id);
    assert.equal(Number(row.bonus_amount), 25);
    assert.equal(row.planned_break_minutes, 30);
    assert.equal(row.dropoff_address, 'Bondi Beach');
    assert.equal((await one(`select count(*)::int n from public.shift_tasks where shift_id = $1`, [ids[1]])).n, 2);
    // replacing the list removes tasks that are no longer there
    await rpc(U.office, 'set_shift_details', [[ids[0]], { tasks: [{ label: 'Give medication', mandatory: false }] }]);
    const t = await q(`select label, mandatory from public.shift_tasks where shift_id = $1`, [ids[0]]);
    assert.deepEqual(t.map((r) => [r.label, r.mandatory]), [['Give medication', false]]);
    await rejects(rpc(U.office, 'set_shift_details', [ids, { bonus_amount: -5 }]), /invalid/);
    await rejects(rpc(U.w1, 'set_shift_details', [ids, { bonus_amount: 5 }]), /forbidden/);
  });

  test('mandatory tasks block ending the shift until the worker ticks them off', async () => {
    const s = await live(CG.w1);
    await rpc(U.office, 'set_shift_details', [[s], { tasks: [{ label: 'Check blood sugar', mandatory: true }, { label: 'Optional walk' }] }]);
    const task = await one(`select id from public.shift_tasks where shift_id = $1 and mandatory`, [s]);
    await rejects(rpc(U.w1, 'complete_shift_task', [task.id, true]), /not_started/);
    await rpc(U.w1, 'start_shift', [s, SYD.lat, SYD.lng]);
    await rejects(rpc(U.w2, 'complete_shift_task', [task.id, true]), /not_assigned/);
    await as(db, U.w1, () => db.query(`insert into public.shift_notes (shift_id, client_id, caregiver_id, note) values ($1,'${CL[0]}','${CG.w1}','All good')`, [s]));
    await rejects(rpc(U.w1, 'end_shift', [s, SYD.lat, SYD.lng, 0]), /tasks_required: .*Check blood sugar/);
    await rpc(U.w1, 'complete_shift_task', [task.id, true]);
    const tasks = await as(db, U.w1, async () => (await db.query(`select label, done_at from public.shift_tasks where shift_id = $1`, [s])).rows);
    assert.equal(tasks.length, 2, 'workers see the tasks on their shift');
    await rpc(U.w1, 'end_shift', [s, SYD.lat, SYD.lng, 0]);
  });

  test('cancel by client bills and pays; cancel by us does neither; staff are notified; rebook restores', async () => {
    const { shift_ids: [a, b] } = await create({ client_ids: [CL[1]], worker_ids: [CG.w2], date: '2035-02-05', support_family: 'community', blocks: [{ start_time: '09:00', end_time: '10:00' }, { start_time: '13:00', end_time: '14:00' }] });
    const before = (await one(`select count(*)::int n from public.notifications where user_id = $1`, [U.w2])).n;
    assert.equal(await rpc(U.office, 'cancel_shifts', [[a], 'Unwell', null, 'client', 'health', true]), 1);
    assert.equal(await rpc(U.office, 'cancel_shifts', [[b], 'Staff shortage', null, 'provider', null, false]), 1);
    const ra = await one(`select status, cancel_pay, cancelled_by, cancel_ndis_reason from public.shifts where id = $1`, [a]);
    const rb = await one(`select cancel_pay, cancelled_by from public.shifts where id = $1`, [b]);
    assert.deepEqual([ra.status, ra.cancel_pay, ra.cancelled_by, ra.cancel_ndis_reason], ['Cancelled', true, 'client', 'health']);
    assert.deepEqual([rb.cancel_pay, rb.cancelled_by], [false, 'provider']);
    assert.equal((await one(`select count(*)::int n from public.notifications where user_id = $1`, [U.w2])).n, before + 1, 'only the notify=true cancel sends a message');
    await rejects(rpc(U.office, 'cancel_shifts', [[a], null, null, 'nobody']), /invalid/);
    // the old three-argument call still works
    const { shift_ids: [c] } = await create({ client_ids: [CL[1]], worker_ids: [], date: '2035-02-06', support_family: 'community', blocks: [{ start_time: '09:00', end_time: '10:00' }] });
    assert.equal(await rpc(U.office, 'cancel_shifts', [[c], 'old app', true]), 1);
    assert.equal((await one(`select cancelled_by from public.shifts where id = $1`, [c])).cancelled_by, 'client');

    await rpc(U.office, 'rebook_shift', [a]);
    const back = await one(`select status, cancel_reason, cancelled_by, cancel_pay from public.shifts where id = $1`, [a]);
    assert.deepEqual([back.status, back.cancel_reason, back.cancelled_by, back.cancel_pay], ['Scheduled', null, null, false]);
    await rejects(rpc(U.office, 'rebook_shift', [a]), /only a cancelled shift/);
    await rejects(rpc(U.w2, 'rebook_shift', [b]), /forbidden/);
    const log = await q(`select action from public.activity_log where shift_id = $1 order by id`, [a]);
    assert.deepEqual(log.map((r) => r.action).filter((x) => /cancel|rebook/.test(x)), ['shift_cancelled', 'shift_rebooked']);
  });

  test('a drop-off address skips the end-of-shift location check', async () => {
    await db.query(`update public.organisation set enforce_geofence_on_end = true`);
    try {
      const s = await live(CG.w3);
      await rpc(U.w3, 'start_shift', [s, SYD.lat, SYD.lng]);
      await as(db, U.w3, () => db.query(`insert into public.shift_notes (shift_id, client_id, caregiver_id, note) values ($1,'${CL[0]}','${CG.w3}','Dropped at the shops')`, [s]));
      await rejects(rpc(U.w3, 'end_shift', [s, SYD.lat + 0.05, SYD.lng, 0]), /outside_geofence/);
      await rpc(U.office, 'set_shift_details', [[s], { dropoff_address: 'Westfield Bondi Junction' }]);
      await rpc(U.w3, 'end_shift', [s, SYD.lat + 0.05, SYD.lng, 0]);
    } finally {
      await db.query(`update public.organisation set enforce_geofence_on_end = false`);
    }
  });

  test('shift types: everyone can read them, only the office can change them', async () => {
    const rows = await as(db, U.w1, async () => (await db.query(`select name from public.shift_types order by sort`)).rows);
    assert.ok(rows.length >= 5 && rows[0].name === 'Standard');
    await rejects(as(db, U.w1, () => db.query(`insert into public.shift_types (name, colour) values ('Mine', '#000000')`)), /row-level security/);
    await as(db, U.office, () => db.query(`insert into public.shift_types (name, colour) values ('Respite', '#123ABC')`));
    await rejects(as(db, U.office, () => db.query(`insert into public.shift_types (name, colour) values ('Bad', 'red')`)), /colour_check/);
  });
});

describe('shift extras', () => {
  const live = async (worker = CG.w1, client = CL[0]) => (await one(`insert into public.shifts (client_id, caregiver_id, start_time, end_time, support_family)
    values ('${client}','${worker}', now() - interval '1 hour', now() + interval '2 hours','community') returning id`)).id;
  const note = (user, cg, s, text) => as(db, user, () => db.query(`insert into public.shift_notes (shift_id, client_id, caregiver_id, note) values ($1,'${CL[0]}','${cg}',$2) returning id`, [s, text]));
  const SIG = 'M10 10 L40 40 L80 20';

  test('signatures: required sign-offs block ending until captured; only the worker on shift can sign', async () => {
    const s = await live(CG.w1);
    await rpc(U.office, 'set_shift_details', [[s], { require_client_signature: true, require_worker_signature: true }]);
    await rejects(rpc(U.w1, 'sign_shift', [s, 'client', 'Pat', SIG, 300, 150]), /not_started/);
    await rpc(U.w1, 'start_shift', [s, SYD.lat, SYD.lng]);
    await note(U.w1, CG.w1, s, 'Fine');
    await rejects(rpc(U.w2, 'sign_shift', [s, 'client', 'Pat', SIG, 300, 150]), /not_assigned/);
    await rejects(rpc(U.w1, 'sign_shift', [s, 'client', 'Pat', '<script>', 300, 150]), /strokes_check|check constraint/);
    await rejects(rpc(U.w1, 'end_shift', [s, SYD.lat, SYD.lng, 0]), /signature_required: ask the client/);
    await rpc(U.w1, 'sign_shift', [s, 'client', 'Pat Client', SIG, 300, 150]);
    await rpc(U.w1, 'sign_shift', [s, 'client', 'Pat Client', SIG + ' L90 90', 300, 150]); // re-signing replaces
    await rejects(rpc(U.w1, 'end_shift', [s, SYD.lat, SYD.lng, 0]), /signature_required: sign the shift yourself/);
    await rpc(U.w1, 'sign_shift', [s, 'worker', 'Wendy', SIG, 300, 150]);
    await rpc(U.w1, 'end_shift', [s, SYD.lat, SYD.lng, 0]);
    assert.equal((await one(`select count(*)::int n from public.shift_signatures where shift_id = $1`, [s])).n, 2);
    const seen = await as(db, U.w2, async () => (await db.query(`select * from public.shift_signatures where shift_id = $1`, [s])).rows);
    assert.equal(seen.length, 0, 'other workers cannot see the signatures');
  });

  test('trips: workers log trips on their own shift (km or odometer); the office sees them', async () => {
    const s = await live(CG.w2, CL[0]);
    await rpc(U.w2, 'log_trip', [s, 'to_shift', 12.4, 'Own car', null, null, null]);
    await rpc(U.w2, 'log_trip', [s, 'in_shift', null, null, 'Shops', 10500, 10508.5]);
    await rejects(rpc(U.w2, 'log_trip', [s, 'in_shift', null, null, null, 100, 90]), /odometer/);
    await rejects(rpc(U.w2, 'log_trip', [s, 'later', 5]), /choose when/);
    await rejects(rpc(U.w3, 'log_trip', [s, 'return', 5]), /not_assigned/);
    const trips = await q(`select trip_kind, distance from public.mileage where shift_id = $1 order by created_at`, [s]);
    assert.deepEqual(trips.map((t) => [t.trip_kind, Number(t.distance)]), [['to_shift', 12.4], ['in_shift', 8.5]]);
    const mine = await one(`select id from public.mileage where shift_id = $1 and trip_kind = 'to_shift'`, [s]);
    await rejects(rpc(U.w3, 'delete_trip', [mine.id]), /forbidden/);
    await rpc(U.w2, 'delete_trip', [mine.id]);
    assert.equal((await one(`select count(*)::int n from public.mileage where shift_id = $1`, [s])).n, 1);
  });

  test('confirmation: assigned staff start pending, confirm or decline; declining frees the slot and tells the office', async () => {
    const { shift_ids: [a] } = await create({ client_ids: [CL[2]], worker_ids: [CG.w1], date: '2036-01-07', support_family: 'community', blocks: [{ start_time: '09:00', end_time: '11:00' }] });
    await rpc(U.office, 'set_shift_details', [[a], { confirmation_required: true }]);
    assert.equal((await one(`select confirmation from public.shift_workers where shift_id = $1`, [a])).confirmation, 'pending');
    const ask = await one(`select title from public.notifications where user_id = $1 order by timestamp desc limit 1`, [U.w1]);
    assert.equal(ask.title, 'Please confirm a shift');
    await rpc(U.w1, 'respond_to_shift', [a, true, null]);
    assert.equal((await one(`select confirmation from public.shift_workers where shift_id = $1`, [a])).confirmation, 'confirmed');
    await rejects(rpc(U.w1, 'respond_to_shift', [a, false, null]), /not_pending/);

    // newly assigned staff on a confirmation shift start pending; declining removes them
    await db.query(`insert into public.shift_workers (shift_id, caregiver_id, role) values ($1, $2, 'support')`, [a, CG.w2]);
    assert.equal((await one(`select confirmation from public.shift_workers where shift_id = $1 and caregiver_id = $2`, [a, CG.w2])).confirmation, 'pending');
    const officeBefore = (await one(`select count(*)::int n from public.notifications where user_id = $1`, [U.office])).n;
    await rpc(U.w2, 'respond_to_shift', [a, false, 'Away that day']);
    assert.equal((await one(`select count(*)::int n from public.shift_workers where shift_id = $1 and caregiver_id = $2`, [a, CG.w2])).n, 0);
    assert.equal((await one(`select count(*)::int n from public.notifications where user_id = $1`, [U.office])).n, officeBefore + 1);
    const log = await one(`select reason from public.activity_log where shift_id = $1 and action = 'shift_declined'`, [a]);
    assert.equal(log.reason, 'Away that day');
    // switching it off clears outstanding requests
    await db.query(`insert into public.shift_workers (shift_id, caregiver_id, role) values ($1, $2, 'support')`, [a, CG.w3]);
    await rpc(U.office, 'set_shift_details', [[a], { confirmation_required: false }]);
    assert.equal((await one(`select confirmation from public.shift_workers where shift_id = $1 and caregiver_id = $2`, [a, CG.w3])).confirmation, null);
    // starting a pending shift confirms it
    const s = await live(CG.w3, CL[1]);
    await rpc(U.office, 'set_shift_details', [[s], { confirmation_required: true }]);
    await rpc(U.w3, 'start_shift', [s, SYD.lat, SYD.lng]);
    assert.equal((await one(`select confirmation from public.shift_workers where shift_id = $1`, [s])).confirmation, 'confirmed');
  });

  test('per-staff times: must sit inside the shift; pay follows them', async () => {
    const { shift_ids: [g] } = await create({ client_ids: [CL[0], CL[1]], worker_ids: [CG.w1, CG.w2], ratio: '2:2', date: '2036-02-04', support_family: 'community', blocks: [{ start_time: '09:00', end_time: '15:00' }] });
    const sh = await one(`select start_time, end_time from public.shifts where id = $1`, [g]);
    const start = new Date(sh.start_time), end = new Date(sh.end_time);
    const h = (n) => new Date(start.getTime() + n * 3_600_000).toISOString();
    await rejects(rpc(U.office, 'set_worker_times', [g, CG.w2, h(-1), h(2)]), /inside the shift/);
    await rejects(rpc(U.w2, 'set_worker_times', [g, CG.w2, h(0), h(2)]), /forbidden/);
    await rpc(U.office, 'set_worker_times', [g, CG.w2, h(0), h(3)]);
    const full = Number(await rpc(U.office, 'compute_worker_pay', [g, CG.w1, null]));
    const part = Number(await rpc(U.office, 'compute_worker_pay', [g, CG.w2, null]));
    assert.ok(part > 0 && Math.abs(part * 2 - full) < 0.05, `half the hours, half the pay (${part} vs ${full})`);
    // setting the shift's own times clears them
    await rpc(U.office, 'set_worker_times', [g, CG.w2, start.toISOString(), end.toISOString()]);
    assert.equal((await one(`select planned_start from public.shift_workers where shift_id = $1 and caregiver_id = $2`, [g, CG.w2])).planned_start, null);
  });

  test('extra charges are billed on the invoice; progress-note corrections show until the invoice is sent', async () => {
    const item = (await one(`select item_number from public.support_items order by item_number limit 1`)).item_number;
    const { shift_ids: [s] } = await create({ client_ids: [CL[3]], worker_ids: [CG.w3], date: '2036-03-04', support_family: 'community', blocks: [{ start_time: '09:00', end_time: '10:00' }] });
    await rejects(rpc(U.office, 'add_shift_charge', [s, [CL[0]], item, 1]), /every client/);
    await rejects(rpc(U.w3, 'add_shift_charge', [s, [CL[3]], item, 1]), /forbidden/);
    assert.equal(await rpc(U.office, 'add_shift_charge', [s, [CL[3]], item, 2, 'Equipment hire', 15]), 1);
    const { rows: [{ id: noteId }] } = await as(db, U.office, () => db.query(`insert into public.shift_notes (shift_id, client_id, caregiver_id, note) values ($1,$2,$3,'Went to the park') returning id`, [s, CL[3], CG.w3]));
    await rpc(U.office, 'approve_shift', [s, true]);
    const [inv] = await rpc(U.office, 'generate_invoices', ['2036-03-01', '2036-03-31', [CL[3]]]);
    const lines = await q(`select description, amount from public.invoice_lines where invoice_id = $1 order by description`, [inv]);
    const extra = lines.find((l) => /additional charge/.test(l.description));
    assert.ok(extra && Number(extra.amount) === 30 && /Equipment hire/.test(extra.description), 'the charge is its own line');
    await rejects(rpc(U.office, 'remove_shift_charge', [(await one(`select id from public.shift_charges where shift_id = $1`, [s])).id]), /invoiced/);

    // a correction made while the invoice is a draft is what the invoice shows
    await rpc(U.office, 'edit_shift_note', [noteId, 'Went to the park and had lunch']);
    const shown = await as(db, U.office, async () => (await db.query(`select * from public.invoice_progress_notes($1)`, [inv])).rows);
    assert.equal(shown[0].note, 'Went to the park and had lunch');
    assert.ok(shown[0].edited_at);
    assert.equal((await one(`select original_note from public.shift_notes where id = $1`, [noteId])).original_note, 'Went to the park');
    await rejects(rpc(U.w1, 'edit_shift_note', [noteId, 'x']), /forbidden/);
    await rpc(U.office, 'set_invoice_status', [inv, 'approved']);
    await rpc(U.office, 'set_invoice_status', [inv, 'sent']);
    await rejects(rpc(U.office, 'edit_shift_note', [noteId, 'Changed after sending']), /invoice_sent/);

    // voiding releases the charge for the next invoice
    await rpc(U.office, 'set_invoice_status', [inv, 'approved']);
    await rpc(U.office, 'void_invoice', [inv, 'Wrong period']);
    assert.equal((await one(`select invoice_line_id from public.shift_charges where shift_id = $1`, [s])).invoice_line_id, null);
  });

  test('attachments: staff on the shift can see the list; others and workers cannot add', async () => {
    const s = await live(CG.w1, CL[0]);
    await as(db, U.office, () => db.query(`insert into public.shift_attachments (shift_id, path, name, size_bytes, mime) values ($1::uuid, $1::text || '/a.pdf', 'Care plan.pdf', 1000, 'application/pdf')`, [s]));
    await rejects(as(db, U.office, () => db.query(`insert into public.shift_attachments (shift_id, path, name, size_bytes, mime) values ($1, 'other/a.pdf', 'x.pdf', 10, 'application/pdf')`, [s])), /check/);
    await rejects(as(db, U.office, () => db.query(`insert into public.shift_attachments (shift_id, path, name, size_bytes, mime) values ($1::uuid, $1::text || '/big.pdf', 'big.pdf', 20000000, 'application/pdf')`, [s])), /check/);
    assert.equal((await as(db, U.w1, async () => (await db.query(`select * from public.shift_attachments where shift_id = $1`, [s])).rows)).length, 1);
    assert.equal((await as(db, U.w2, async () => (await db.query(`select * from public.shift_attachments where shift_id = $1`, [s])).rows)).length, 0);
    await rejects(as(db, U.w1, () => db.query(`insert into public.shift_attachments (shift_id, path, name, size_bytes, mime) values ($1::uuid, $1::text || '/b.pdf', 'b.pdf', 10, 'application/pdf')`, [s])), /row-level security/);
  });
});

describe('client lifecycle', () => {
  const X = '20000000-0000-0000-0000-0000000000e1', Y = '20000000-0000-0000-0000-0000000000e2';
  const day = async (n) => (await one(`select ((now() at time zone 'Australia/Sydney')::date + $1::int)::text as d`, [n])).d;
  const book = async (n, ids = [X], workers = [], extra = {}) =>
    (await create({ client_ids: ids, worker_ids: workers, date: await day(n), support_family: 'community', allow_overlap: true,
      blocks: [{ start_time: '09:00', end_time: '10:00' }], ...extra })).shift_ids[0];
  const shift = (id) => one(`select status, deleted from public.shifts where id = $1`, [id]);

  before(async () => {
    await db.exec(`insert into public.clients (id, first_name, last_name) values ('${X}','Xan','Life'), ('${Y}','Yas','Life')`);
  });

  test('dates are required where they matter, and every change is kept in the history', async () => {
    await rejects(rpc(U.office, 'set_client_status', [[X], 'hospitalised', await day(0)]), /dates_required/);
    await rejects(rpc(U.office, 'set_client_status', [[X], 'on_hold']), /dates_required/);
    await rejects(rpc(U.office, 'set_client_status', [[X], 'deceased']), /date of passing/);
    await rejects(rpc(U.office, 'set_client_status', [[X], 'on_hold', await day(3), await day(1)]), /end date/);
    await rejects(rpc(U.office, 'set_client_status', [[X], 'nonsense']), /unknown client status/);
    await rejects(rpc(U.w1, 'set_client_status', [[X], 'lost']), /forbidden/);
    await rpc(U.office, 'set_client_status', [[X], 'on_hold', await day(0), null, 'Overseas']);
    const h = await one(`select * from public.client_status_history where client_id = $1 order by id desc limit 1`, [X]);
    assert.deepEqual([h.from_status, h.to_status, h.note, h.changed_by], ['active', 'on_hold', 'Overseas', U.office]);
    await rpc(U.office, 'set_client_status', [[X], 'active']);
    const c = await one(`select status, status_start, status_end from public.clients where id = $1`, [X]);
    assert.deepEqual(c, { status: 'active', status_start: null, status_end: null });
    assert.equal((await one(`select note from public.client_status_history where client_id = $1 order by id desc limit 1`, [X])).note, null);
    assert.equal((await as(db, U.w1, async () => (await db.query(`select * from public.client_status_history`)).rows)).length, 0);
  });

  test('only active clients can be booked, but their existing shifts stay editable', async () => {
    const s = await book(5);
    await rpc(U.office, 'set_client_status', [[X], 'waitlist']);
    await rejects(book(6), /client_not_active/);
    await rejects(rpc(U.office, 'add_shift_client', [await book(6, [Y], [], { ratio: '1:2' }), X]), /client_not_active/);
    assert.equal((await shift(s)).status, 'Scheduled');
    await as(db, U.office, () => db.query(`update public.shifts set caregiver_id = $2 where id = $1`, [s, CG.w1]));
    const at = (await one(`select start_time + interval '30 minutes' as t from public.shifts where id = $1`, [s])).t;
    assert.ok(await rpc(U.office, 'split_shift', [s, at]));
    await rpc(U.office, 'set_client_status', [[X], 'active']);
  });

  test('a hospital stay can cancel only the shifts inside it, and leaves group shifts running', async () => {
    const inside = await book(11, [X], [CG.w2]), group = await book(12, [X, Y], [], { ratio: '1:2' }), after = await book(20);
    const imp = await rpc(U.office, 'client_shift_impact', [[X], await day(10), await day(14)]);
    assert.equal(imp.affected, 2);
    const r = await rpc(U.office, 'set_client_status', [[X], 'hospitalised', await day(10), await day(14), null, true]);
    assert.deepEqual([r.cancelled, r.left_group], [1, 1]);
    assert.equal((await shift(inside)).status, 'Cancelled');
    assert.equal((await shift(after)).status, 'Scheduled');
    assert.deepEqual(await q(`select client_id from public.shift_clients where shift_id = $1`, [group]), [{ client_id: Y }]);
    assert.ok(await one(`select 1 from public.notifications where user_id = $1 and data->>'shift_id' = $2`, [U.w2, inside]));
    await rpc(U.office, 'set_client_status', [[X], 'active']);
  });

  test('archiving removes shifts from tomorrow on, blocks booking, and restoring brings the client back', async () => {
    const tomorrow = await book(1, [X], [CG.w3]);
    const t = (await one(`insert into public.shifts (client_id, date, start_time, end_time, support_family)
      select $1, d, d::timestamp at time zone 'Australia/Sydney', (d + interval '23 hours 59 minutes') at time zone 'Australia/Sydney', 'community'
      from (select (now() at time zone 'Australia/Sydney')::date d) x returning id`, [X])).id;
    await rejects(rpc(U.w1, 'archive_clients', [[X]]), /forbidden/);
    const r = await rpc(U.office, 'archive_clients', [[X]]);
    assert.equal(r.archived, 1);
    assert.ok(r.removed >= 1);
    assert.equal((await shift(tomorrow)).deleted, true);
    assert.equal((await shift(t)).deleted, false);
    assert.ok(await one(`select 1 from public.notifications where user_id = $1 and data->>'shift_id' = $2`, [U.w3, tomorrow]));
    await rejects(book(3), /archived/);
    await rejects(rpc(U.office, 'set_client_status', [[X], 'lost']), /archived/);
    assert.equal(await rpc(U.office, 'unarchive_clients', [[X]]), 1);
    assert.ok(await book(3));
  });

  test('staff information: workers see it only for their clients; headings are admin only', async () => {
    const h = (await one(`select id from public.client_info_headings where mandatory limit 1`)).id;
    const put = (u, body) => as(db, u, () => db.query(`insert into public.client_info (client_id, heading_id, body) values ($1,$2,$3)
      on conflict (client_id, heading_id) do update set body = excluded.body`, [Y, h, body]));
    const gaps = async () => (await as(db, U.office, async () => (await db.query(`select * from public.client_attention() where client_id = $1`, [Y])).rows))[0].info_gaps;
    const read = (u) => as(db, u, async () => (await db.query(`select body from public.client_info where client_id = $1`, [Y])).rows);
    assert.equal(await gaps(), 1);
    await put(U.office, 'Call 000');
    assert.equal(await gaps(), 0);
    await rejects(put(U.w1, 'x'), /row-level security/);
    assert.equal((await read(U.w1)).length, 0);
    await book(7, [Y], [CG.w1]);
    assert.deepEqual(await read(U.w1), [{ body: 'Call 000' }]);
    await rejects(as(db, U.office, () => db.query(`insert into public.client_info_headings (section, label) values ('need_to_know','Z')`)), /row-level security/);
    await as(db, U.admin, () => db.query(`delete from public.client_info_headings where id = $1`, [h]));
    assert.equal((await read(U.office)).length, 0);
    assert.equal((await as(db, U.w1, async () => (await db.query(`select * from public.client_attention()`)).rows)).length, 0);
  });
});

describe('client documents', () => {
  const X = '20000000-0000-0000-0000-0000000000f1', Y = '20000000-0000-0000-0000-0000000000f2';
  const day = async (n) => (await one(`select ((now() at time zone 'Australia/Sydney')::date + $1::int)::text as d`, [n])).d;
  const typeId = {};
  let n = 0;
  const file = async (client, type, extra = {}) => {
    const row = { visible_to_staff: true, requires_signature: false, expiry_date: null, ...extra };
    return (await as(db, U.office, async () => (await db.query(
      `insert into public.documents (title, client_id, type_id, file_path, file_name, visible_to_staff, requires_signature, expiry_date)
       values ($1,$2,$3,$4,'f.pdf',$5,$6,$7) returning id`,
      [`Doc ${++n}`, client, typeId[type], `office/cd-${n}.pdf`, row.visible_to_staff, row.requires_signature, row.expiry_date])).rows))[0].id;
  };
  const doc = (id) => one(`select * from public.documents where id = $1`, [id]);
  const edit = (id, set) => as(db, U.office, () => db.query(`update public.documents set ${set} where id = $1`, [id]));
  const toSign = (u, shift = null) => as(db, u, async () => (await db.query(`select * from public.documents_to_sign($1)`, [shift])).rows);
  const sign = (u, id, v, name = 'Wendy One') => rpc(u, 'sign_document', [id, v, name, 'M1 1 L9 9', 300, 200]);

  before(async () => {
    await db.exec(`insert into public.clients (id, first_name, last_name) values ('${X}','Xio','Docs'), ('${Y}','Yan','Docs')`);
    await as(db, U.office, () => db.query(`insert into public.client_document_types (name, visible_to_staff, requires_signature, enforcement, attestation) values
      ('Epilepsy Plan', true, true, 'block', 'I will follow the epilepsy plan.'), ('House Rules', true, true, 'warn', 'I have read the house rules.')`));
    for (const t of await q(`select id, name from public.client_document_types`)) typeId[t.name] = t.id;
    await db.exec(`insert into public.client_caregivers (client_id, caregiver_id) values ('${X}', '${CG.w1}')`);
  });

  test('types: only the office edits them, names are unique, and signing needs staff visibility', async () => {
    assert.ok(typeId['Care Plan'] && typeId['NDIS Plan']);
    const add = (u, v) => as(db, u, () => db.query(`insert into public.client_document_types (name, visible_to_staff, requires_signature) values ${v}`));
    await rejects(add(U.w1, `('Nope', true, false)`), /row-level security/);
    await rejects(add(U.office, `('care plan ', true, false)`), /client_document_types_name/);
    await rejects(add(U.office, `('Hidden', false, true)`), /client_document_types_signable/);
  });

  test('type and category stay in step, renaming follows through without looking like an edit, deleting keeps the documents', async () => {
    const id = (await as(db, U.office, async () => (await db.query(`insert into public.documents (title, category, client_id, file_path, file_name) values ('Legacy', 'Risk Assessment', $1, 'office/legacy.pdf', 'l.pdf') returning id`, [Y])).rows))[0].id;
    assert.equal((await doc(id)).type_id, typeId['Risk Assessment']);
    await edit(id, `type_id = '${typeId['Medication Chart']}'`);
    const a = await doc(id);
    assert.equal(a.category, 'Medication Chart');
    await as(db, U.admin, () => db.query(`update public.client_document_types set name = 'Medication Plan' where id = $1`, [typeId['Medication Chart']]));
    const b = await doc(id);
    assert.deepEqual([b.category, b.type_id, b.updated_by, +b.updated_at], ['Medication Plan', typeId['Medication Chart'], U.office, +a.updated_at]);
    await as(db, U.admin, () => db.query(`delete from public.client_document_types where id = $1`, [typeId['Medication Chart']]));
    const c = await doc(id);
    assert.deepEqual([c.category, c.type_id], ['Medication Plan', null]);
  });

  test('two client documents of one type can both be current', async () => {
    const [a, b] = [await file(Y, 'Care Plan'), await file(Y, 'Care Plan')];
    assert.deepEqual([(await doc(a)).archived, (await doc(b)).archived], [false, false]);
  });

  test('required types are flagged until filed, and archived files do not count', async () => {
    const missing = async () => (await as(db, U.office, async () => (await db.query(`select docs_missing n from public.client_attention() where client_id = $1`, [Y])).rows))[0].n;
    await as(db, U.office, () => db.query(`update public.client_document_types set mandatory = true where id = $1`, [typeId['Service Agreement']]));
    assert.equal(await missing(), 1);
    const id = await file(Y, 'Service Agreement', { visible_to_staff: false });
    assert.equal(await missing(), 0);
    await edit(id, 'archived = true');
    assert.equal(await missing(), 1);
    assert.ok((await doc(id)).archived_at);
    await edit(id, 'archived = false');
    assert.equal((await doc(id)).archived_at, null);
  });

  test('read and sign: right people, right version, and re-signing after a replacement', async () => {
    const id = await file(X, 'House Rules', { requires_signature: true });
    await file(X, 'House Rules', { requires_signature: true }); // a batch sends one notice
    assert.equal((await one(`select count(*)::int c from public.notifications where user_id = $1 and type = 'document' and data->>'client_id' = $2`, [U.w1, X])).c, 1);
    await rejects(edit(id, 'visible_to_staff = false'), /sign_needs_visible/);
    assert.ok((await toSign(U.w1)).some((r) => r.document_id === id && r.enforcement === 'warn' && r.attestation === 'I have read the house rules.'));
    assert.equal((await toSign(U.w2)).length, 0);
    await rejects(sign(U.w2, id, 1), /not_available/);
    await rejects(sign(U.office, id, 1), /forbidden/);
    await rejects(sign(U.w1, id, 1, ' '), /full name/);
    await sign(U.w1, id, 1);
    await sign(U.w1, id, 1); // signing twice is harmless
    assert.ok(!(await toSign(U.w1)).some((r) => r.document_id === id));

    await rejects(rpc(U.w1, 'replace_document', [id, 'office/v2.pdf', 'v2.pdf', null, 10]), /forbidden/);
    assert.equal(await rpc(U.office, 'replace_document', [id, 'office/v2.pdf', 'v2.pdf', 'application/pdf', 10, await day(90)]), 2);
    const d = await doc(id);
    assert.deepEqual([d.version, d.file_path, d.file_uploaded_by], [2, 'office/v2.pdf', U.office]);
    assert.ok((await toSign(U.w1)).some((r) => r.document_id === id && r.version === 2));
    await rejects(sign(U.w1, id, 1), /new_version/);
    await sign(U.w1, id, 2);
    const sigs = await q(`select version, attestation from public.document_signatures where document_id = $1 order by version`, [id]);
    assert.deepEqual(sigs, [1, 2].map((version) => ({ version, attestation: 'I have read the house rules.' })));
    assert.equal((await as(db, U.office, async () => (await db.query(`select * from public.document_versions where document_id = $1`, [id])).rows)).length, 1);
    assert.equal((await as(db, U.w1, async () => (await db.query(`select * from public.document_versions`)).rows)).length, 0);
    assert.equal((await as(db, U.w2, async () => (await db.query(`select * from public.document_signatures`)).rows)).length, 0);
    await rejects(as(db, U.w1, () => db.query(`insert into public.document_signatures (document_id, version, caregiver_id, signer_name, attestation, strokes, width, height) values ($1, 2, $2, 'x', 'x', 'M1 1', 300, 200)`, [id, CG.w1])), /permission denied|row-level security/);
    await edit(id, 'archived = true');
    await rejects(rpc(U.office, 'replace_document', [id, 'office/v3.pdf', 'v3.pdf', null, 1]), /archived/);
  });

  test('the office sees who has to sign: the standing team and anyone rostered soon', async () => {
    await create({ client_ids: [X], worker_ids: [CG.w2], date: await day(3), support_family: 'community', allow_overlap: true, blocks: [{ start_time: '02:00', end_time: '03:00' }] });
    const who = await as(db, U.office, async () => (await db.query(`select caregiver_id, next_shift_at from public.client_document_signers($1)`, [X])).rows);
    assert.deepEqual(who.map((r) => r.caregiver_id), [CG.w2, CG.w1]);
    assert.ok(who[0].next_shift_at);
    await rejects(as(db, U.w1, () => db.query(`select * from public.client_document_signers($1)`, [X])), /forbidden/);
  });

  test('a blocking document stops the worker clocking in until signed; warn does not, and the office is never blocked', async () => {
    const s = (await one(`insert into public.shifts (client_id, date, start_time, end_time, support_family, geofence_required)
      values ($1, (now() at time zone 'Australia/Sydney')::date, now() - interval '1 minute', now() + interval '1 hour', 'community', false) returning id`, [X])).id;
    await db.query(`insert into public.shift_workers (shift_id, caregiver_id) values ($1, $2)`, [s, CG.w3]);
    const plan = await file(X, 'Epilepsy Plan', { requires_signature: true });
    const list = await toSign(U.w3, s);
    assert.equal(list[0].enforcement, 'block');
    assert.ok(list.some((r) => r.enforcement === 'warn'));
    await rejects(rpc(U.w3, 'start_shift', [s]), /documents_unsigned: read and sign "Doc \d+" before/);
    assert.equal((await one(`select clock_in_time from public.shift_workers where shift_id = $1`, [s])).clock_in_time, null);
    await sign(U.w3, plan, 1);
    assert.ok((await rpc(U.w3, 'start_shift', [s])).clock_in_time);
    await db.query(`update public.shift_workers set clock_in_time = null where shift_id = $1`, [s]);
    await rpc(U.office, 'replace_document', [plan, 'office/ep2.pdf', 'ep2.pdf', null, 1]);
    await as(db, U.office, () => db.query(`update public.shift_workers set clock_in_time = now() where shift_id = $1`, [s]));
    assert.ok((await one(`select clock_in_time from public.shift_workers where shift_id = $1`, [s])).clock_in_time);
  });

  test('documents of archived clients stop counting as expired', async () => {
    const expired = async () => Number((await as(db, U.office, async () => (await db.query(`select expired from public.document_expiry_summary(30)`)).rows))[0].expired);
    const base = await expired();
    await file(Y, 'NDIS Plan', { expiry_date: await day(-3) });
    assert.equal(await expired(), base + 1);
    await rpc(U.office, 'archive_clients', [[Y]]);
    assert.equal(await expired(), base);
  });
});

describe('staff shift requests', () => {
  const CL5 = '20000000-0000-0000-0000-000000000005';
  const CL6 = '20000000-0000-0000-0000-000000000006';
  const setOrg = (sql) => db.query(`update public.organisation set ${sql}`);
  const lastNote = async (user) => one(`select title, message, data from public.notifications where user_id = $1 order by "timestamp" desc, id desc limit 1`, [user]);
  let typeA, typeB;

  before(async () => {
    await db.exec(`
      insert into public.clients (id,first_name,last_name,email,state,lat,lng,address) values
        ('${CL5}','Gus','Request','c5@x.test','NSW',${SYD.lat},${SYD.lng},'5 Gus St'),
        ('${CL6}','Hal','Funding','c6@x.test','NSW',${SYD.lat},${SYD.lng},'6 Hal St');
      update public.support_items set support_category = 1 where family_key = 'community';
    `);
    typeA = (await one(`insert into public.shift_types (name, colour) values ('Req community', '#123456') returning id`)).id;
    typeB = (await one(`insert into public.shift_types (name, colour) values ('Req sil', '#654321') returning id`)).id;
  });

  test('settings gate requests, and workers can only ask for clients they support', async () => {
    await setOrg(`staff_shift_create = false, staff_shift_edits = false, staff_request_mode = 'review', funding_check = 'off'`);
    const ask = { client_id: CL5, date: '2036-05-05', start: '09:00', end: '11:00' };
    await rejects(rpc(U.w1, 'request_shift', [ask]), /disabled/);
    await setOrg(`staff_shift_create = true, staff_shift_edits = true`);
    await rejects(rpc(U.w1, 'request_shift', [ask]), /not_your_client/);
    await rejects(rpc(U.office, 'request_shift', [ask]), /forbidden/);
    await db.query(`insert into public.client_caregivers (client_id, caregiver_id) values ($1, $2), ($3, $2)`, [CL5, CG.w1, CL6]);
    const opts = await rpc(U.w1, 'staff_shift_options');
    assert.ok(opts.create && opts.edits && opts.clients.some((c) => c.id === CL5 && c.address === '5 Gus St'));
    assert.equal((await rpc(U.w2, 'staff_shift_options')).clients.some((c) => c.id === CL5), false);
    await rejects(rpc(U.w1, 'request_shift', [{ ...ask, date: '2020-01-01' }]), /in_past/);
    await rejects(rpc(U.w1, 'request_shift', [{ ...ask, start: '09:00', end: '09:05' }]), /at least 15 minutes/);
  });

  test("new shift: pending until the office decides; the service follows the client's shift type mapping", async () => {
    await db.query(`insert into public.client_services (client_id, support_family, shift_type_id, is_default) values ($1,'community',$2,true), ($1,'sil',$3,false)`, [CL5, typeA, typeB]);
    const first = await rpc(U.w1, 'request_shift', [{ client_id: CL5, date: '2036-05-05', start: '09:00', end: '11:00', shift_type_id: typeB, note: 'Family asked' }]);
    assert.equal(first.status, 'pending');
    const req = await one(`select * from public.shift_requests where id = $1`, [first.id]);
    assert.equal(req.support_family, 'sil', 'shift type picks the mapped service');
    assert.equal(req.address, '5 Gus St');
    assert.equal((await lastNote(U.office)).title, 'New shift request');
    // the worker sees their own request, others do not
    assert.equal((await as(db, U.w2, async () => (await db.query(`select * from public.shift_requests`)).rows)).length, 0);
    assert.equal((await as(db, U.w1, async () => (await db.query(`select * from public.shift_requests where id = $1`, [first.id])).rows)).length, 1);
    // updating the pending request in place
    await rpc(U.w1, 'request_shift', [{ request_id: first.id, client_id: CL5, date: '2036-05-05', start: '10:00', end: '12:00', shift_type_id: typeA }]);
    assert.equal((await one(`select support_family from public.shift_requests where id = $1`, [first.id])).support_family, 'community');
    await rejects(rpc(U.w1, 'decide_shift_request', [first.id, true, null]), /forbidden/);
    await rpc(U.office, 'decide_shift_request', [first.id, false, 'Already covered']);
    const declined = await lastNote(U.w1);
    assert.equal(declined.title, 'Shift request declined');
    assert.match(declined.message, /Already covered/);
    await rejects(rpc(U.office, 'decide_shift_request', [first.id, true, null]), /not_pending/);

    const second = await rpc(U.w1, 'request_shift', [{ client_id: CL5, date: '2036-05-06', start: '09:00', end: '11:00' }]);
    const before = (await one(`select count(*)::int n from public.notifications where user_id = $1`, [U.w1])).n;
    const shiftId = await rpc(U.office, 'decide_shift_request', [second.id, true, null]);
    const s = await one(`select caregiver_id, client_id, support_family, address, ${local('start_time')} st from public.shifts where id = $1`, [shiftId]);
    assert.deepEqual([s.caregiver_id, s.client_id, s.support_family, s.address, s.st], [CG.w1, CL5, 'community', '5 Gus St', '2036-05-06 09:00']);
    assert.equal((await one(`select count(*)::int n from public.notifications where user_id = $1`, [U.w1])).n, before + 1, 'one message, not two');
    assert.equal((await lastNote(U.w1)).title, 'Shift request approved');
    assert.equal((await one(`select shift_id from public.shift_requests where id = $1`, [second.id])).shift_id, shiftId);
  });

  test('changes: one open request per shift, office edits close it, rules for shared and group shifts', async () => {
    const { shift_ids: [a] } = await create({ client_ids: [CL5], worker_ids: [CG.w1], date: '2036-05-12', support_family: 'community', blocks: [{ start_time: '09:00', end_time: '11:00' }] });
    await rejects(rpc(U.w1, 'request_shift', [{ shift_id: a, date: '2036-05-12', start: '09:00', end: '11:00' }]), /no_change/);
    await rejects(rpc(U.w2, 'request_shift', [{ shift_id: a, date: '2036-05-12', start: '10:00', end: '11:00' }]), /not_assigned/);
    const r = await rpc(U.w1, 'request_shift', [{ shift_id: a, date: '2036-05-13', start: '10:00', end: '12:30', note: 'Appointment moved' }]);
    assert.equal(r.status, 'pending');
    const again = await rpc(U.w1, 'request_shift', [{ shift_id: a, date: '2036-05-13', start: '10:00', end: '13:00' }]);
    assert.equal(again.id, r.id, 'a second change updates the open request');
    const was = await one(`select ${local("(before->>'start_time')::timestamptz", 'HH24:MI')} t from public.shift_requests where id = $1`, [r.id]);
    assert.equal(was.t, '09:00', 'the request keeps the shift as it was');
    // the office moves the shift itself: the request closes and the worker hears about it
    await rpc(U.office, 'reschedule_shift', [a, '08:00', '10:00', 'this', null]);
    assert.equal((await one(`select status from public.shift_requests where id = $1`, [r.id])).status, 'cancelled');
    assert.equal((await lastNote(U.w1)).title, 'Shift request closed');

    // approving a change moves the shift
    const r2 = await rpc(U.w1, 'request_shift', [{ shift_id: a, date: '2036-05-12', start: '13:00', end: '15:00' }]);
    await rpc(U.office, 'decide_shift_request', [r2.id, true, 'OK']);
    assert.equal((await one(`select ${local('start_time', 'HH24:MI')} t from public.shifts where id = $1`, [a])).t, '13:00');
    assert.ok(await one(`select 1 from public.activity_log where shift_id = $1 and action = 'shift_change_approved'`, [a]));

    // shared and group shifts go through the office
    await db.query(`insert into public.shift_workers (shift_id, caregiver_id, role) values ($1, $2, 'support')`, [a, CG.w2]);
    await rejects(rpc(U.w1, 'request_shift', [{ shift_id: a, date: '2036-05-12', start: '14:00', end: '15:00' }]), /shared_shift/);
    const { shift_ids: [g] } = await create({ client_ids: [CL5, CL6], worker_ids: [CG.w1], ratio: '1:2', date: '2036-05-14', support_family: 'community', blocks: [{ start_time: '09:00', end_time: '11:00' }] });
    await rejects(rpc(U.w1, 'request_shift', [{ shift_id: g, date: '2036-05-14', start: '10:00', end: '11:00' }]), /group_shift/);
  });

  test('a worker cannot start a shift while their change request is open', async () => {
    const s = (await one(`insert into public.shifts (client_id, caregiver_id, start_time, end_time, support_family)
      values ('${CL5}','${CG.w3}', now() + interval '10 minutes', now() + interval '2 hours','community') returning id`)).id;
    const day = (await one(`select ${local("(now() + interval '1 day')", 'YYYY-MM-DD')} d`)).d;
    const r = await rpc(U.w3, 'request_shift', [{ shift_id: s, date: day, start: '09:00', end: '10:00' }]);
    await rejects(rpc(U.w3, 'start_shift', [s, SYD.lat, SYD.lng]), /request_pending/);
    await rpc(U.w3, 'withdraw_shift_request', [r.id]);
    await rejects(rpc(U.w3, 'withdraw_shift_request', [r.id]), /not_pending/);
    await rpc(U.w3, 'start_shift', [s, SYD.lat, SYD.lng]);
    await rejects(rpc(U.w3, 'request_shift', [{ shift_id: s, date: day, start: '09:00', end: '10:00' }]), /started/);
  });

  test('funding: warn or block when a shift goes over the plan budget, and at clock-in', async () => {
    const plan = (await one(`insert into public.participant_plans (client_id, start_date, end_date, status) values ($1, current_date - 30, '2036-12-31', 'active') returning id`, [CL6])).id;
    await db.query(`insert into public.plan_budgets (plan_id, category_no, allocated) values ($1, 1, 170)`, [plan]); // $70 is already booked by the group shift above
    await setOrg(`funding_check = 'block'`);
    // Mon 2036-06-02, weekday daytime at $60/h: $100 pays for 1.66 h, so 1.5 whole quarter hours
    const ask = { client_id: CL6, date: '2036-06-02', start: '09:00', end: '11:00' };
    const hint = await rpc(U.w1, 'staff_request_preview', [ask]);
    assert.equal(hint.checked, true);
    assert.equal(hint.over, true);
    assert.equal(Number(hint.hours_left), 1.5);
    assert.equal(hint.estimate, undefined, 'no dollar amounts for staff');
    await rejects(rpc(U.w1, 'request_shift', [ask]), /funding_exceeded: .*Hal.*about 1\.5 hours left/);
    assert.equal((await rpc(U.w1, 'staff_request_preview', [{ ...ask, end: '10:30' }])).over, false);

    await setOrg(`funding_check = 'warn'`);
    const r = await rpc(U.w1, 'request_shift', [ask]);
    assert.equal(r.status, 'pending');
    assert.match(r.warning, /goes over Hal's remaining funding/);
    assert.match((await lastNote(U.office)).message, /goes over the client's funding/);
    const stored = (await one(`select funding from public.shift_requests where id = $1`, [r.id])).funding;
    assert.deepEqual([stored.over, stored.remaining], [true, undefined]);
    await rpc(U.w1, 'withdraw_shift_request', [r.id]);

    // at clock-in
    const live = (await one(`insert into public.shifts (client_id, caregiver_id, start_time, end_time, support_family)
      values ('${CL6}','${CG.w2}', now() - interval '30 minutes', now() + interval '3 hours','community') returning id`)).id;
    await setOrg(`funding_check = 'block'`);
    await rejects(rpc(U.w2, 'start_shift', [live, SYD.lat, SYD.lng]), /funding_exceeded/);
    const office = await rpc(U.office, 'shift_funding', [live]);
    assert.equal(office[0].over, true);
    assert.ok(Number(office[0].estimate) > 100);
    await rejects(rpc(U.w2, 'shift_funding', [live]), /forbidden/);
    await setOrg(`funding_check = 'warn'`);
    await rpc(U.w2, 'start_shift', [live, SYD.lat, SYD.lng]);
  });

  test('auto-approve puts requests straight on the schedule', async () => {
    await setOrg(`staff_request_mode = 'auto', funding_check = 'off'`);
    const r = await rpc(U.w1, 'request_shift', [{ client_id: CL5, date: '2036-07-01', start: '09:00', end: '10:00' }]);
    assert.equal(r.status, 'approved');
    assert.equal((await one(`select caregiver_id from public.shifts where id = $1`, [r.shift_id])).caregiver_id, CG.w1);
    await rejects(rpc(U.w1, 'request_shift', [{ client_id: CL5, date: '2036-07-01', start: '09:30', end: '10:30' }]), /worker_clash/);
    await setOrg(`staff_request_mode = 'review', staff_shift_create = false, staff_shift_edits = false`);
  });
});

describe('email notices, hours already worked, provider travel', () => {
  const CL5 = '20000000-0000-0000-0000-000000000005';
  const setOrg = (sql) => db.query(`update public.organisation set ${sql}`);
  const day = async (offset) => (await one(`select ${local(`(now() + interval '${offset} days')`, 'YYYY-MM-DD')} d`)).d;
  const note = (user, type) => db.query(`insert into public.notifications (user_id, title, message, type) values ($1, 'Hello', 'Body text', $2)`, [user, type]);
  const outbox = () => q(`select * from public.email_outbox order by created_at, id`);

  test('notifications of the chosen kinds are queued as emails; only the server sends them', async () => {
    await db.query(`delete from public.email_outbox`);
    await setOrg(`email_notices = '{}'`);
    await note(U.w1, 'shift_request');
    assert.equal((await outbox()).length, 0, 'off by default');
    await rejects(setOrg(`email_notices = '{everything}'`), /email_notices_check/);
    await setOrg(`email_notices = '{requests,cancellations}'`);
    await note(U.w1, 'shift_request');
    await note(U.w1, 'shift');
    await note(U.w2, 'shift_cancelled');
    const rows = await outbox();
    assert.deepEqual(rows.map((r) => [r.to_email, r.category]), [['w1@x.test', 'requests'], ['w2@x.test', 'cancellations']]);
    assert.equal(rows[0].subject, 'Hello');

    // office can see the queue, staff cannot, and nobody signed in can send
    assert.equal((await as(db, U.office, async () => (await db.query(`select id from public.email_outbox`)).rows)).length, 2);
    assert.equal((await as(db, U.w1, async () => (await db.query(`select id from public.email_outbox`)).rows)).length, 0);
    await rejects(rpc(U.office, 'claim_emails', [5]), /permission denied/);

    const claimed = await q(`select * from public.claim_emails(1)`);
    assert.equal(claimed.length, 1);
    assert.equal(claimed[0].status, 'sending');
    assert.equal((await q(`select * from public.claim_emails(5)`)).length, 1, 'a claimed email is not handed out twice');
    await db.query(`select public.finish_email($1, true)`, [claimed[0].id]);
    assert.equal((await one(`select status from public.email_outbox where id = $1`, [claimed[0].id])).status, 'sent');
    // failures are retried, then given up on
    const other = rows.find((r) => r.id !== claimed[0].id).id;
    await db.query(`select public.finish_email($1, false, 'bounce')`, [other]);
    assert.equal((await one(`select status from public.email_outbox where id = $1`, [other])).status, 'queued');
    await db.query(`update public.email_outbox set attempts = 3 where id = $1`, [other]);
    await db.query(`select public.finish_email($1, false, 'bounce')`, [other]);
    assert.equal((await one(`select status from public.email_outbox where id = $1`, [other])).status, 'failed');
    // stale ones are skipped, not sent late
    await note(U.w1, 'shift_request');
    await db.query(`update public.email_outbox set created_at = now() - interval '3 days' where status = 'queued'`);
    assert.equal((await q(`select * from public.claim_emails(5)`)).length, 0);
    await setOrg(`email_notices = '{}'`);
  });

  test('staff can send hours they already worked, which always wait for the office', async () => {
    await setOrg(`staff_shift_create = true, staff_shift_edits = true, staff_request_mode = 'auto', funding_check = 'off', staff_past_days = 0`);
    const d2 = await day(-2);
    const ask = { client_id: CL5, date: d2, start: '09:00', end: '11:00', note: 'Covered for Sam' };
    await rejects(rpc(U.w1, 'request_shift', [ask]), /in_past/);
    await setOrg(`staff_past_days = 3`);
    assert.equal((await rpc(U.w1, 'staff_shift_options')).past_days, 3);
    await rejects(rpc(U.w1, 'request_shift', [{ ...ask, date: await day(-10) }]), /too_old: .*last 3 days/);
    const now = await one(`select ${local(`(now() - interval '1 hour')`, 'YYYY-MM-DD')} d, ${local(`(now() - interval '1 hour')`, 'HH24:MI')} s, ${local(`(now() + interval '1 hour')`, 'HH24:MI')} e`);
    await rejects(rpc(U.w1, 'request_shift', [{ client_id: CL5, date: now.d, start: now.s, end: now.e }]), /in_progress/);

    const r = await rpc(U.w1, 'request_shift', [ask]);
    assert.deepEqual([r.status, r.past], ['pending', true], 'not auto-approved');
    assert.equal((await one(`select title from public.notifications where user_id = $1 order by "timestamp" desc, id desc limit 1`, [U.office])).title, 'Hours worked to check');
    const shiftId = await rpc(U.office, 'decide_shift_request', [r.id, true, null]);
    const s = await one(`select status, hours_worked from public.shifts where id = $1`, [shiftId]);
    assert.equal(s.status, 'Completed');
    assert.equal(Number(s.hours_worked), 2);
    const w = await one(`select ${local('clock_in_time', 'HH24:MI')} i, ${local('clock_out_time', 'HH24:MI')} o from public.shift_workers where shift_id = $1 and caregiver_id = $2`, [shiftId, CG.w1]);
    assert.deepEqual([w.i, w.o], ['09:00', '11:00']);
    assert.match((await one(`select message from public.notifications where user_id = $1 order by "timestamp" desc, id desc limit 1`, [U.w1])).message, /are recorded/);
  });

  test('a finished shift can be corrected with the hours worked, even with no clock-in', async () => {
    const d2 = await day(-2);
    const { shift_ids: [a] } = await create({ client_ids: [CL5], worker_ids: [CG.w1], date: d2, support_family: 'community', blocks: [{ start_time: '13:00', end_time: '15:00' }] });
    await rejects(rpc(U.w1, 'request_shift', [{ shift_id: a, date: await day(5), start: '13:00', end: '15:00' }]), /times you actually worked/);
    const r = await rpc(U.w1, 'request_shift', [{ shift_id: a, date: d2, start: '13:00', end: '15:30' }]);
    assert.equal(r.status, 'pending');
    const req = await one(`select past, before from public.shift_requests where id = $1`, [r.id]);
    assert.equal(req.past, true);
    assert.equal(req.before.no_clock, true);
    await rpc(U.office, 'decide_shift_request', [r.id, true, null]);
    const s = await one(`select status, ${local('end_time', 'HH24:MI')} e, hours_worked from public.shifts where id = $1`, [a]);
    assert.deepEqual([s.status, s.e, Number(s.hours_worked)], ['Completed', '15:30', 2.5]);
    await setOrg(`staff_past_days = 0, staff_request_mode = 'review'`);
    await rejects(rpc(U.w1, 'request_shift', [{ shift_id: a, date: d2, start: '13:00', end: '16:00' }]), /started: this shift has finished/);
    await setOrg(`staff_shift_create = false, staff_shift_edits = false`);
  });

  test('provider travel is capped by the MMM area and billed at the support rate', async () => {
    await db.query(`update public.clients set mmm = 4 where id = $1`, [CL5]);
    const { shift_ids: [a] } = await create({ client_ids: [CL5], worker_ids: [CG.w1], date: '2036-08-01', support_family: 'community', blocks: [{ start_time: '09:00', end_time: '11:00' }] });
    await rpc(U.w1, 'log_trip', [a, 'to_shift', 25, null, null, null, null, 75]);
    await rpc(U.w1, 'log_trip', [a, 'return', 25, null, null, null, null, 20]);
    await rpc(U.w1, 'log_trip', [a, 'in_shift', 5, null, null, null, null, 15]);
    await rejects(rpc(U.w1, 'log_trip', [a, 'to_shift', 5, null, null, null, null, 0]), /travel time/);
    await rejects(rpc(U.w1, 'shift_travel', [a]), /forbidden/);
    const t = await rpc(U.office, 'shift_travel', [a]);
    assert.deepEqual([t.mmm, t.cap, t.billed], [4, 60, false]);
    assert.deepEqual(t.trips.map((x) => [x.kind, x.minutes, x.claimable]).sort(), [['return', 20, 20], ['to_shift', 75, 60]]);

    assert.equal(Number(await rpc(U.office, 'bill_shift_travel', [a, false])), 1, '75 min capped to 60, return not billed');
    const c = await one(`select quantity, unit_price, description from public.shift_charges where shift_id = $1 and charge_kind = 'travel'`, [a]);
    assert.equal(Number(c.quantity), 1);
    assert.ok(Number(c.unit_price) > 0);
    assert.match(c.description, /60 min, MMM 4/);
    await rejects(rpc(U.office, 'bill_shift_travel', [a, true]), /already_billed/);
    await db.query(`delete from public.shift_charges where shift_id = $1`, [a]);
    assert.equal(Number(await rpc(U.office, 'bill_shift_travel', [a, true])), 1.33, 'with the return trip');
    // remote areas have no set limit
    await db.query(`update public.clients set mmm = 6 where id = $1`, [CL5]);
    assert.equal((await rpc(U.office, 'shift_travel', [a])).cap, null);
  });
});

describe('split shifts', () => {
  const CL5 = '20000000-0000-0000-0000-000000000005';
  const at = (day, hhmm) => one(`select ($1::date + $2::time) at time zone 'Australia/Sydney' t`, [day, hhmm]).then((r) => r.t.toISOString());
  const segs = (shift) => q(`select item_number, units::float u, bill_amount::float amt, ${local('seg_start', 'HH24:MI')} st from public.shift_segments where shift_id = $1 and client_id = $2 order by seg_start`, [shift, CL5]);

  before(async () => {
    await db.exec(`
      insert into public.support_families (family_key,label,default_worker_level) values ('therapy','Therapy','level_2') on conflict do nothing;
      insert into public.support_items (item_number,name,family_key,time_band,ratio,unit,is_sleepover,price_national) values
        ('TH1','Therapy session','therapy','weekday_day','1:1','Hour',false,190) on conflict do nothing;
      update public.clients set price_region = 'national', mmm = null where id = '${CL5}';
    `);
  });

  test('one client billed in parts, each with its own service; office only; parts cannot overlap or spill out', async () => {
    const day = '2036-09-02'; // a Tuesday
    const { shift_ids: [a] } = await create({ client_ids: [CL5], worker_ids: [CG.w2], date: day, support_family: 'community', blocks: [{ start_time: '09:00', end_time: '13:00' }] });
    assert.deepEqual((await segs(a)).map((s) => [s.item_number, s.u]), [['WD11', 4]]);

    const parts = [
      { start_time: await at(day, '09:00'), end_time: await at(day, '11:00'), support_family: 'community', label: 'Shopping' },
      { start_time: await at(day, '11:00'), end_time: await at(day, '13:00'), support_family: 'therapy' },
    ];
    await rejects(rpc(U.w2, 'set_client_splits', [a, CL5, JSON.stringify(parts)]), /forbidden/);
    await rejects(rpc(U.office, 'set_client_splits', [a, CL5, JSON.stringify([parts[0], { ...parts[1], start_time: await at(day, '10:30') }])]), /overlap/);
    await rejects(rpc(U.office, 'set_client_splits', [a, CL5, JSON.stringify([{ ...parts[1], end_time: await at(day, '14:00') }])]), /outside_shift/);
    await rejects(rpc(U.office, 'set_client_splits', [a, CL[0], JSON.stringify(parts)]), /not on this shift/);

    assert.equal(await rpc(U.office, 'set_client_splits', [a, CL5, JSON.stringify(parts)]), 2);
    assert.deepEqual((await segs(a)).map((s) => [s.item_number, s.u, s.amt]), [['WD11', 2, 120], ['TH1', 2, 380]]);
    // the worker on the shift can see the parts, others cannot
    assert.equal((await as(db, U.w2, async () => (await db.query(`select label from public.shift_splits where shift_id = $1 order by start_time`, [a])).rows))[0].label, 'Shopping');
    assert.equal((await as(db, U.w3, async () => (await db.query(`select 1 from public.shift_splits where shift_id = $1`, [a])).rows)).length, 0);

    // moving the shift moves the parts; shortening it trims them
    await rpc(U.office, 'reschedule_shift', [a, '10:00', '14:00', 'this', null]);
    assert.deepEqual((await segs(a)).map((s) => [s.item_number, s.st]), [['WD11', '10:00'], ['TH1', '12:00']]);
    await rpc(U.office, 'reschedule_shift', [a, '10:00', '13:00', 'this', null]);
    assert.deepEqual((await segs(a)).map((s) => [s.item_number, s.u]), [['WD11', 2], ['TH1', 1]]);

    // removing the split bills the whole shift again
    assert.equal(await rpc(U.office, 'set_client_splits', [a, CL5, '[]']), 0);
    assert.deepEqual((await segs(a)).map((s) => [s.item_number, s.u]), [['WD11', 3]]);
    assert.ok(await one(`select 1 from public.activity_log where shift_id = $1 and action = 'split_removed'`, [a]));
  });

  test('a fixed price guide item can bill a part, and approved shifts are locked', async () => {
    const day = '2036-09-03';
    const { shift_ids: [a] } = await create({ client_ids: [CL5], worker_ids: [CG.w2], date: day, support_family: 'community', blocks: [{ start_time: '09:00', end_time: '10:00' }] });
    await rpc(U.office, 'set_client_splits', [a, CL5, JSON.stringify([{ start_time: await at(day, '09:00'), end_time: await at(day, '09:30'), item_number: 'TH1' }])]);
    assert.deepEqual((await segs(a)).map((s) => [s.item_number, s.u]), [['TH1', 0.5]], 'only the parts are billed');
    await db.query(`update public.shifts set approved_at = now() where id = $1`, [a]);
    await rejects(rpc(U.office, 'set_client_splits', [a, CL5, '[]']), /shift_locked/);
  });
});

describe('teams and adverts', () => {
  const T1 = '40000000-0000-0000-0000-000000000001';
  const offers = (shift) => q(`select c.name, o.state, o.reply from public.shift_offers o join public.caregivers c on c.id = o.caregiver_id where o.shift_id = $1 order by c.name`, [shift]);
  const notes = (user, type) => q(`select title, message from public.notifications where user_id = $1 and type = $2 order by "timestamp"`, [user, type]);
  const mine = (user) => as(db, user, async () => (await db.query(`select public.my_adverts() r`)).rows[0].r);

  before(async () => {
    await as(db, U.office, () => db.query(`insert into public.staff_teams (id, name) values ($1, 'Weekend team')`, [T1]));
    await as(db, U.office, () => db.query(`insert into public.staff_team_members (team_id, caregiver_id) values ($1, $2), ($1, $3)`, [T1, CG.w1, CG.w2]));
  });

  test('advertise to a team and a person; replies reach the sender; filling the shift closes the rest', async () => {
    const { shift_ids: [a] } = await create({ client_ids: [CL[1]], worker_ids: [], date: '2036-10-07', support_family: 'community', blocks: [{ start_time: '09:00', end_time: '11:00' }] });
    await rejects(rpc(U.w1, 'advertise_shift', [a, [], [T1], 'Can anyone help?']), /forbidden/);
    await rejects(rpc(U.office, 'advertise_shift', [a, [], [T1], '  ']), /480 characters/);

    const sent = await rpc(U.office, 'advertise_shift', [a, [CG.w3], [T1], 'Tue 9-11am with Dev. Reply in the app.']);
    assert.deepEqual(sent, { sent: 3, busy: 0 });
    assert.deepEqual((await offers(a)).map((o) => o.state), ['offered', 'offered', 'offered']);
    assert.equal((await notes(U.w1, 'advert'))[0].message, 'Tue 9-11am with Dev. Reply in the app.');
    // the worker sees the advert, with client first names only
    const [ad] = await mine(U.w1);
    assert.equal(ad.clients, 'Dev');
    assert.equal(ad.state, 'offered');
    // team members can see their own membership only
    assert.equal((await as(db, U.w3, async () => (await db.query(`select 1 from public.staff_team_members`)).rows)).length, 0);

    assert.equal(await rpc(U.w1, 'answer_advert', [a, true, 'Happy to']), 'interested');
    assert.equal(await rpc(U.w3, 'answer_advert', [a, true, null]), 'interested');
    assert.equal(await rpc(U.w2, 'answer_advert', [a, false, null]), 'declined');
    const replies = await notes(U.office, 'advert_reply');
    assert.equal(replies.length, 2, 'a bare "no" does not notify');
    assert.match(replies[0].message, /"Happy to"/);
    assert.equal((await notes(U.admin, 'advert_reply')).length, 0, 'only the person who sent it hears back');

    // the office puts Wendy on the shift: her advert is accepted, the rest close, Wren is told
    await db.query(`insert into public.shift_workers (shift_id, caregiver_id, role) values ($1, $2, 'primary')`, [a, CG.w1]);
    assert.deepEqual((await offers(a)).map((o) => [o.name, o.state]), [['Walt Two', 'filled'], ['Wendy One', 'accepted'], ['Wren Three', 'filled']]);
    assert.equal((await notes(U.w3, 'advert')).at(-1).title, 'Shift filled');
    assert.equal((await notes(U.w2, 'advert')).at(-1).title, 'Shift available', 'people who said no are not told');
    assert.deepEqual(await mine(U.w3), []);
    await rejects(rpc(U.w3, 'answer_advert', [a, true, null]), /unavailable/);
    await rejects(rpc(U.office, 'advertise_shift', [a, [CG.w2], [], 'Again']), /all the staff it needs/);
  });

  test('first yes takes the shift when the organisation allows it; busy people are skipped; withdraw', async () => {
    await db.query(`update public.organisation set advert_auto_assign = true`);
    try {
      const { shift_ids: [a] } = await create({ client_ids: [CL[1]], worker_ids: [], date: '2036-10-08', support_family: 'community', blocks: [{ start_time: '09:00', end_time: '11:00' }] });
      const { shift_ids: [b] } = await create({ client_ids: [CL[2]], worker_ids: [], date: '2036-10-08', support_family: 'community', blocks: [{ start_time: '10:00', end_time: '12:00' }] });
      await rpc(U.office, 'advertise_shift', [a, [CG.w2, CG.w3], [], 'Wed morning']);
      assert.equal(await rpc(U.w2, 'answer_advert', [a, true, 'On my way']), 'assigned');
      assert.ok(await one(`select 1 from public.shift_workers where shift_id = $1 and caregiver_id = $2`, [a, CG.w2]));
      assert.equal((await notes(U.office, 'advert_reply')).at(-1).title, 'Walt Two took an advertised shift');
      assert.deepEqual((await offers(a)).map((o) => o.state), ['accepted', 'filled']);

      // Walt now works 9-11, so an advert for 10-12 skips him
      await rejects(rpc(U.office, 'advertise_shift', [b, [CG.w2], [], 'Wed 10-12']), /no_recipients/);
      assert.deepEqual(await rpc(U.office, 'advertise_shift', [b, [CG.w3], [T1], 'Wed 10-12']), { sent: 2, busy: 1 });
      assert.equal(await rpc(U.office, 'withdraw_advert', [b]), 2);
      assert.deepEqual(await mine(U.w1), []);
      await rejects(rpc(U.w1, 'answer_advert', [b, true, null]), /no longer open/);
    } finally {
      await db.query(`update public.organisation set advert_auto_assign = false`);
    }
  });

  test('shift types: built-in Sleepover cannot be archived; external IDs; office cannot make built-in types', async () => {
    const sl = await one(`select id, is_system, sleepover from public.shift_types where lower(name) = 'sleepover' and active`);
    assert.equal(sl.is_system, true);
    assert.equal(sl.sleepover, true);
    await rejects(as(db, U.office, () => db.query(`update public.shift_types set active = false where id = $1`, [sl.id])), /cannot be archived/);
    await rejects(as(db, U.office, () => db.query(`delete from public.shift_types where id = $1`, [sl.id])), /cannot be removed/);
    await as(db, U.office, () => db.query(`update public.shift_types set sleepover = false, is_system = false, external_id = 'SLP' where id = $1`, [sl.id]));
    assert.deepEqual({ ...(await one(`select is_system, sleepover, external_id from public.shift_types where id = $1`, [sl.id])) }, { is_system: true, sleepover: true, external_id: 'SLP' });
    await as(db, U.office, () => db.query(`insert into public.shift_types (name, is_system, external_id) values ('Active night', true, 'AN1')`));
    assert.equal((await one(`select is_system from public.shift_types where name = 'Active night'`)).is_system, false);
    await rejects(as(db, U.office, () => db.query(`insert into public.shift_types (name, external_id) values ('Other', 'an1')`)), /duplicate|unique/);
  });

  test('client types and job titles', async () => {
    await as(db, U.admin, () => db.query(`update public.organisation set client_types = '{SIL,"Day program"}', job_titles = '{"Registered Nurse"}'`));
    await as(db, U.office, () => db.query(`update public.caregivers set job_title = 'Registered Nurse' where id = $1`, [CG.w3]));
    assert.equal((await one(`select job_title from public.caregivers where id = $1`, [CG.w3])).job_title, 'Registered Nurse');
    await rejects(db.query(`update public.clients set client_type = '' where id = $1`, [CL[1]]), /check/);
  });
});

describe('draft rosters, copy roster, hand back, site display', () => {
  const MAPLE = '30000000-0000-0000-0000-000000000001';
  const KIOSK = '00000000-0000-0000-0000-0000000000c1';
  const sees = async (user, id) => (await as(db, user, () => db.query(`select id from public.shifts where id = $1`, [id]))).rows.length === 1;
  const notesFor = (user, shift) => q(`select title, message, type from public.notifications where user_id = $1 and data->>'shift_id' = $2 order by "timestamp"`, [user, shift]);
  const lastNote = async (user) => one(`select title, message, type, data from public.notifications where user_id = $1 order by "timestamp" desc, id desc limit 1`, [user]);
  const mk = async (p) => (await create({ support_family: 'community', ...p })).shift_ids;

  test('draft rostering: staff only see published shifts and get one summary when the roster goes out', async () => {
    await rejects(rpc(U.w1, 'set_draft_rostering', [true, null]), /forbidden/);
    assert.deepEqual(await rpc(U.office, 'set_draft_rostering', [true, null]), { on: true, unpublished: 0 });
    try {
      const [a] = await mk({ client_ids: [CL[0]], worker_ids: [CG.w1], date: '2036-11-03', blocks: [{ start_time: '09:00', end_time: '11:00' }] });
      assert.equal((await one(`select published from public.shifts where id = $1`, [a])).published, false);
      assert.equal(await sees(U.w1, a), false, 'a draft is hidden from the worker on it');
      assert.equal((await as(db, U.w1, () => db.query(`select 1 from public.shift_workers where shift_id = $1`, [a]))).rows.length, 0);
      assert.equal((await notesFor(U.w1, a)).length, 0, 'no message about a draft');
      assert.equal(await sees(U.office, a), true);

      assert.deepEqual(await rpc(U.office, 'publish_roster', [[a]]), { published: 1, staff: 1, unassigned: 0 });
      assert.equal(await sees(U.w1, a), true);
      assert.equal((await lastNote(U.w1)).title, 'New shift');

      const [b] = await mk({ client_ids: [CL[0]], worker_ids: [CG.w1], date: '2036-11-04', blocks: [{ start_time: '09:00', end_time: '11:00' }] });
      const [c] = await mk({ client_ids: [CL[1]], worker_ids: [CG.w1], date: '2036-11-06', blocks: [{ start_time: '09:00', end_time: '11:00' }] });
      const [d] = await mk({ client_ids: [CL[1]], worker_ids: [], date: '2036-11-07', blocks: [{ start_time: '09:00', end_time: '11:00' }] });
      assert.deepEqual(await rpc(U.office, 'publish_roster', [[b, c, d]]), { published: 3, staff: 1, unassigned: 1 });
      const sum = await lastNote(U.w1);
      assert.equal(sum.title, 'Your roster is out');
      assert.match(sum.message, /2 shifts from Tue 04 Nov to Thu 06 Nov/);

      // back to draft: the worker is told, without a link to the hidden shift
      assert.deepEqual(await rpc(U.office, 'unpublish_roster', [[b]]), { unpublished: 1, staff: 1 });
      assert.equal(await sees(U.w1, b), false);
      const told = await lastNote(U.w1);
      assert.equal(told.title, 'Shift taken back for changes');
      assert.equal(told.data.shift_id, undefined);

      // offering a draft to everyone publishes it
      const [e] = await mk({ client_ids: [CL[2]], worker_ids: [], date: '2036-11-08', blocks: [{ start_time: '09:00', end_time: '11:00' }] });
      await rpc(U.office, 'publish_shift', [e]);
      assert.equal((await one(`select published from public.shifts where id = $1`, [e])).published, true);
      assert.equal(await sees(U.w2, e), true, 'everyone can see an open shift');
    } finally {
      const off = await rpc(U.office, 'set_draft_rostering', [false, null]);
      assert.equal(off.on, false);
      assert.ok(off.published >= 1, 'turning it off publishes the drafts');
    }
    assert.equal((await one(`select count(*)::int n from public.shifts where not published and not deleted and end_time > now()`)).n, 0);
  });

  test('copy roster: dry run first, duplicates and recurring skipped, staff on leave left off, one summary', async () => {
    const [a] = await mk({ client_ids: [CL[0]], worker_ids: [CG.w1], date: '2036-12-01', blocks: [{ start_time: '09:00', end_time: '11:00' }] });
    const [b] = await mk({ client_ids: [CL[1]], worker_ids: [CG.w2], date: '2036-12-02', blocks: [{ start_time: '13:00', end_time: '15:00' }] });
    const [c] = await mk({ client_ids: [CL[2]], worker_ids: [CG.w3], date: '2036-12-03', blocks: [{ start_time: '10:00', end_time: '12:00' }] });
    await rpc(U.office, 'set_shift_details', [[c], { tasks: [{ label: 'Lunch', mandatory: true }] }]).catch(() =>
      db.query(`insert into public.shift_tasks (shift_id, label, mandatory) values ($1, 'Lunch', true)`, [c]));
    await mk({ client_ids: [CL[3]], worker_ids: [], date: '2036-12-04', blocks: [{ start_time: '10:00', end_time: '11:00' }], repeat: { freq: 'daily', until: '2036-12-05' } });
    await mk({ client_ids: [CL[0]], worker_ids: [], date: '2036-12-08', blocks: [{ start_time: '09:00', end_time: '11:00' }] }); // already there
    await db.query(`insert into public.time_off_requests (caregiver_id, start_date, end_date, status) values ($1, '2036-12-09', '2036-12-09', 'Approved')`, [CG.w2]);

    await rejects(rpc(U.w1, 'copy_roster', ['2036-12-01', '2036-12-07', '2036-12-08']), /forbidden/);
    await rejects(rpc(U.office, 'copy_roster', ['2036-12-01', '2036-12-07', '2036-12-05']), /overlap/);

    const before = (await one(`select count(*)::int n from public.shifts`)).n;
    const dry = await rpc(U.office, 'copy_roster', ['2036-12-01', '2036-12-07', '2036-12-08', true, true]);
    assert.equal(dry.created, 2);
    assert.equal(dry.duplicates, 1);
    assert.equal(dry.recurring, 2);
    assert.deepEqual(dry.dropped.map((x) => [x.staff, x.reason, x.date]), [['Walt Two', 'leave', '2036-12-09']]);
    assert.equal((await one(`select count(*)::int n from public.shifts`)).n, before, 'a dry run changes nothing');

    const w3Before = (await q(`select 1 from public.notifications where user_id = $1`, [U.w3])).length;
    const run = await rpc(U.office, 'copy_roster', ['2036-12-01', '2036-12-07', '2036-12-08']);
    assert.equal(run.created, 2);
    assert.equal(run.shift_ids.length, 2);
    const copies = await q(`select s.id, s.client_id, to_char(s.start_time at time zone 'Australia/Sydney', 'YYYY-MM-DD HH24:MI') st,
                                   (select array_agg(caregiver_id) from public.shift_workers w where w.shift_id = s.id) ws,
                                   (select count(*)::int from public.shift_tasks t where t.shift_id = s.id) tasks
                              from public.shifts s where s.id = any ($1) order by s.start_time`, [run.shift_ids]);
    assert.deepEqual(copies.map((x) => [x.st, x.ws, x.tasks]), [['2036-12-09 13:00', null, 0], ['2036-12-10 10:00', [CG.w3], 1]]);
    assert.equal((await q(`select 1 from public.notifications where user_id = $1`, [U.w3])).length, w3Before + 1, 'one message, not one per shift');
    assert.ok(a && b);
  });

  test('hand back: off by default, needs a reason, respects the cut-off and locks, can go to the job board', async () => {
    const [a] = await mk({ client_ids: [CL[1]], worker_ids: [CG.w1], date: '2036-12-20', blocks: [{ start_time: '09:00', end_time: '11:00' }] });
    await rejects(rpc(U.w1, 'hand_back_shift', [a, 'Sick']), /not_allowed/);
    await db.query(`update public.organisation set handback_enabled = true, handback_hours = 48, handback_to_board = true`);
    try {
      await db.query(`insert into public.client_caregivers (client_id, caregiver_id) values ($1, $2) on conflict do nothing`, [CL[1], CG.w2]);
      await rejects(rpc(U.w2, 'hand_back_shift', [a, 'Not mine']), /not_assigned/);
      await rejects(rpc(U.w1, 'hand_back_shift', [a, ' ']), /reason_required/);
      assert.deepEqual(await rpc(U.w1, 'hand_back_shift', [a, 'Family emergency']), { board: true, told: 1 });
      const s = await one(`select caregiver_id, shift_publish_state from public.shifts where id = $1`, [a]);
      assert.deepEqual({ ...s }, { caregiver_id: null, shift_publish_state: 'offered' });
      const office = (await notesFor(U.office, a)).at(-1);
      assert.equal(office.type, 'handback');
      assert.match(office.message, /Wendy One can't do .*: Family emergency\. It's on the job board and 1 of the client's regular staff were told\./);
      assert.equal((await notesFor(U.w2, a)).at(-1).title, 'Shift up for grabs');
      assert.equal((await one(`select reason from public.activity_log where shift_id = $1 and action = 'shift_handed_back'`, [a])).reason, 'Family emergency');
      // the regular team member can take it
      await rpc(U.w2, 'accept_offered_shift', [a]);

      const [b] = await mk({ client_ids: [CL[1]], worker_ids: [CG.w1], date: '2036-12-21', blocks: [{ start_time: '09:00', end_time: '11:00' }] });
      await db.query(`update public.shifts set allow_handback = false where id = $1`, [b]);
      await rejects(rpc(U.w1, 'hand_back_shift', [b, 'Busy']), /locked/);

      const soon = (await one(`insert into public.shifts (client_id, start_time, end_time) values ($1, now() + interval '3 hours', now() + interval '5 hours') returning id`, [CL[2]])).id;
      await db.query(`insert into public.shift_workers (shift_id, caregiver_id, role) values ($1, $2, 'primary')`, [soon, CG.w3]);
      await rejects(rpc(U.w3, 'hand_back_shift', [soon, 'Car broke down']), /too_late: .*48 hours/);
    } finally {
      await db.query(`update public.organisation set handback_enabled = false, handback_to_board = false`);
    }
  });

  test('site display: read-only roster for its sites, signed notes, incidents alert the office', async () => {
    await db.query(`insert into auth.users (id, email) values ($1, 'kiosk@x.test')`, [KIOSK]);
    await db.query(`insert into public.profiles (id, email, first_name, last_name, role) values ($1, 'kiosk@x.test', 'Maple', 'Display', 'kiosk')`, [KIOSK]);
    await as(db, U.office, () => db.query(`insert into public.kiosk_sites (profile_id, site_id) values ($1, $2)`, [KIOSK, MAPLE]));
    const [here] = await mk({ client_ids: [CL[0]], worker_ids: [CG.w1], site_id: MAPLE, date: '2036-12-15', blocks: [{ start_time: '07:00', end_time: '15:00' }] });
    const [away] = await mk({ client_ids: [CL[1]], worker_ids: [CG.w2], date: '2036-12-15', blocks: [{ start_time: '07:00', end_time: '15:00' }] });

    await rejects(rpc(U.office, 'kiosk_board', ['2036-12-15', '2036-12-15']), /forbidden/);
    const board = await rpc(KIOSK, 'kiosk_board', ['2036-12-15', '2036-12-15']);
    assert.deepEqual(board.sites.map((s) => s.name), ['Maple House']);
    assert.deepEqual(board.shifts.map((s) => s.id), [here]);
    assert.deepEqual(board.shifts[0].clients.map((c) => c.name), ['Cara C.']);
    assert.deepEqual(board.shifts[0].staff.map((c) => c.name), ['Wendy O.']);
    assert.equal(board.display, 'Maple Display');
    assert.equal((await as(db, KIOSK, () => db.query(`select 1 from public.shifts`))).rows.length, 0, 'no direct table access');
    assert.equal((await as(db, KIOSK, () => db.query(`select 1 from public.clients`))).rows.length, 0);

    await rejects(rpc(KIOSK, 'kiosk_add_note', [here, 'incident', ' ', 'Fell in the garden']), /add your name/);
    await rejects(rpc(KIOSK, 'kiosk_add_note', [away, 'progress', 'Sam', 'Hello']), /not_found/);
    await rpc(KIOSK, 'kiosk_add_note', [here, 'progress', 'Sam K', 'Good morning, ate breakfast']);
    await rpc(KIOSK, 'kiosk_add_note', [here, 'incident', 'Sam K', 'Cara slipped in the garden, no injury']);
    const ns = await rpc(KIOSK, 'kiosk_notes', [here]);
    assert.deepEqual(ns.map((n) => [n.kind, n.author]), [['incident', 'Sam K'], ['progress', 'Sam K']]);
    const alert = (await notesFor(U.office, here)).at(-1);
    assert.equal(alert.type, 'kiosk_alert');
    assert.equal(alert.title, 'Incident reported at Maple House');
    assert.equal((await rpc(KIOSK, 'kiosk_board', ['2036-12-15', '2036-12-15'])).shifts[0].notes, 2);
    await rejects(rpc(U.w1, 'kiosk_notes', [here]), /forbidden/);
  });
});

describe('shared living, suggestions, overtime and bonuses, company vehicles', () => {
  const MAPLE = '30000000-0000-0000-0000-000000000001';
  const KIOSK = '00000000-0000-0000-0000-0000000000c1';
  const DAY = [
    { start: '06:00', end: '08:00', label: 'Morning', staff: 1, support_family: 'community' },
    { start: '08:00', end: '18:00', label: 'Day', staff: 2, support_family: 'community' },
    { start: '18:00', end: '22:00', label: 'Evening', staff: 1, support_family: 'community' },
    { start: '22:00', end: '06:00', label: 'Sleepover', staff: 1, sleepover: true, item_number: 'SLP1' },
  ];
  const plan = (extra = {}) => rpc(U.office, 'plan_house_roster', [{
    site_id: MAPLE, client_ids: [CL[0], CL[1]], from: '2037-02-02', to: '2037-02-03', blocks: DAY, ...extra }]);

  test('house planner: billing shifts per resident, care cover per block, safe to re-run', async () => {
    await rejects(rpc(U.w1, 'plan_house_roster', [{}]), /forbidden/);
    await rejects(plan({ blocks: [DAY[0], DAY[2]] }), /block 2 should start at 08:00/);
    await rejects(plan({ blocks: [{ ...DAY[0], support_family: null }] }), /needs a support item or family/);
    await rejects(plan({ blocks: [...DAY, { start: '06:00', end: '07:00', staff: 1, support_family: 'community' }] }), /more than 24 hours/);

    const dry = await plan({ dry_run: true });
    assert.deepEqual({ ...dry, shift_ids: undefined }, { days: 2, billing: 4, cover: 8, duplicates: 0, staff_hours: 68, billed_hours: 96, shift_ids: undefined, dry_run: true });
    assert.equal(dry.shift_ids.length, 0);

    const run = await plan();
    assert.equal(run.shift_ids.length, 12);
    const again = await plan();
    assert.deepEqual([again.billing, again.cover, again.duplicates], [0, 0, 12], 'running it again changes nothing');

    const bill = await one(`select id, required_workers, pricing_warning, ${local('start_time')} st, ${local('end_time')} en
                              from public.shifts where client_id = $1 and billing = 'billing' and id = any ($2) order by start_time limit 1`, [CL[0], run.shift_ids]);
    assert.deepEqual([bill.required_workers, bill.pricing_warning, bill.st, bill.en], [0, null, '2037-02-02 06:00', '2037-02-03 06:00']);
    const segs = await q(`select item_number, units::float u from public.shift_segments where shift_id = $1 order by seg_start`, [bill.id]);
    assert.deepEqual(segs.at(-1), { item_number: 'SLP1', u: 1 }, 'a sleepover sold "each" bills one unit, not 8 hours');
    assert.equal(segs.filter((s) => s.item_number === 'WD11').length >= 1, true);

    const cover = await q(`select id, required_workers, (select count(*)::int from public.shift_clients c where c.shift_id = s.id) n,
                                  (select count(*)::int from public.shift_segments g where g.shift_id = s.id) segs
                             from public.shifts s where billing = 'cover' and id = any ($1) order by start_time`, [run.shift_ids]);
    assert.deepEqual(cover.slice(0, 4).map((c) => [c.required_workers, c.n, c.segs]), [[1, 2, 0], [2, 2, 0], [1, 2, 0], [1, 2, 0]], 'cover is for everyone and never billed');

    // nobody works a billing shift
    await rejects(rpc(U.office, 'add_shift_worker', [bill.id, CG.w1]), /billing_only/);
    await rejects(rpc(U.office, 'publish_shift', [bill.id]), /billing_only/);
    assert.equal((await as(db, U.office, () => db.query(`select * from public.suggest_staff($1, 5)`, [bill.id]))).rows.length, 0);
    await rpc(U.office, 'add_shift_worker', [cover[0].id, CG.w1]);
    await rejects(rpc(U.office, 'set_billing_mode', [[cover[0].id], 'billing']), /take the staff off first/);

    // house check: billed 2 x 24 h, 2 of 34 staff hours filled, the rest of the day has nobody
    const [d1] = await rpc(U.office, 'house_check', [MAPLE, '2037-02-02', '2037-02-02']);
    assert.deepEqual([d1.billed_hours, d1.residents, d1.cover_needed, d1.cover_filled, d1.open_shifts, d1.uncovered], [48, 2, 34, 2, 3, 1320]);

    // the site display shows the people on site, not the paperwork
    const board = await rpc(KIOSK, 'kiosk_board', ['2037-02-02', '2037-02-02']);
    assert.equal(board.shifts.length, 4);

    // copying keeps the billing mode and the parts
    const cp = await rpc(U.office, 'copy_roster', ['2037-02-02', '2037-02-02', '2037-02-09', false, false, [CL[1]], null]);
    const copied = await q(`select billing, (select count(*)::int from public.shift_splits p where p.shift_id = s.id) parts
                              from public.shifts s where id = any ($1) order by billing`, [cp.shift_ids]);
    assert.deepEqual(copied.map((c) => [c.billing, c.parts]), [['billing', 4], ['cover', 0], ['cover', 0], ['cover', 0], ['cover', 0]]);

    // back to a normal shift: it needs a person again
    await rpc(U.office, 'set_billing_mode', [[bill.id], 'standard']);
    assert.equal((await one(`select required_workers from public.shifts where id = $1`, [bill.id])).required_workers, 1);

    // finished billing shifts complete on their own, ready to approve
    const past = (await one(`insert into public.shifts (client_id, start_time, end_time, billing) values ($1, now() - interval '30 hours', now() - interval '6 hours', 'billing') returning id`, [CL[2]])).id;
    await db.query(`select public.sync_shift_statuses()`);
    assert.equal((await one(`select status from public.shifts where id = $1`, [past])).status, 'Completed');
    await rpc(U.office, 'approve_shift', [past, false]);
  });

  test('suggestions for a new shift respect leave, clashes and weekly hour limits', async () => {
    const at = (t) => `2037-03-02 ${t}+11`;
    await rejects(as(db, U.w1, () => db.query(`select * from public.suggest_staff_for($1, $2)`, [at('10:00'), at('12:00')])), /forbidden/);
    const names = async (extra = []) => (await as(db, U.office, () => db.query(
      `select name, reasons from public.suggest_staff_for($1, $2, $3, false, null, $4, 20)`, [at('10:00'), at('12:00'), [CL[3]], extra]))).rows
      .filter((r) => ['Walt Two', 'Wendy One', 'Wren Three'].includes(r.name));
    assert.deepEqual((await names()).map((r) => r.name), ['Walt Two', 'Wendy One', 'Wren Three']);

    await mk2({ client_ids: [CL[3]], worker_ids: [CG.w1], date: '2037-03-02', blocks: [{ start_time: '11:00', end_time: '13:00' }] });
    await mk2({ client_ids: [CL[3]], worker_ids: [CG.w2], date: '2037-03-03', blocks: [{ start_time: '09:00', end_time: '10:00' }] });
    await db.query(`update public.caregivers set max_weekly_hours = 2 where id = $1`, [CG.w2]);
    try {
      const r = await names();
      assert.deepEqual(r.map((x) => x.name), ['Wren Three'], 'Wendy is busy; Walt would go over his 2 hours');
      await db.query(`update public.caregivers set max_weekly_hours = 3 where id = $1`, [CG.w2]);
      const w = (await names()).find((x) => x.name === 'Walt Two');
      assert.ok(w.reasons.includes('1.0 of 3.0 h this week'));
      assert.deepEqual((await names([CG.w2])).map((x) => x.name), ['Wren Three'], 'people already chosen are left out');
    } finally {
      await db.query(`update public.caregivers set max_weekly_hours = null where id = $1`, [CG.w2]);
    }
  });

  test('bonus is paid to each person; overtime adds the premium; both lock with approval', async () => {
    const [a] = await mk2({ client_ids: [CL[2]], worker_ids: [CG.w3], date: '2037-03-04', blocks: [{ start_time: '09:00', end_time: '11:00' }] });
    await db.query(`update public.shifts set bonus_amount = 50 where id = $1`, [a]);
    await rejects(rpc(U.w3, 'set_worker_overtime', [a, CG.w3, true]), /forbidden/);
    await rejects(rpc(U.office, 'set_worker_overtime', [a, CG.w1, true]), /not_found/);
    await rpc(U.office, 'set_worker_overtime', [a, CG.w3, true]);
    assert.equal(Number(await rpc(U.office, 'compute_worker_pay', [a, CG.w3, 2])), 170, '2 h x $40 x 1.5 + $50 bonus');
    await rpc(U.office, 'set_worker_overtime', [a, CG.w3, false]);
    assert.equal(Number(await rpc(U.office, 'compute_worker_pay', [a, CG.w3, 2])), 130);
    await rpc(U.office, 'set_worker_overtime', [a, CG.w3, true]);
    await rpc(U.office, 'approve_shift', [a, true]);
    assert.equal(Number((await one(`select pay_amount from public.shift_workers where shift_id = $1`, [a])).pay_amount), 170);
    await rejects(rpc(U.office, 'set_worker_overtime', [a, CG.w3, false]), /shift_locked/);
    assert.equal((await one(`select count(*)::int n from public.activity_log where shift_id = $1 and action like 'overtime_%'`, [a])).n, 3);
  });

  test('company vehicles, per-km pay back, odometer rule, corrections and the travel review', async () => {
    const [a] = await mk2({ client_ids: [CL[2]], worker_ids: [CG.w1], date: '2037-04-07', blocks: [{ start_time: '09:00', end_time: '11:00' }] });
    const car = (await as(db, U.office, () => db.query(`insert into public.vehicles (rego, description, rego_expiry) values ('xyz789', 'Van', '2038-01-01') returning id`))).rows[0].id;
    const old = (await as(db, U.office, () => db.query(`insert into public.vehicles (rego, rego_expiry) values ('OLD111', '2037-01-01') returning id`))).rows[0].id;
    await rejects(as(db, U.w1, () => db.query(`insert into public.vehicles (rego) values ('MINE1')`)), /row-level security/);
    assert.equal((await as(db, U.w1, () => db.query(`select rego from public.vehicles where id = $1`, [car]))).rows.length, 1, 'staff can pick fleet vehicles');
    await rejects(as(db, U.w1, () => db.query(`insert into public.mileage (caregiver_id, distance, date) values ($1, 999, '2037-04-07')`, [CG.w1])), /row-level security/);

    const own = await rpc(U.w1, 'log_trip', [a, 'to_shift', 10, null, null, null, null, 20, null]);
    const van = await rpc(U.w1, 'log_trip', [a, 'in_shift', 15, null, 'Shopping', null, null, null, car]);
    await rejects(rpc(U.w1, 'log_trip', [a, 'in_shift', 5, null, null, null, null, null, old]), /vehicle_unregistered: OLD111/);
    const trips = await q(`select id, vehicle_type, reimburse_amount::float r from public.mileage where id = any ($1) order by distance`, [[own, van]]);
    assert.deepEqual(trips.map((t) => [t.vehicle_type, t.r]), [['Own car', 8.8], ['Company: XYZ789', 0]]);

    await db.query(`update public.organisation set trip_odometer_required = true`);
    try {
      await rejects(rpc(U.w1, 'log_trip', [a, 'return', 10, null, null, null, null, 20, null]), /odometer_required/);
      await rpc(U.w1, 'log_trip', [a, 'return', null, null, null, 1000, 1012, 20, null]);
    } finally {
      await db.query(`update public.organisation set trip_odometer_required = false`);
    }

    await rejects(rpc(U.w1, 'correct_trip', [own, 12, 'Map says 12']), /forbidden/);
    await rejects(rpc(U.office, 'correct_trip', [own, 12, ' ']), /reason_required/);
    await rpc(U.office, 'correct_trip', [own, 12, 'Map says 12']);
    const fixed = await one(`select distance::float d, corrected_from::float f, reimburse_amount::float r from public.mileage where id = $1`, [own]);
    assert.deepEqual({ ...fixed }, { d: 12, f: 10, r: 10.56 });

    const review = await rpc(U.office, 'travel_review', ['2037-04-07', '2037-04-07']);
    assert.equal(review.length, 3);
    assert.deepEqual(review.find((t) => t.id === own).flags, ['corrected']);
    assert.equal(review.find((t) => t.id === van).company, true);
    await rejects(rpc(U.w1, 'travel_review', ['2037-04-07', '2037-04-07']), /forbidden/);

    // paid back with the timesheet once the shift is approved
    await rpc(U.office, 'approve_shift', [a, true]);
    await db.query(`select public.ensure_pay_periods('2037-03-30', '2037-04-30')`);
    const pp = (await one(`select id from public.pay_periods where '2037-04-07' between period_start and period_end`)).id;
    await rpc(U.office, 'ensure_timesheets', [pp]);
    const tt = await one(`select travel_km::float km, travel_pay::float pay, total_gross::float gross, gross_pay_segments::float g
                            from public.timesheet_totals where caregiver_id = $1 and pay_period_id = $2`, [CG.w1, pp]);
    assert.deepEqual([tt.km, tt.pay], [39, 21.12], 'own-car km only are paid: 12 + 12 at $0.88');
    assert.equal(tt.gross, Math.round((tt.g + tt.pay) * 100) / 100);
  });
});

async function mk2(p) { return (await rpc(U.office, 'create_shifts', [{ support_family: 'community', ...p }])).shift_ids; }

describe('activity log, shift templates, sleepover auto clock-over', () => {
  test('every change to people and settings is logged with who and what; nobody can rewrite the log', async () => {
    await as(db, U.office, () => db.query(`update public.clients set phone = '0400 000 111' where id = $1`, [CL[2]]));
    const row = await one(`select action, user_id, entity_id, meta from public.activity_log where entity = 'client' order by id desc limit 1`);
    assert.equal(row.action, 'client_updated');
    assert.equal(row.user_id, U.office);
    assert.equal(row.entity_id, CL[2]);
    assert.equal(row.meta.label, 'Eli Client');
    assert.deepEqual(Object.keys(row.meta.changes), ['phone']);
    assert.equal(row.meta.changes.phone[1], '0400 000 111');

    const before = (await one(`select count(*)::int n from public.activity_log`)).n;
    await db.query(`update public.caregivers set availability = 'On Shift' where id = $1`, [CG.w3]);
    await db.query(`update public.caregivers set availability = 'Available' where id = $1`, [CG.w3]);
    await as(db, U.office, () => db.query(`update public.clients set phone = phone where id = $1`, [CL[2]]));
    assert.equal((await one(`select count(*)::int n from public.activity_log`)).n, before, 'routine status flips and no-op saves are not logged');

    await as(db, U.admin, () => db.query(`update public.shift_types set colour = '#123456' where id = (select id from public.shift_types order by sort limit 1)`));
    assert.ok(await one(`select 1 from public.activity_log where entity = 'shift_type' and action = 'shift_type_updated' and user_id = $1`, [U.admin]));

    const rows = (await as(db, U.office, () => db.query(`select * from public.activity_feed(p_entity => 'client', p_entity_id => $1)`, [CL[2]]))).rows;
    assert.equal(rows[0].user_name, 'Olly Office');
    assert.equal(rows[0].label, 'Eli Client');
    const found = (await as(db, U.office, () => db.query(`select * from public.activity_feed(p_search => '0400 000 111')`))).rows;
    assert.ok(found.length >= 1, 'search looks inside the changes');
    await rejects(as(db, U.w1, () => db.query(`select * from public.activity_feed()`)), /forbidden/);
    assert.equal((await as(db, U.w1, () => db.query(`select id from public.activity_log`))).rows.length, 0, 'staff cannot read the log');

    // tamper-proof
    const del = await as(db, U.admin, () => db.query(`delete from public.activity_log where entity = 'client'`));
    assert.equal(del.affectedRows ?? 0, 0);
    const upd = await as(db, U.admin, () => db.query(`update public.activity_log set action = 'x' where entity = 'client'`));
    assert.equal(upd.affectedRows ?? 0, 0);
    await rejects(as(db, U.office, () => db.query(`insert into public.activity_log (action, entity, user_id) values ('client_deleted', 'client', $1)`, [U.office])), /row-level security/);
    await rejects(as(db, U.office, () => db.query(`insert into public.activity_log (action, user_id) values ('sms_sent', $1)`, [U.admin])), /row-level security/);
    await as(db, U.office, () => db.query(`insert into public.activity_log (action, user_id) values ('sms_sent', $1)`, [U.office]));
  });

  test('shift templates: office only, unique names, usage counted', async () => {
    const body = { billing: 'standard', client_ids: [CL[0]], worker_ids: [CG.w1], blocks: [{ start_time: '09:00', end_time: '13:00' }] };
    const t = (await as(db, U.office, () => db.query(`insert into public.shift_templates (name, description, body) values ('Cara weekday morning', 'Community access', $1) returning id, created_by`, [JSON.stringify(body)]))).rows[0];
    assert.equal(t.created_by, U.office);
    await rejects(as(db, U.office, () => db.query(`insert into public.shift_templates (name, body) values (' cara WEEKDAY morning', '{}')`)), /shift_templates_name_uq|duplicate/);
    await rejects(as(db, U.office, () => db.query(`insert into public.shift_templates (name, body) values ('Bad', '[]')`)), /check/);
    await rejects(as(db, U.w1, () => db.query(`insert into public.shift_templates (name, body) values ('Mine', '{}')`)), /row-level security/);
    assert.equal((await as(db, U.w1, () => db.query(`select id from public.shift_templates`))).rows.length, 0);
    await rpc(U.office, 'use_shift_template', [t.id]);
    await rpc(U.office, 'use_shift_template', [t.id]);
    await rejects(rpc(U.w1, 'use_shift_template', [t.id]), /forbidden/);
    assert.equal((await one(`select use_count from public.shift_templates where id = $1`, [t.id])).use_count, 2);
    assert.equal((await one(`select count(*)::int n from public.activity_log where entity = 'shift_template' and entity_id = $1`, [t.id])).n, 1, 'using a template is not an edit');
  });

  test('a block can start the next day: evening, sleepover and the morning after in one go', async () => {
    const ids = await mk2({ client_ids: [CL[2]], worker_ids: [CG.w2], date: '2037-05-04', blocks: [
      { start_time: '17:00', end_time: '22:00' },
      { start_time: '22:00', end_time: '06:00', is_sleepover: true, item_number: 'SLP1' },
      { start_time: '06:00', end_time: '09:00', next_day: true },
    ] });
    const rows = await q(`select ${local('start_time')} st, ${local('end_time')} en, is_sleepover from public.shifts where id = any ($1) order by start_time`, [ids]);
    assert.deepEqual(rows.map((r) => [r.st, r.en, r.is_sleepover]), [
      ['2037-05-04 17:00', '2037-05-04 22:00', false],
      ['2037-05-04 22:00', '2037-05-05 06:00', true],
      ['2037-05-05 06:00', '2037-05-05 09:00', false],
    ]);
  });

  test('auto clock-over: off by default; hands over through the sleepover; the final morning stays manual', async () => {
    const T = (await one('select now()::text t')).t;
    const ids = await mk2({ client_ids: [CL[2]], worker_ids: [CG.w2], date: '2037-06-01', blocks: [
      { start_time: '17:00', end_time: '22:00' },
      { start_time: '22:00', end_time: '06:00', is_sleepover: true, item_number: 'SLP1' },
      { start_time: '06:00', end_time: '09:00', next_day: true },
    ] });
    const [a, b, c] = (await q(`select id from public.shifts where id = any ($1) order by start_time`, [ids])).map((r) => r.id);
    // move the chain so it is happening now: evening and sleepover have finished, the morning is under way
    await db.query(`update public.shifts set start_time = $2::timestamptz - interval '10 hours', end_time = $2::timestamptz - interval '5 hours' where id = $1`, [a, T]);
    await db.query(`update public.shifts set start_time = $2::timestamptz - interval '5 hours', end_time = $2::timestamptz - interval '1 hour' where id = $1`, [b, T]);
    await db.query(`update public.shifts set start_time = $2::timestamptz - interval '1 hour', end_time = $2::timestamptz + interval '2 hours' where id = $1`, [c, T]);
    await db.query(`update public.shift_workers set clock_in_time = $2::timestamptz - interval '10 hours' where shift_id = $1`, [a, T]);

    assert.equal((await rpc(U.office, 'run_shift_clock')).changeovers, 0);
    assert.equal((await one(`select clock_out_time from public.shift_workers where shift_id = $1`, [a])).clock_out_time, null, 'nothing happens while the setting is off');

    await db.query(`update public.organisation set auto_clock_sleepover = true`);
    try {
      const res = await rpc(U.w1, 'run_shift_clock');
      assert.equal(res.changeovers, 2);
      const w = await q(`select s.id, w.clock_in_time = s.start_time ins, w.clock_out_time = s.end_time outs, w.clock_out_time is null open,
                                w.auto_clock_in ai, w.auto_clock_out ao, s.status
                           from public.shift_workers w join public.shifts s on s.id = w.shift_id where s.id = any ($1) order by s.start_time`, [[a, b, c]]);
      assert.deepEqual(w.map((x) => [x.ai, x.ao, x.open, x.status]), [
        [false, true, false, 'Completed'],
        [true, true, false, 'Completed'],
        [true, false, true, 'In Progress'],
      ]);
      assert.equal(w[0].outs && w[1].ins && w[1].outs && w[2].ins, true, 'changeovers use the rostered times');
      assert.equal((await one(`select current_shift_id from public.caregivers where id = $1`, [CG.w2])).current_shift_id, c);
      assert.equal((await one(`select count(*)::int n from public.activity_log where shift_id = any ($1) and action like 'auto_clock_%'`, [[a, b, c]])).n, 4);
      // the morning shift is never closed automatically, even long after it ends
      await db.query(`update public.shifts set end_time = $2::timestamptz - interval '30 minutes' where id = $1`, [c, T]);
      await rpc(U.office, 'run_shift_clock');
      assert.equal((await one(`select clock_out_time from public.shift_workers where shift_id = $1`, [c])).clock_out_time, null);

      // two shifts: the sleepover is finished at its rostered end if the worker forgets, and they are told
      const ids2 = await mk2({ client_ids: [CL[1]], worker_ids: [CG.w3], date: '2037-06-03', blocks: [
        { start_time: '17:00', end_time: '22:00' },
        { start_time: '22:00', end_time: '06:00', is_sleepover: true, item_number: 'SLP1' },
      ] });
      const [d, e] = (await q(`select id from public.shifts where id = any ($1) order by start_time`, [ids2])).map((r) => r.id);
      await db.query(`update public.shifts set start_time = $2::timestamptz - interval '14 hours', end_time = $2::timestamptz - interval '9 hours' where id = $1`, [d, T]);
      await db.query(`update public.shifts set start_time = $2::timestamptz - interval '9 hours', end_time = $2::timestamptz - interval '20 minutes' where id = $1`, [e, T]);
      await db.query(`update public.shift_workers set clock_in_time = $2::timestamptz - interval '14 hours' where shift_id = $1`, [d, T]);
      await db.query(`delete from public.notifications where user_id = $1`, [U.w3]);
      await rpc(U.office, 'run_shift_clock');
      const fin = await one(`select w.auto_clock_out, w.clock_out_time = s.end_time at_end, s.status from public.shift_workers w join public.shifts s on s.id = w.shift_id where s.id = $1`, [e]);
      assert.deepEqual({ ...fin }, { auto_clock_out: true, at_end: true, status: 'Completed' });
      assert.equal((await one(`select title from public.notifications where user_id = $1 order by timestamp desc limit 1`, [U.w3])).title, 'Your sleepover has ended');

      // a worker who clocked out themselves is left alone
      const ids3 = await mk2({ client_ids: [CL[0]], worker_ids: [CG.w1], date: '2037-06-05', blocks: [
        { start_time: '17:00', end_time: '22:00' }, { start_time: '22:00', end_time: '06:00', is_sleepover: true, item_number: 'SLP1' },
      ] });
      const [f, g] = (await q(`select id from public.shifts where id = any ($1) order by start_time`, [ids3])).map((r) => r.id);
      await db.query(`update public.shifts set start_time = $2::timestamptz - interval '8 hours', end_time = $2::timestamptz - interval '3 hours' where id = $1`, [f, T]);
      await db.query(`update public.shifts set start_time = $2::timestamptz - interval '3 hours', end_time = $2::timestamptz + interval '5 hours' where id = $1`, [g, T]);
      await db.query(`update public.shift_workers set clock_in_time = $2::timestamptz - interval '8 hours', clock_out_time = $2::timestamptz - interval '3 hours 10 minutes' where shift_id = $1`, [f, T]);
      await rpc(U.office, 'run_shift_clock');
      assert.equal((await one(`select clock_in_time from public.shift_workers where shift_id = $1`, [g])).clock_in_time, null);
    } finally {
      await db.query(`update public.organisation set auto_clock_sleepover = false`);
    }
  });
});

describe('overlaps, office shifts, costing, bulk edit, awake time, rotations', () => {
  const ids = async (p) => (await rpc(U.office, 'create_shifts', [{ support_family: 'community', ...p }])).shift_ids;
  const workersOf = async (shiftIds) => (await q(`select s.date::text d, coalesce(string_agg(c.name, ',' order by c.name), '') w
      from public.shifts s left join public.shift_workers sw on sw.shift_id = s.id left join public.caregivers c on c.id = sw.caregiver_id
     where s.id = any ($1) group by s.id, s.date order by s.date`, [shiftIds])).map((r) => r.w);

  test('double booking is blocked by default, allowed by the setting, and always listed', async () => {
    const [a] = await ids({ client_ids: [CL[0]], worker_ids: [CG.w1], date: '2038-03-01', blocks: [{ start_time: '09:00', end_time: '11:00' }] });
    await rejects(ids({ client_ids: [CL[1]], worker_ids: [CG.w1], date: '2038-03-01', blocks: [{ start_time: '10:00', end_time: '12:00' }] }), /worker_clash/);
    await db.query(`update public.organisation set allow_staff_overlap = true`);
    try {
      const [b] = await ids({ client_ids: [CL[1]], worker_ids: [CG.w1], date: '2038-03-01', blocks: [{ start_time: '10:00', end_time: '12:00' }] });
      const list = await as(db, U.office, async () => (await db.query(`select * from public.shift_overlaps('2038-03-01', '2038-03-01')`)).rows);
      assert.deepEqual(list.map((r) => [r.shift_id === a ? 'a' : 'b', r.other_id === a ? 'a' : 'b', r.other_label]).sort(),
        [['a', 'b', 'Dev Client'], ['b', 'a', 'Cara Client']]);
      await rejects(as(db, U.w1, () => db.query(`select * from public.shift_overlaps('2038-03-01', '2038-03-01')`)), /forbidden/);
      // suggestions still skip someone who is already booked
      const sugg = await as(db, U.office, async () => (await db.query(`select caregiver_id from public.suggest_staff_for($1::timestamptz, $2::timestamptz)`,
        ['2038-03-01T10:30:00+11:00', '2038-03-01T11:30:00+11:00'])).rows.map((r) => r.caregiver_id));
      assert.equal(sugg.includes(CG.w1), false);
    } finally {
      await db.query(`update public.organisation set allow_staff_overlap = false`);
    }
  });

  test('office shifts: no client, never billed, never overlap client work, clock themselves', async () => {
    const [o] = await ids({ kind: 'office', support_family: null, worker_ids: [CG.w2], date: '2038-03-08', blocks: [{ start_time: '13:00', end_time: '15:00' }], notes: 'Training' });
    const row = await one(`select kind, client_id, billing, (select count(*)::int from public.shift_clients where shift_id = $1) c,
      (select count(*)::int from public.shift_segments where shift_id = $1) g from public.shifts where id = $1`, [o]);
    assert.deepEqual({ ...row }, { kind: 'office', client_id: null, billing: 'standard', c: 0, g: 0 });
    await rejects(ids({ kind: 'office', client_ids: [CL[0]], worker_ids: [CG.w2], date: '2038-03-08', blocks: [{ start_time: '16:00', end_time: '17:00' }] }), /office shifts have no client/);
    await rejects(ids({ kind: 'office', worker_ids: [], date: '2038-03-08', blocks: [{ start_time: '16:00', end_time: '17:00' }] }), /choose who works/);
    await rejects(rpc(U.office, 'add_shift_client', [o, CL[0], 'this']), /office shifts have no client/);
    await rejects(db.query(`update public.shifts set kind = 'client', client_id = $2 where id = $1`, [o, CL[0]]), /can't switch/);
    // office work can't overlap published client work, even with double booking allowed
    await db.query(`update public.organisation set allow_staff_overlap = true`);
    try {
      await rejects(ids({ client_ids: [CL[0]], worker_ids: [CG.w2], date: '2038-03-08', blocks: [{ start_time: '14:00', end_time: '16:00' }] }), /office_clash/);
    } finally {
      await db.query(`update public.organisation set allow_staff_overlap = false`);
    }
    // staff can't clock it by hand; the clock stamps the rostered times
    await rejects(rpc(U.w2, 'start_shift', [o, SYD.lat, SYD.lng]), /office_shift/);
    await db.query(`update public.shifts set start_time = now() - interval '30 days 3 hours', end_time = now() - interval '30 days 1 hour' where id = $1`, [o]);
    assert.ok((await rpc(U.office, 'run_shift_clock')).office >= 1);
    const w = await one(`select w.clock_in_time = s.start_time ins, w.clock_out_time = s.end_time outs, w.auto_clock_in ai, w.auto_clock_out ao,
      w.hours_worked::float h, s.status from public.shift_workers w join public.shifts s on s.id = w.shift_id where s.id = $1`, [o]);
    assert.deepEqual({ ...w }, { ins: true, outs: true, ai: true, ao: true, h: 2, status: 'Completed' });
    // moving it moves the automatic times too
    await db.query(`update public.shifts set end_time = now() - interval '30 days 30 minutes' where id = $1`, [o]);
    assert.equal((await one(`select hours_worked::float h from public.shift_workers where shift_id = $1`, [o])).h, 2.5);
  });

  test('costing: live margin per shift, overtime estimate, and dollars only for those allowed', async () => {
    const day = '2038-04-05';
    const [a] = await ids({ client_ids: [CL[0]], worker_ids: [CG.w3], date: day, blocks: [{ start_time: '09:00', end_time: '15:00', item_number: 'WD11' }] });
    const [b] = await ids({ client_ids: [CL[1]], worker_ids: [CG.w3], date: day, blocks: [{ start_time: '15:00', end_time: '21:00' }] });
    const [open] = await ids({ client_ids: [CL[2]], worker_ids: [], required_workers: 1, date: day, blocks: [{ start_time: '09:00', end_time: '10:00', item_number: 'WD11' }] });
    const full = await rpc(U.admin, 'roster_costing', [day, day]);
    assert.equal(full.access, 'full');
    const byId = Object.fromEntries(full.shifts.map((s) => [s.id, s]));
    assert.deepEqual([byId[a].revenue, byId[a].cost, byId[a].margin, byId[a].margin_pct, byId[a].state], [360, 268.8, 91.2, 25.3, 'profitable']);
    assert.deepEqual([byId[b].workers[0].ot15_hours, byId[b].workers[0].ot2_hours, byId[b].overtime], [2, 0, true], 'hours past 10 in a day are overtime');
    assert.deepEqual([byId[open].state, byId[open].reason], ['not_costed', 'No staff selected']);
    // office users see the profit colour only, staff see nothing
    const ind = await rpc(U.office, 'roster_costing', [day, day]);
    assert.equal(ind.access, 'indicator');
    assert.deepEqual(Object.keys(ind.shifts.find((s) => s.id === a)).sort(), ['id', 'overtime', 'reason', 'state']);
    await rejects(rpc(U.w1, 'roster_costing', [day, day]), /forbidden/);
    // thresholds come from settings
    await db.query(`update public.organisation set low_margin_pct = 30`);
    try {
      assert.equal((await rpc(U.admin, 'roster_costing', [day, day, [a]])).shifts[0].state, 'low');
    } finally {
      await db.query(`update public.organisation set low_margin_pct = 15`);
    }
    const one1 = (await rpc(U.admin, 'roster_costing', [day, day, [a]])).shifts[0];
    assert.equal(one1.lines.length, 1, 'one shift asked for: its priced lines come back');
  });

  test('bulk edit: preview changes nothing, blocked shifts are skipped with a reason, conflicts need a yes', async () => {
    const list = [];
    for (const d of ['2038-05-03', '2038-05-04', '2038-05-05']) list.push(...await ids({ client_ids: [CL[0]], worker_ids: [CG.w1], date: d, blocks: [{ start_time: '09:00', end_time: '11:00' }] }));
    await db.query(`update public.shifts set approved_at = now(), approval_status = 'approved' where id = $1`, [list[2]]);
    const changes = { staff: { mode: 'replace', ids: [CG.w2] }, time: { start: '10:00', end: '12:00' } };
    const pre = await rpc(U.office, 'bulk_edit_shifts', [list, changes, false]);
    assert.deepEqual([pre.ok, pre.skipped, pre.clients], [2, 1, 1]);
    assert.equal(pre.rows.find((r) => r.id === list[2]).blocked, 'Approved: remove the approval first');
    assert.deepEqual(await workersOf(list), ['Wendy One', 'Wendy One', 'Wendy One'], 'a preview changes nothing');
    const done = await rpc(U.office, 'bulk_edit_shifts', [list, changes, true, false, true]);
    assert.equal(done.ok, 2);
    assert.deepEqual(await workersOf(list), ['Walt Two', 'Walt Two', 'Wendy One']);
    assert.equal((await one(`select ${local('start_time', 'HH24:MI')} t from public.shifts where id = $1`, [list[0]])).t, '10:00');
    assert.equal((await one(`select count(*)::int n from public.activity_log where shift_id = any ($1) and action = 'bulk_edited'`, [list])).n, 2);
    assert.ok((await one(`select count(*)::int n from public.notifications where user_id = $1 and title = 'Your roster changed'`, [U.w2])).n >= 1);

    // a double booking needs an explicit yes, and then the shift is marked as allowed to overlap
    await ids({ client_ids: [CL[1]], worker_ids: [CG.w3], date: '2038-05-03', blocks: [{ start_time: '11:00', end_time: '13:00' }] });
    const swap = { staff: { mode: 'add', ids: [CG.w3] } };
    const p2 = await rpc(U.office, 'bulk_edit_shifts', [[list[0]], swap, false]);
    assert.match(p2.rows[0].error, /Double booking/);
    assert.equal(p2.rows[0].conflicts[0].kind, 'overlap');
    const d2 = await rpc(U.office, 'bulk_edit_shifts', [[list[0]], swap, true, true]);
    assert.equal(d2.ok, 1);
    assert.equal((await one(`select allow_overlap from public.shifts where id = $1`, [list[0]])).allow_overlap, true);
    await rejects(rpc(U.w1, 'bulk_edit_shifts', [[list[0]], swap, false]), /forbidden|office/);
  });

  test('awake time on a sleepover: staff log it, the office approves, it is paid and can be billed', async () => {
    const [s] = await ids({ client_ids: [CL[2]], worker_ids: [CG.w2], date: '2038-06-07', blocks: [{ start_time: '22:00', end_time: '06:00', is_sleepover: true, item_number: 'SLP1' }] });
    const at = (t) => `2038-06-08T${t}:00+10:00`;
    const id = await rpc(U.w2, 'log_awake', [s, at('02:00'), at('03:30'), 'Client unsettled']);
    await rejects(rpc(U.w1, 'log_awake', [s, at('04:00'), at('04:30'), null]), /not_assigned/);
    await rejects(rpc(U.w2, 'log_awake', [s, at('03:00'), at('04:00'), null]), /overlaps/);
    await rejects(rpc(U.w2, 'log_awake', [s, at('06:30'), at('07:00'), null]), /within the sleepover/);
    assert.equal((await one(`select status from public.shift_awake where id = $1`, [id])).status, 'pending');
    assert.equal(Number(await rpc(U.office, 'compute_worker_pay', [s, CG.w2, 8])), 150, 'pending time is not paid');
    await rpc(U.office, 'decide_awake', [id, true, null, 'WN11']);
    assert.equal(Number(await rpc(U.office, 'compute_worker_pay', [s, CG.w2, 8])), 150 + 1.5 * 46, 'paid at the night rate on top of the sleepover');
    const ch = await one(`select quantity::float q, description from public.shift_charges where shift_id = $1`, [s]);
    assert.deepEqual({ ...ch }, { q: 1.5, description: 'Awake support 02:00-03:30' });
    const id2 = await rpc(U.w2, 'log_awake', [s, at('04:00'), at('04:15'), null]);
    await rpc(U.w2, 'remove_awake', [id2]);
    await rejects(rpc(U.w2, 'remove_awake', [id]), /forbidden/);
    const seen = await as(db, U.w3, async () => (await db.query(`select * from public.shift_awake where shift_id = $1`, [s])).rows);
    assert.equal(seen.length, 0, 'other staff cannot see it');
  });

  test('rotation: a repeating shift alternates staff week by week, a turn can be left unassigned', async () => {
    const two = await ids({ client_ids: [CL[3]], rotation: [[CG.w1], [CG.w2]], date: '2038-07-05',
      repeat: { freq: 'weekly', interval: 1, weekdays: [1], until: '2038-07-26' }, blocks: [{ start_time: '09:00', end_time: '10:00' }] });
    assert.deepEqual(await workersOf(two), ['Wendy One', 'Walt Two', 'Wendy One', 'Walt Two']);
    const three = await ids({ client_ids: [CL[3]], rotation: [[CG.w1], [CG.w2], []], date: '2038-08-02',
      repeat: { freq: 'weekly', interval: 1, weekdays: [1, 3], until: '2038-08-18' }, blocks: [{ start_time: '09:00', end_time: '10:00' }] });
    assert.deepEqual(await workersOf(three), ['Wendy One', 'Wendy One', 'Walt Two', 'Walt Two', '', '']);
    await rejects(ids({ client_ids: [CL[3]], rotation: [[CG.w1], [CG.w2]], date: '2038-09-06', blocks: [{ start_time: '09:00', end_time: '10:00' }] }), /needs a repeating shift/);
  });
});

describe('NDIS bulk claims and the Xero connection', () => {
  const day = '2039-02-07'; // a Monday
  let line, inv;

  before(async () => {
    const r = await create({ client_ids: [CL[3]], worker_ids: [CG.w1], date: day, support_family: 'community', blocks: [{ start_time: '09:00', end_time: '11:00', item_number: 'WD11' }] });
    await db.query(`update public.shift_workers set clock_in_time = $2::timestamptz, clock_out_time = $3::timestamptz where shift_id = $1`,
      [r.shift_ids[0], `${day} 09:00+11`, `${day} 11:00+11`]);
    await rpc(U.office, 'approve_shift', [r.shift_ids[0]]);
    [inv] = await rpc(U.office, 'generate_invoices', [day, day, [CL[3]]]);
    await rpc(U.office, 'set_invoice_status', [inv, 'approved']);
    line = (await one(`select id from public.invoice_lines where invoice_id = $1`, [inv])).id;
  });

  test('only NDIA-managed plans are claimable, and problems are named before anything is sent', async () => {
    const claimable = () => as(db, U.office, async () => (await db.query(`select * from public.ndis_claimable($1, $1)`, [day])).rows);
    assert.equal((await claimable()).length, 0, 'no plan: nothing to claim from the NDIA');
    await db.query(`insert into public.participant_plans (client_id, management_type, start_date, end_date, status) values ($1, 'self_managed', '2039-01-01', '2039-12-31', 'active')`, [CL[3]]);
    assert.equal((await claimable()).length, 0, 'self-managed: the participant pays, not the NDIA');
    await db.query(`update public.participant_plans set management_type = 'ndia' where client_id = $1`, [CL[3]]);
    let [c] = await claimable();
    assert.equal(c.problem, 'Add your NDIS registration number in Settings, Invoicing');
    await rejects(db.query(`update public.organisation set ndis_registration_number = 'abc'`), /ndis_registration_check/);
    await db.query(`update public.organisation set ndis_registration_number = '4050012345'`);
    [c] = await claimable();
    assert.equal(c.problem, 'No NDIS number for this participant');
    await rejects(rpc(U.office, 'create_ndis_claim', [day, day, [line]]), /No NDIS number/);
    await db.query(`update public.participant_plans set ndis_number = '430000001' where client_id = $1`, [CL[3]]);
    [c] = await claimable();
    assert.deepEqual([c.problem, c.support_number, Number(c.quantity), Number(c.unit_price), c.gst_code, c.claim_type, c.delivered.toISOString?.().slice(0, 10) ?? c.delivered],
      [null, 'WD11', 2, 60, 'P2', '', day]);
    await rejects(rpc(U.w1, 'ndis_claimable', [day, day]), /forbidden/);
  });

  test('a claim file is a snapshot; each line is claimed once; rejected lines can be claimed again', async () => {
    const b = await rpc(U.office, 'create_ndis_claim', [day, day, [line]]);
    const batch = await one(`select * from public.ndis_claim_batches where id = $1`, [b]);
    assert.ok(batch.filename.length <= 20 && /^CH\d{12}[a-z]?\.csv$/.test(batch.filename), batch.filename);
    assert.deepEqual([batch.line_count, Number(batch.total)], [1, 120]);
    const l = await one(`select * from public.ndis_claim_lines where batch_id = $1`, [b]);
    assert.deepEqual([l.registration_number, l.ndis_number, l.claim_reference.startsWith('INV-'), l.status], ['4050012345', '430000001', true, 'submitted']);
    await rejects(rpc(U.office, 'create_ndis_claim', [day, day, [line]]), /already claimed/);
    await rejects(as(db, U.office, () => db.query(`update public.ndis_claim_lines set status = 'paid'`)), /permission denied/);
    // rejected, fixed, claimed again under a new reference
    await rejects(rpc(U.office, 'set_ndis_claim_status', [[l.id], 'rejected', '']), /reason/);
    await rpc(U.office, 'set_ndis_claim_status', [[l.id], 'rejected', 'Plan not found on that date']);
    const b2 = await rpc(U.office, 'create_ndis_claim', [day, day, [line]]);
    const l2 = await one(`select * from public.ndis_claim_lines where batch_id = $1`, [b2]);
    assert.ok(l2.claim_reference.endsWith('R'));
    assert.notEqual((await one(`select filename from public.ndis_claim_batches where id = $1`, [b2])).filename, batch.filename);
    await rejects(rpc(U.office, 'set_ndis_claim_status', [[l.id], 'submitted']), /claimed again/);
    // paid in full: the invoice is paid
    await rpc(U.office, 'set_ndis_claim_status', [[l2.id], 'paid']);
    assert.equal((await one(`select status from public.invoices where id = $1`, [inv])).status, 'paid');
  });

  test('Xero: tokens are server-only, the office sees status, invoices in Xero are voided there', async () => {
    await rejects(as(db, U.admin, () => db.query(`select * from public.xero_connection`)), /permission denied/);
    const st = await rpc(U.office, 'xero_status');
    assert.equal(st.connected, false);
    await rejects(rpc(U.w1, 'xero_status'), /forbidden/);
    await rejects(rpc(U.admin, 'xero_record', [[{ id: inv }]]), /permission denied/);
    // an approved invoice that was sent to Xero
    const [inv2] = await q(`insert into public.invoices (number, client_id, period_start, period_end, due_date, status, xero_invoice_id)
      values ('INV-X1', $1, $2, $2, $2, 'approved', 'xero-abc') returning id`, [CL[3], day]);
    await rejects(rpc(U.office, 'void_invoice', [inv2.id, 'mistake']), /Void it in Xero/);
    await db.exec('set role service_role');
    try {
      await db.query(`select public.xero_record($1::jsonb)`, [JSON.stringify([{ id: inv2.id, status: 'void' }])]);
    } finally { await db.exec('reset role'); }
    const after = await one(`select status, void_reason, xero_synced_at is not null synced from public.invoices where id = $1`, [inv2.id]);
    assert.deepEqual({ ...after }, { status: 'void', void_reason: 'Voided in Xero', synced: true });
  });
});

describe('Xero payroll, links, account codes and auto-approval', () => {
  test('a timesheet breaks into units per day per pay category, by the same rules as pay', async () => {
    await db.query(`select public.ensure_pay_periods('2039-02-20'::date, '2039-04-10'::date)`);
    const pp = await one(`select id, period_start::text, period_end::text from public.pay_periods where date '2039-03-07' between period_start and period_end`);
    await rpc(U.office, 'ensure_timesheets', [pp.id]);
    const ts = (await one(`select id from public.timesheets where pay_period_id = $1 and caregiver_id = $2`, [pp.id, CG.w2])).id;
    const mk = async (date, from, to) => (await create({ client_ids: [CL[1]], worker_ids: [CG.w2], date, support_family: 'community', blocks: [{ start_time: from, end_time: to }] })).shift_ids[0];
    const a = await mk('2039-03-07', '17:00', '21:00'); // weekday: 3 h day + 1 h evening
    const b = await mk('2039-03-08', '09:00', '11:00'); // tagged overtime: all overtime
    const c = await mk('2039-03-09', '09:00', '10:00'); // not approved: left out
    for (const [s, d, f, t] of [[a, '2039-03-07', '17:00', '21:00'], [b, '2039-03-08', '09:00', '11:00'], [c, '2039-03-09', '09:00', '10:00']]) {
      await db.query(`update public.shift_workers set clock_in_time = $2::timestamptz, clock_out_time = $3::timestamptz where shift_id = $1`, [s, `${d} ${f}+11`, `${d} ${t}+11`]);
    }
    await db.query(`update public.shift_workers set overtime = true where shift_id = $1`, [b]);
    await rpc(U.office, 'approve_shift', [a]);
    await rpc(U.office, 'approve_shift', [b]);
    const units = await as(db, U.office, async () => (await db.query(`select work_date::text d, category, units::float u from public.timesheet_pay_units($1)`, [ts])).rows);
    assert.deepEqual(units.map((r) => [r.d, r.category, r.u]), [
      ['2039-03-07', 'weekday_day', 3], ['2039-03-07', 'weekday_evening', 1], ['2039-03-08', 'overtime', 2],
    ]);
    await rejects(rpc(U.w2, 'timesheet_pay_units', [ts]), /forbidden/);
  });

  test('settings and links: admin only, validated, never two records on one Xero id', async () => {
    await rejects(rpc(U.office, 'save_xero_settings', [{ payroll_enabled: true }]), /forbidden/);
    await rejects(rpc(U.admin, 'save_xero_settings', [{ earnings_map: { nonsense: 'x' } }]), /unknown pay category/);
    await rejects(rpc(U.admin, 'save_xero_settings', [{ leave_sync: true }]), /map at least one leave type/);
    const rate = '11111111-1111-1111-1111-111111111111';
    await rpc(U.admin, 'save_xero_settings', [{ payroll_enabled: true, earnings_map: { weekday_day: rate }, leave_map: { 'Annual leave': rate }, leave_sync: true }]);
    const st = await one(`select payroll_enabled, leave_sync, earnings_map->>'weekday_day' r from public.xero_settings`);
    assert.deepEqual({ ...st }, { payroll_enabled: true, leave_sync: true, r: rate });
    const emp = '22222222-2222-2222-2222-222222222222';
    await rejects(rpc(U.admin, 'xero_link', ['employee', CG.w1, 'not-an-id']), /not a Xero id/);
    await rpc(U.admin, 'xero_link', ['employee', CG.w1, emp]);
    await rejects(rpc(U.admin, 'xero_link', ['employee', CG.w2, emp]), /already linked to Wendy One/);
    await rejects(rpc(U.office, 'xero_link', ['contact', CL[0], emp]), /forbidden/);
    await rpc(U.admin, 'xero_link', ['employee', CG.w1, null]);
    const log = await q(`select action, label from public.xero_sync_log where kind = 'employee' order by created_at`);
    assert.deepEqual(log.map((r) => r.action), ['linked', 'unlinked']);
    await rejects(rpc(U.admin, 'xero_record_timesheet', [CG.w1, 'x', {}]), /permission denied/);
    await rpc(U.admin, 'save_xero_settings', [{ leave_sync: false, payroll_enabled: false }]);
  });

  test('account code per support category, falling back to the organisation default', async () => {
    await rejects(db.query(`update public.support_families set xero_account_code = 'bad code!' where family_key = 'sil'`), /xero_account_check/);
    await db.query(`update public.support_families set xero_account_code = '210' where family_key = 'community'`);
    const codes = await q(`select distinct account_code from public.xero_invoice_export where inventory_item_code = 'WD11'`);
    assert.deepEqual(codes.map((r) => r.account_code), ['210']);
    await db.query(`update public.support_families set xero_account_code = null where family_key = 'community'`);
  });

  test('auto-approval: clocked within the threshold is approved at rostered hours; outside it waits', async () => {
    const mk = async (from) => {
      const id = (await create({ client_ids: [CL[2]], worker_ids: [CG.w3], date: '2039-05-02', support_family: 'community', blocks: [{ start_time: '09:00', end_time: '11:00' }] })).shift_ids[0];
      await db.query(`update public.shifts set start_time = now() - interval '3 days' + $2::interval, end_time = now() - interval '3 days' + $2::interval + interval '2 hours' where id = $1`, [id, from]);
      return id;
    };
    const near = await mk('0 hours'), far = await mk('5 hours');
    await db.query(`update public.shift_workers w set clock_in_time = s.start_time + interval '3 minutes', clock_out_time = s.end_time + interval '4 minutes'
      from public.shifts s where s.id = w.shift_id and s.id = $1`, [near]);
    await db.query(`update public.shift_workers w set clock_in_time = s.start_time + interval '20 minutes', clock_out_time = s.end_time
      from public.shifts s where s.id = w.shift_id and s.id = $1`, [far]);
    await db.query(`update public.shifts set status = 'Completed' where id = any($1)`, [[near, far]]);
    assert.equal((await rpc(U.office, 'run_shift_clock')).approved, 0, 'off by default');
    await db.query(`update public.settings_payroll set auto_approve_minutes = 5`);
    try {
      assert.ok((await rpc(U.office, 'run_shift_clock')).approved >= 1);
      const n = await one(`select s.approved_at is not null ok, w.approved_hours::float h from public.shifts s join public.shift_workers w on w.shift_id = s.id where s.id = $1`, [near]);
      assert.deepEqual({ ...n }, { ok: true, h: 2 });
      assert.equal((await one(`select approved_at from public.shifts where id = $1`, [far])).approved_at, null);
      assert.equal((await one(`select count(*)::int n from public.activity_log where shift_id = $1 and action = 'auto_approved'`, [near])).n, 1);
    } finally {
      await db.query(`update public.settings_payroll set auto_approve_minutes = 0`);
    }
  });
});
