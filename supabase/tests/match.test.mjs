// Smart matching, open shifts, client risks and health, strategies. Run: npm run test:db
import { test, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createDb, as } from './harness.mjs';

const ADMIN = '00000000-0000-0000-0000-0000000000a1', OFFICE = '00000000-0000-0000-0000-0000000000a2';
const U = [1, 2, 3].map((n) => `00000000-0000-0000-0000-0000000000b${n}`), CG = [1, 2, 3].map((n) => `10000000-0000-0000-0000-0000000000b${n}`);
const client = (n) => `20000000-0000-0000-0000-00000000000${n}`;
let db, today;
const q = async (sql, params) => (await db.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];
const arg = (a) => (a !== null && typeof a === 'object' && !Array.isArray(a) ? JSON.stringify(a) : a);
const rows = (user, fn, ...args) => as(db, user, async () => (await db.query(`select * from public.${fn}(${args.map((_, i) => `$${i + 1}`).join(', ')})`, args.map(arg))).rows);
const rpc = async (user, fn, ...args) => Object.values((await rows(user, fn, ...args))[0] ?? {})[0];
const sees = (user, id) => as(db, user, async () => (await db.query(`select id from public.shifts where id = $1`, [id])).rows.length === 1);
const rejects = (p, re) => assert.rejects(p, (e) => (re.test(e.message) ? true : (console.error('got:', e.message), false)));
const day = (n) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const book = async (c, date, o = {}) => (await rpc(OFFICE, 'create_shifts', { client_ids: [c].flat(), worker_ids: [], date, blocks: [{ start_time: '09:00', end_time: '12:00' }], ratio: '1:3', allow_overlap: false, ...o })).shift_ids[0];
const qual = async (name) => (await one(`select id from public.qualifications where name = $1`, [name])).id;
const doc = (cg, category, expiry, status = 'approved') => as(db, OFFICE, () => db.query(`insert into public.documents (title, category, caregiver_id, file_path, file_name, expiry_date, status) values ($2, $2, $1, gen_random_uuid()::text, 'y.pdf', $3, $4)`, [cg, category, expiry, status]));
const match = async (c, date) => rows(OFFICE, 'match_staff', [c].flat(), [`${date}T00:00:00Z`], [`${date}T02:00:00Z`]);

before(async () => {
  db = await createDb();
  await db.exec(`
    insert into auth.users (id, email) values ('${ADMIN}','a@x.test'),('${OFFICE}','o@x.test'),${U.map((u, i) => `('${u}','w${i}@x.test')`)};
    insert into public.profiles (id,email,first_name,role) values ('${ADMIN}','a@x.test','Ada','admin'),('${OFFICE}','o@x.test','Olly','office'),${U.map((u, i) => `('${u}','w${i}@x.test','W${i}','caregiver')`)};
    insert into public.caregivers (id,user_id,name,email) values ${CG.map((c, i) => `('${c}','${U[i]}','Worker ${i + 1}','w${i}@x.test')`)};
    insert into public.clients (id,first_name,last_name,email,lat,lng) select ('20000000-0000-0000-0000-00000000000' || n)::uuid, 'Client', n::text, n || '@x.test', -33.86, 151.2 from generate_series(1, 9) n;
    update public.organisation set default_geofence_required = false, require_note_on_end = false;
  `);
  today = (await one(`select public.today_local()::text as d`)).d;
});

describe('matching', () => {
  test('documents and hand-added qualifications count only while they are current on the day', async () => {
    const [fa, cpr] = [await qual('First Aid'), await qual('CPR')];
    const need = (await one(`insert into public.support_needs (name) values ('Seizures') returning id`)).id;
    await db.query(`insert into public.support_need_qualifications values ($1, $2), ($1, $3)`, [need, fa, cpr]);
    await db.query(`insert into public.client_support_needs values ($1, $2)`, [client(1), need]);
    await db.query(`insert into public.client_qualifications values ($1, $2)`, [client(1), fa]); // also in the need: counted once
    await db.query(`insert into public.client_match_preferences (client_id, languages, genders) values ($1, '{English,Mandarin}', '{}')`, [client(1)]);
    await db.query(`insert into public.staff_match_profiles (caregiver_id, languages) values ($1, '{mandarin}'), ($2, '{Greek}')`, [CG[0], CG[1]]);
    await doc(CG[0], 'First Aid', day(10)); await doc(CG[0], 'CPR', null);
    await doc(CG[1], 'First Aid', null); await doc(CG[1], 'CPR', null, 'pending_review');
    await db.query(`insert into public.staff_qualifications values ($1, $2, $3)`, [CG[1], cpr, day(-1)]);
    const soon = await match(client(1), day(5));
    assert.deepEqual(soon.map((r) => [r.name, r.percent]), [['Worker 1', 100], ['Worker 2', 33], ['Worker 3', 0]]);
    assert.deepEqual(soon[1].missing, ['CPR', 'Language: English or Mandarin']);
    const later = await match(client(1), day(20));
    assert.deepEqual(later.find((r) => r.name === 'Worker 1').missing, ['First Aid'], 'first aid lapses before the shift');
  });

  test('group shifts need everything their clients need; excluded staff never appear', async () => {
    await db.query(`insert into public.client_qualifications values ($1, $2)`, [client(2), await qual('Police Check')]);
    assert.equal((await match([client(1), client(2)], day(5)))[0].percent, 75);
    await db.query(`insert into public.client_excluded_staff values ($1, $2, 'Asked not to')`, [client(2), CG[0]]);
    assert.ok(!(await match([client(1), client(2)], day(5))).some((r) => r.caregiver_id === CG[0]));
  });

  test('busy and away staff are listed after free staff who match as well', async () => {
    await book(client(3), day(30), { worker_ids: [CG[0]] });
    await db.query(`insert into public.time_off_requests (caregiver_id, start_date, end_date, status) values ($1, $2, $2, 'Approved')`, [CG[1], day(30)]);
    const s = await one(`select start_time a, end_time b from public.shifts where date = $1`, [day(30)]);
    const r = await rows(OFFICE, 'match_staff', [client(4)], [s.a.toISOString()], [s.b.toISOString()]);
    assert.equal(r[0].name, 'Worker 3');
    assert.equal(r.find((x) => x.name === 'Worker 1').clashes, 1);
    assert.equal(r.find((x) => x.name === 'Worker 2').leave_days, 1);
  });

  test('only administrators change the setup, unless the office is allowed; staff see none of it', async () => {
    const add = (user, name) => as(db, user, () => db.query(`insert into public.qualifications (name) values ($1)`, [name]));
    await rejects(add(OFFICE, 'Hoist'), /row-level security/);
    await add(ADMIN, 'Hoist');
    await db.exec(`update public.organisation set match_editors = 'office'`);
    await add(OFFICE, 'PEG feeding');
    await rejects(add(U[0], 'Nope'), /row-level security/);
    for (const t of ['staff_match_profiles', 'client_match_preferences', 'client_excluded_staff', 'client_risks', 'client_health_snapshots', 'shift_applications'])
      assert.equal((await as(db, U[0], () => db.query(`select * from public.${t}`))).rows.length, 0, t);
    await rejects(match(client(1), day(1)).then(() => rows(U[0], 'match_staff', [client(1)], [`${day(1)}T00:00:00Z`], [`${day(1)}T01:00:00Z`])), /forbidden/);
    await rejects(rows(U[0], 'requirement_match', [client(1)], today), /permission denied/);
  });
});

describe('open shifts', () => {
  test('strict, partial and open each show the shift to the right people', async () => {
    const id = await book(client(1), day(6));
    assert.equal(await sees(U[0], id), false);
    const r = await rpc(OFFICE, 'post_shifts', [id], { match_mode: 'strict' });
    assert.deepEqual(r, { posted: 1, told: 1 });
    assert.deepEqual([await sees(U[0], id), await sees(U[1], id), await sees(U[2], id)], [true, false, false]);
    await rejects(rpc(U[1], 'accept_offered_shift', id), /no longer available/);
    await rpc(OFFICE, 'post_shifts', [id], { match_mode: 'partial' });
    assert.deepEqual([await sees(U[1], id), await sees(U[2], id)], [true, false]);
    await rpc(OFFICE, 'post_shifts', [id], { match_mode: 'none' });
    assert.equal(await sees(U[2], id), true);
    assert.deepEqual((await rows(U[1], 'open_shifts_for_me')).find((x) => x.shift_id === id).missing, ['CPR', 'Language: English or Mandarin']);
    await rpc(OFFICE, 'unpost_shift', id);
    assert.equal(await sees(U[2], id), false);
  });

  test('team and distance limits; unknown homes are left out', async () => {
    const id = await book(client(4), day(7));
    await db.query(`update public.staff_match_profiles set home_lat = -33.87, home_lng = 151.21 where caregiver_id = $1`, [CG[0]]);
    await db.query(`update public.staff_match_profiles set home_lat = -37.8, home_lng = 144.9 where caregiver_id = $1`, [CG[1]]);
    await rpc(OFFICE, 'post_shifts', [id], { max_km: 10 });
    assert.deepEqual([await sees(U[0], id), await sees(U[1], id), await sees(U[2], id)], [true, false, false]);
    await db.query(`insert into public.client_caregivers (client_id, caregiver_id) values ($1, $2)`, [client(4), CG[2]]);
    await rpc(OFFICE, 'post_shifts', [id], { audience: 'client_team' });
    assert.deepEqual([await sees(U[0], id), await sees(U[2], id)], [false, true]);
  });

  test('approval: people apply, the office picks one, and the rest wait or are turned down', async () => {
    const id = await book(client(5), day(8));
    await rpc(OFFICE, 'post_shifts', [id], { approval: 'manual', waitlist: true });
    assert.equal(await rpc(U[0], 'apply_for_shift', id), 'applied');
    assert.equal(await rpc(U[0], 'apply_for_shift', id), 'applied');
    assert.equal(await rpc(U[1], 'apply_for_shift', id), 'applied');
    assert.equal((await one(`select count(*)::int n from public.notifications where user_id = $1 and title = 'Shift application'`, [OFFICE])).n, 2, 'asking twice notifies once');
    assert.equal((await one(`select count(*)::int n from public.shift_workers where shift_id = $1`, [id])).n, 0);
    await rejects(rpc(U[0], 'decide_application', id, CG[0], true), /forbidden/);
    await rpc(OFFICE, 'decide_application', id, CG[1], true);
    const state = async () => Object.fromEntries((await q(`select caregiver_id, state from public.shift_applications where shift_id = $1`, [id])).map((r) => [r.caregiver_id, r.state]));
    assert.deepEqual(await state(), { [CG[0]]: 'waitlisted', [CG[1]]: 'accepted' });
    assert.equal(await rpc(U[2], 'apply_for_shift', id), 'waitlisted');
    await rpc(U[2], 'withdraw_application', id);
    await rejects(rpc(OFFICE, 'decide_application', id, CG[0], true), /already on this shift/);
    await rpc(OFFICE, 'remove_shift_worker', id, CG[1]);
    assert.equal((await one(`select count(*)::int n from public.notifications where user_id = $1 and title = 'Shift needs someone'`, [OFFICE])).n, 1);
    await rpc(OFFICE, 'decide_application', id, CG[0], true);
    assert.deepEqual(await state(), { [CG[0]]: 'accepted', [CG[1]]: 'withdrawn', [CG[2]]: 'withdrawn' });
  });

  test('without a waitlist a filled shift disappears; excluded staff never see one', async () => {
    const id = await book(client(2), day(9));
    await rpc(OFFICE, 'post_shifts', [id], {});
    assert.equal(await sees(U[0], id), false, 'excluded');
    assert.equal(await rpc(U[1], 'apply_for_shift', id), 'assigned');
    assert.equal(await sees(U[2], id), false);
    await rejects(rpc(U[2], 'apply_for_shift', id), /no longer available/);
    await rejects(rpc(OFFICE, 'post_shifts', [id], {}), /only an unassigned/);
  });
});

describe('risks and health', () => {
  const gaps = async (n) => (await rows(OFFICE, 'client_health')).find((r) => r.client_id === client(n));
  const file = (n, type, expiry) => as(db, OFFICE, () => db.query(`insert into public.documents (title, category, type_id, client_id, file_path, file_name, expiry_date, status) select name, name, id, $1, gen_random_uuid()::text, 'y.pdf', $3, 'approved' from public.client_document_types where name = $2`, [client(n), type, expiry]));
  test('a high risk is a gap until every document for it is current', async () => {
    const score = (s) => as(db, OFFICE, () => db.query(`insert into public.client_risks (client_id, field, score) values ($1, 'falls', $2) on conflict (client_id, field) do update set score = excluded.score`, [client(6), s]));
    await score(3); assert.equal((await gaps(6)).risk_gaps, 0);
    await score(5); assert.equal((await gaps(6)).risk_gaps, 1);
    await file(6, 'Falls Risk Assessment', day(40)); assert.equal((await gaps(6)).risk_gaps, 1);
    await file(6, 'Home Safety Checklist', day(-1)); assert.equal((await gaps(6)).risk_gaps, 1, 'expired');
    await as(db, OFFICE, () => db.query(`update public.documents set expiry_date = null where client_id = $1 and category = 'Home Safety Checklist'`, [client(6)]));
    assert.equal((await gaps(6)).risk_gaps, 0);
    await db.query(`insert into public.client_body (client_id, height_cm, weight_kg) values ($1, 180, 50)`, [client(6)]);
    assert.equal((await gaps(6)).risk_gaps, 1, 'low BMI');
    assert.deepEqual((await q(`select score from public.client_risk_history where client_id = $1 order by id`, [client(6)])).map((r) => r.score), [3, 5]);
    await db.query(`delete from public.clients where id = $1`, [client(9)]);
  });

  test('unpaid invoices, unpriced shifts and lapsed documents are counted', async () => {
    await db.query(`insert into public.invoices (number, client_id, period_start, period_end, due_date, status, total) values ('T1', $1, $2, $2, $2, 'sent', 120.5), ('T2', $1, $2, $2, $3, 'sent', 10), ('T3', $1, $2, $2, $2, 'draft', 99)`, [client(7), day(-20), day(5)]);
    await book(client(7), day(3));
    await file(7, 'Medication Chart', day(-2));
    const r = await gaps(7);
    assert.deepEqual([Number(r.unpaid), Number(r.overdue), r.unpriced_shifts, r.docs_expired, r.medication_due], [130.5, 120.5, 1, 1, 'expired']);
    assert.equal((await rows(U[0], 'client_health')).length, 0);
  });

  test('the first figures of a week are kept', async () => {
    await db.query(`insert into public.client_health_snapshots values (date_trunc('week', $1::date)::date - 7, '{"docs": 4}')`, [today]);
    await rows(OFFICE, 'health_snapshots', { docs: 3 });
    const s = await rows(OFFICE, 'health_snapshots', { docs: 9 });
    assert.deepEqual(s.map((x) => x.metrics.docs), [3, 4]);
    await rejects(rows(OFFICE, 'health_snapshots', { docs: 'lots' }), /unexpected/);
    await rejects(rows(U[0], 'health_snapshots', { docs: 1 }), /forbidden/);
  });
});

describe('strategies and reports', () => {
  let plan, goal, strategy, task, shift;
  const part = async (t, cols) => (await one(`insert into public.${t} (${Object.keys(cols)}) values (${Object.keys(cols).map((_, i) => `$${i + 1}`)}) returning id`, Object.values(cols))).id;
  before(async () => {
    plan = await rpc(OFFICE, 'save_care_plan', { client_id: client(8), title: 'Plan', start_date: day(-30), end_date: day(60) });
    const focus = await part('care_plan_focus', { plan_id: plan, name: 'Home' });
    goal = await part('care_plan_goals', { plan_id: plan, focus_id: focus, name: 'Cook', started_on: day(-30) });
    strategy = await part('care_plan_strategies', { plan_id: plan, goal_id: goal, name: 'Prompt, then step back' });
    task = await part('care_plan_tasks', { plan_id: plan, goal_id: goal, name: 'Dinner' });
    await db.query(`update public.care_plan_tasks set created_at = now() - interval '20 days' where id = $1`, [task]);
    await rpc(OFFICE, 'enable_care_plan', plan);
    shift = await book(client(8), today, { worker_ids: [CG[2]], allow_overlap: true });
    await db.query(`update public.shifts set start_time = now() - interval '1 hour', end_time = now() + interval '1 hour' where id = $1`, [shift]);
    await db.query(`update public.shift_workers set clock_in_time = now() - interval '1 hour' where shift_id = $1`, [shift]);
  });

  test('staff rate a strategy, change it, and take it back', async () => {
    await rejects(rpc(U[2], 'record_care_strategy', shift, strategy, 6, null), /one to five/);
    await rejects(rpc(U[0], 'record_care_strategy', shift, strategy, 4, null), /not_assigned/);
    await rpc(U[2], 'record_care_strategy', shift, strategy, 2, null);
    await rpc(U[2], 'record_care_strategy', shift, strategy, 4, 'Chopped the onions');
    const care = await rpc(U[2], 'shift_care', shift);
    assert.equal(care[0].goals[0].strategies[0].entry.rating, 4);
    assert.equal((await one(`select count(*)::int n from public.care_entries where strategy_id = $1`, [strategy])).n, 1);
    await rpc(U[2], 'record_care_strategy', shift, strategy, null, null);
    assert.equal((await rpc(U[2], 'shift_care', shift))[0].goals[0].strategies[0].entry, null);
  });

  test('what was due: done, not done, missed and still to come', async () => {
    const past = async (n, outcome) => {
      const id = await book(client(8), day(-n), { worker_ids: [CG[2]], allow_overlap: true });
      await db.query(`update public.shifts set status = 'Completed' where id = $1`, [id]);
      if (outcome) await db.query(`insert into public.care_entries (plan_id, client_id, goal_id, task_id, kind, name, shift_id, outcome) values ($1, $2, $3, $4, 'task', 'Dinner', $5, $6)`, [plan, client(8), goal, task, id, outcome]);
    };
    await past(2, 'done'); await past(3, 'not_done'); await past(4); await past(25, 'done'); // the last is from before the task existed
    const due = await rpc(OFFICE, 'care_due', day(-29), today, plan);
    assert.deepEqual(due.map((x) => [x.on_date, x.result, x.n]), [[day(-4), 'missed', 1], [day(-3), 'not_done', 1], [day(-2), 'done', 1], [today, 'pending', 1]]);
    assert.equal((await rows(OFFICE, 'client_health')).find((r) => r.client_id === client(8)).tasks_missed, 1);
    await rejects(rpc(U[0], 'care_due', day(-9), today, null), /forbidden/);
  });

  test('strategies follow a goal: copied with a plan, protected, gone once achieved', async () => {
    await rejects(as(db, OFFICE, () => db.query(`delete from public.care_plan_goals where id = $1`, [goal])), /remove the (tasks|strategies)/);
    const copy = await rpc(OFFICE, 'save_care_plan', { client_id: client(8), title: 'Next', start_date: day(61), end_date: day(90), copy_active: true });
    assert.equal((await one(`select count(*)::int n from public.care_plan_strategies where plan_id = $1`, [copy])).n, 1);
    await db.query(`update public.care_plan_goals set achieved_on = $2 where id = $1`, [goal, day(-1)]);
    const care = await rpc(U[2], 'shift_care', shift);
    assert.deepEqual([care[0].goals.length, care[0].tasks.length], [0, 0]);
    await rejects(rpc(U[2], 'record_care_strategy', shift, strategy, 3, null), /no longer part/);
  });
});
