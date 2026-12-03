// Live end-to-end check for round 14 against the real project: the house planner and billing modes,
// suggestions for a new shift, overtime and bonus pay, company vehicles and the travel review.
// Creates temporary accounts, a house, residents, a vehicle and shifts, and deletes all of it at the end.
// Never changes organisation settings and never notifies real office users.
//   node supabase/tests/live-e2e-r14.mjs
import { createClient } from '@supabase/supabase-js';
import { config } from 'dotenv';
config({ path: '.env.local' });

const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL;
const KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const opts = { auth: { persistSession: false, autoRefreshToken: false } };
const admin = createClient(URL_, process.env.SUPABASE_SERVICE_ROLE_KEY, opts);
let failed = 0;
const check = (cond, m, extra) => { if (cond) console.log('  ok  ', m); else { failed++; console.log('  FAIL', m, extra ?? ''); } };
const tag = `e2e${Date.now()}`;
const PASS = `E2e-${Math.random().toString(36).slice(2)}-9x!`;
const made = { users: [], clients: [], sites: [], vehicles: [] };
const ymd = (days) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

async function person(role, first) {
  const email = `${tag}-${first.toLowerCase()}@carehub-test.invalid`;
  const { data, error } = await admin.auth.admin.createUser({ email, password: PASS, email_confirm: true });
  if (error) throw new Error(`createUser: ${error.message}`);
  made.users.push(data.user.id);
  const p = await admin.from('profiles').insert({ id: data.user.id, email, first_name: first, last_name: 'E2E', role });
  if (p.error) throw new Error(`profile: ${p.error.message}`);
  let cg = null;
  if (role === 'caregiver') {
    const c = await admin.from('caregivers').insert({ user_id: data.user.id, name: `${first} E2E`, email, worker_level: 'level_2' }).select('id').single();
    if (c.error) throw new Error(`caregiver: ${c.error.message}`);
    cg = c.data.id;
  }
  const client = createClient(URL_, KEY, opts);
  const si = await client.auth.signInWithPassword({ email, password: PASS });
  if (si.error) throw new Error(`sign in ${first}: ${si.error.message}`);
  return { id: data.user.id, cg, db: client };
}

try {
  const col = await admin.from('shifts').select('billing').limit(1);
  check(!col.error, 'round 14 columns exist on the live database', col.error?.message);

  const site = await admin.from('sites').insert({ name: `E2E House ${tag}`, kind: 'sil_home', address: '1 Test St' }).select('id').single();
  if (site.error) throw new Error(`site: ${site.error.message}`);
  made.sites.push(site.data.id);
  const office = await person('office', 'Olive');
  const w1 = await person('caregiver', 'Wanda');

  const res = [];
  for (const n of ['Ada', 'Ben']) {
    const c = await office.db.from('clients').insert({ first_name: n, last_name: tag, address: '1 Test St', state: 'NSW', site_id: site.data.id }).select('id').single();
    if (c.error) throw new Error(`client: ${c.error.message}`);
    made.clients.push(c.data.id); res.push(c.data.id);
  }
  const fam = (await admin.from('support_families').select('family_key').limit(1).single()).data?.family_key;
  check(!!fam, 'the price guide has a support family to bill with');

  // --- house planner
  const day = ymd(35);
  const plan = (dry) => office.db.rpc('plan_house_roster', { p: {
    site_id: site.data.id, client_ids: res, from: day, to: day, dry_run: dry,
    blocks: [
      { start: '06:00', end: '18:00', label: 'Day', staff: 2, support_family: fam },
      { start: '18:00', end: '06:00', label: 'Night', staff: 1, support_family: fam },
    ] } });
  const dry = await plan(true);
  check(!dry.error && dry.data?.billing === 2 && dry.data?.cover === 2 && dry.data?.staff_hours === 36, 'planner preview: 2 billing, 2 cover, 36 staff hours', dry.error?.message ?? JSON.stringify(dry.data));
  const run = await plan(false);
  check(!run.error && run.data?.shift_ids?.length === 4, 'planned the house day', run.error?.message);
  const again = await plan(true);
  check(again.data?.duplicates === 4 && again.data?.billing === 0, 're-running finds it already planned', JSON.stringify(again.data));
  const bill = (await office.db.from('shifts').select('id, required_workers').eq('client_id', res[0]).eq('billing', 'billing').single()).data;
  check(bill?.required_workers === 0, 'billing shifts need nobody');
  const parts = await office.db.from('shift_splits').select('id').eq('shift_id', bill?.id);
  check((parts.data ?? []).length === 2, 'the billing shift is split into the day\'s blocks');
  const addW = await office.db.rpc('add_shift_worker', { p_shift: bill?.id, p_caregiver: w1.cg });
  check(!!addW.error && /billing_only/.test(addW.error.message), 'nobody can be put on a billing shift');
  const chk = await office.db.rpc('house_check', { p_site: site.data.id, p_from: day, p_to: day });
  check(!chk.error && chk.data?.[0]?.residents === 2 && chk.data?.[0]?.cover_needed === 36 && chk.data?.[0]?.uncovered === 1440, 'house check: 2 residents, 36 staff hours needed, all uncovered', chk.error?.message ?? JSON.stringify(chk.data));
  const seen = await w1.db.from('shifts').select('id').in('id', run.data?.shift_ids ?? []);
  check((seen.data ?? []).length === 0, 'staff do not see the house shifts they are not on');

  // --- suggestions for a shift not saved yet
  const start = new Date(`${ymd(36)}T10:00:00+10:00`).toISOString();
  const end = new Date(`${ymd(36)}T12:00:00+10:00`).toISOString();
  const sg = await office.db.rpc('suggest_staff_for', { p_start: start, p_end: end, p_clients: res, p_limit: 50 });
  check(!sg.error && (sg.data ?? []).some((r) => r.caregiver_id === w1.cg), 'Wanda is suggested for a free slot', sg.error?.message);
  const nope = await w1.db.rpc('suggest_staff_for', { p_start: start, p_end: end });
  check(!!nope.error, 'staff cannot ask for suggestions');

  // --- overtime and bonus
  const cr = await office.db.rpc('create_shifts', { p: { client_ids: [res[0]], worker_ids: [w1.cg], support_family: fam, date: ymd(37), blocks: [{ start_time: '09:00', end_time: '11:00' }] } });
  check(!cr.error, 'office created a shift with Wanda on it', cr.error?.message);
  const sid = cr.data?.shift_ids?.[0];
  const base = Number((await office.db.rpc('compute_worker_pay', { p_shift: sid, p_caregiver: w1.cg, p_hours: 2 })).data);
  await admin.from('shifts').update({ bonus_amount: 25 }).eq('id', sid);
  const ot = await office.db.rpc('set_worker_overtime', { p_shift: sid, p_caregiver: w1.cg, p_on: true });
  check(!ot.error, 'office tagged Wanda\'s hours as overtime', ot.error?.message);
  const pct = Number((await admin.from('settings_payroll').select('overtime_percent').limit(1).single()).data?.overtime_percent ?? 50);
  const pay = Number((await office.db.rpc('compute_worker_pay', { p_shift: sid, p_caregiver: w1.cg, p_hours: 2 })).data);
  check(Math.abs(pay - (Math.round((base * (1 + pct / 100) + 25) * 100) / 100)) < 0.02, `pay = base x ${1 + pct / 100} + $25 bonus`, `${base} -> ${pay}`);

  // --- vehicles and travel
  const v = await office.db.from('vehicles').insert({ rego: `E2E${String(Date.now()).slice(-5)}`, description: tag, rego_expiry: ymd(400) }).select('id').single();
  check(!v.error, 'office added a company vehicle', v.error?.message);
  made.vehicles.push(v.data?.id);
  const own = await w1.db.rpc('log_trip', { p_shift: sid, p_kind: 'to_shift', p_km: 10, p_minutes: 15 });
  const van = await w1.db.rpc('log_trip', { p_shift: sid, p_kind: 'in_shift', p_km: 8, p_vehicle_id: v.data?.id });
  check(!own.error && !van.error, 'Wanda logged an own-car trip and a company vehicle trip', own.error?.message ?? van.error?.message);
  const trips = (await admin.from('mileage').select('id, vehicle_id, reimburse_amount').in('id', [own.data, van.data])).data ?? [];
  check(trips.find((t) => t.id === van.data)?.reimburse_amount == 0 && Number(trips.find((t) => t.id === own.data)?.reimburse_amount) > 0, 'only the own-car trip is paid back');
  const direct = await w1.db.from('mileage').insert({ caregiver_id: w1.cg, distance: 999, date: ymd(37) });
  check(!!direct.error, 'staff can\'t write trips directly, only through the app');
  const fix = await office.db.rpc('correct_trip', { p_id: own.data, p_km: 12, p_reason: 'Map shows 12 km' });
  check(!fix.error, 'office corrected a trip with a reason', fix.error?.message);
  const rv = await office.db.rpc('travel_review', { p_from: ymd(37), p_to: ymd(37) });
  const mine = (rv.data ?? []).filter((t) => t.caregiver_id === w1.cg);
  check(!rv.error && mine.length === 2 && mine.find((t) => t.id === own.data)?.flags?.includes('corrected'), 'the travel review shows both trips and the correction', rv.error?.message);
} catch (e) {
  failed++;
  console.log('  FAIL unexpected:', e.message ?? e);
} finally {
  const shiftIds = ((await admin.from('shift_clients').select('shift_id').in('client_id', made.clients)).data ?? []).map((r) => r.shift_id);
  const all = [...new Set([...shiftIds, ...(((await admin.from('shifts').select('id').in('client_id', made.clients)).data ?? []).map((r) => r.id))])];
  if (all.length) {
    await admin.from('mileage').delete().in('shift_id', all);
    await admin.from('activity_log').delete().in('shift_id', all);
    await admin.from('shifts').delete().in('id', all);
  }
  await admin.from('clients').delete().in('id', made.clients);
  for (const id of made.users) {
    await admin.from('activity_log').delete().eq('user_id', id);
    await admin.from('email_outbox').delete().eq('user_id', id);
    await admin.from('notifications').delete().eq('user_id', id);
    await admin.from('legal_acceptances').delete().eq('profile_id', id);
    await admin.from('caregivers').delete().eq('user_id', id);
    await admin.from('profiles').delete().eq('id', id);
    await admin.auth.admin.deleteUser(id);
  }
  if (made.vehicles.length) await admin.from('vehicles').delete().in('id', made.vehicles.filter(Boolean));
  await admin.from('sites').delete().in('id', made.sites);
  const left = await Promise.all([
    admin.from('clients').select('id', { count: 'exact', head: true }).eq('last_name', tag),
    admin.from('profiles').select('id', { count: 'exact', head: true }).like('email', `${tag}-%`),
    admin.from('sites').select('id', { count: 'exact', head: true }).like('name', `%${tag}%`),
    admin.from('vehicles').select('id', { count: 'exact', head: true }).eq('description', tag),
  ]);
  const remaining = left.reduce((a, r) => a + (r.count ?? 0), 0);
  console.log(remaining === 0 ? '  ok   all test data removed' : `  WARN ${remaining} test row(s) remain`);
  console.log(failed ? `${failed} check(s) FAILED` : 'LIVE CHECK PASSED');
  process.exit(failed ? 1 : 0);
}
