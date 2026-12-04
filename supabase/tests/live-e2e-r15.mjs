// Live end-to-end check for round 15 against the real project: activity log, shift templates,
// next-day blocks and the shift clock. Sleepover auto clock-over is covered by the DB tests (it needs an org setting).
// Creates temporary accounts, a client, a template and shifts, and deletes all of it at the end.
// Never changes organisation settings and never notifies real office users.
//   node supabase/tests/live-e2e-r15.mjs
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
const made = { users: [], clients: [], templates: [] };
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
  const col = await admin.from('shift_templates').select('id').limit(1);
  check(!col.error, 'round 15 tables exist on the live database', col.error?.message);

  const office = await person('office', 'Olive');
  const w1 = await person('caregiver', 'Wanda');
  const c = await office.db.from('clients').insert({ first_name: 'Ada', last_name: tag, address: '1 Test St', state: 'NSW' }).select('id').single();
  if (c.error) throw new Error(`client: ${c.error.message}`);
  made.clients.push(c.data.id);
  const fam = (await admin.from('support_families').select('family_key').limit(1).single()).data?.family_key;

  // --- activity log
  await office.db.from('clients').update({ phone: '0400 111 222' }).eq('id', c.data.id);
  const feed = await office.db.rpc('activity_feed', { p_entity: 'client', p_entity_id: c.data.id });
  const upd = (feed.data ?? []).find((r) => r.action === 'client_updated');
  check(!feed.error && upd?.user_name === 'Olive E2E' && upd?.meta?.changes?.phone?.[1] === '0400 111 222', 'the activity log records who changed the client and what', feed.error?.message ?? JSON.stringify(feed.data?.[0]));
  check((feed.data ?? []).some((r) => r.action === 'client_created'), 'adding the client was logged too');
  const nope = await w1.db.rpc('activity_feed', {});
  check(!!nope.error, 'staff cannot read the activity log');
  const del = await office.db.from('activity_log').delete().eq('entity_id', c.data.id).select('id');
  check((del.data ?? []).length === 0, 'nobody can delete log entries from the app');

  // --- templates
  const body = { billing: 'standard', clientIds: [c.data.id], workerIds: [w1.cg], blocks: [{ start_time: '09:00', end_time: '12:00' }] };
  const t = await office.db.from('shift_templates').insert({ name: `E2E ${tag}`, description: tag, body }).select('id').single();
  check(!t.error, 'office saved a shift template', t.error?.message);
  made.templates.push(t.data?.id);
  const dup = await office.db.from('shift_templates').insert({ name: `e2e ${tag}`, body: {} });
  check(!!dup.error, 'template names are unique');
  const used = await office.db.rpc('use_shift_template', { p_id: t.data?.id });
  check(!used.error, 'using a template is counted', used.error?.message);
  const seen = await w1.db.from('shift_templates').select('id');
  check((seen.data ?? []).length === 0, 'staff cannot see templates');

  // --- evening, sleepover and the morning after in one go
  const ymd = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
  const cr = await office.db.rpc('create_shifts', { p: { client_ids: [c.data.id], worker_ids: [w1.cg], support_family: fam, date: ymd, blocks: [
    { start_time: '17:00', end_time: '22:00' }, { start_time: '22:00', end_time: '06:00', is_sleepover: true }, { start_time: '06:00', end_time: '09:00', next_day: true },
  ] } });
  check(!cr.error && cr.data?.shift_ids?.length === 3, 'created a three-shift sleepover night', cr.error?.message);
  const sh = (await admin.from('shifts').select('start_time, end_time').in('id', cr.data?.shift_ids ?? []).order('start_time')).data ?? [];
  check(sh.length === 3 && sh[0].end_time === sh[1].start_time && sh[1].end_time === sh[2].start_time, 'the three shifts connect end to start');
  check(sh.length === 3 && new Date(sh[2].start_time) - new Date(sh[0].start_time) === 13 * 3_600_000, 'the morning shift lands on the next day');

  // --- shift clock
  const clock = await office.db.rpc('run_shift_clock');
  check(!clock.error && typeof clock.data?.changeovers === 'number', 'the shift clock runs', clock.error?.message);
} catch (e) {
  failed++;
  console.log('  FAIL unexpected:', e.message ?? e);
} finally {
  const shiftIds = ((await admin.from('shift_clients').select('shift_id').in('client_id', made.clients)).data ?? []).map((r) => r.shift_id);
  if (shiftIds.length) {
    await admin.from('activity_log').delete().in('shift_id', shiftIds);
    await admin.from('shifts').delete().in('id', shiftIds);
  }
  if (made.templates.length) await admin.from('shift_templates').delete().in('id', made.templates.filter(Boolean));
  await admin.from('clients').delete().in('id', made.clients);
  const audit = [...made.clients, ...made.templates.filter(Boolean)];
  for (const id of made.users) {
    await admin.from('notifications').delete().eq('user_id', id);
    await admin.from('email_outbox').delete().eq('user_id', id);
    await admin.from('legal_acceptances').delete().eq('profile_id', id);
    await admin.from('caregivers').delete().eq('user_id', id);
    await admin.from('profiles').delete().eq('id', id);
    await admin.auth.admin.deleteUser(id);
    audit.push(id);
  }
  // the test's own audit trail: rows about its records, and rows written by its accounts
  await admin.from('activity_log').delete().in('entity_id', audit);
  await admin.from('activity_log').delete().in('user_id', made.users);
  const left = await Promise.all([
    admin.from('clients').select('id', { count: 'exact', head: true }).eq('last_name', tag),
    admin.from('profiles').select('id', { count: 'exact', head: true }).like('email', `${tag}-%`),
    admin.from('shift_templates').select('id', { count: 'exact', head: true }).eq('description', tag),
    admin.from('activity_log').select('id', { count: 'exact', head: true }).in('entity_id', audit),
  ]);
  const remaining = left.reduce((a, r) => a + (r.count ?? 0), 0);
  console.log(remaining === 0 ? '  ok   all test data removed' : `  WARN ${remaining} test row(s) remain`);
  console.log(failed ? `${failed} check(s) FAILED` : 'LIVE CHECK PASSED');
  process.exit(failed ? 1 : 0);
}
