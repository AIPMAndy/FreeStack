import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { isOwner } from '../template/src/admin/auth.ts'
import { adminRoute } from '../template/src/admin/route.ts'
import { readReport } from '../template/src/admin/report.ts'
import { host, registration, statsDouble } from '../template/tests/admin-stats.ts'
import { fixture, origin, seedIdentity } from '../modules/commerce/commerce/tests/fixture.ts'
import * as accounts from '../modules/commerce/src/commerce/accounts.ts'

const fakeOwner = 'private-owner@example.test'
const base = { A7S_DOMAIN:host, A7S_SITE_ID:registration.id, A7S_OWNER_EMAIL:fakeOwner }
const environment = () => ({ ...base, A7S_STATS_API_KEY:crypto.randomUUID() })
const now = new Date('2026-03-08T15:03:00Z')

// Substitute Vite's build-time imports for the server dispatch tests.
// No HTTP listener, Worker account, or real external requests.
const hooks = registerHooks({
  resolve(id, context, next) {
    if (id === '@tanstack/react-start/server-entry') return {
      url:'data:text/javascript,export default {}', shortCircuit:true,
    }
    if (id.startsWith('.') && !/\.\w+(\?raw)?$/.test(id)) {
      return next(id + (id === './features' ? '/index.ts' : '.ts'), context)
    }
    return next(id, context)
  },
  load(url, context, next) {
    if (url.endsWith('?raw')) return {
      format:'module', shortCircuit:true, source:'export default ' + JSON.stringify(readFileSync(new URL(url),'utf8')),
    }
    if (url.endsWith('/features/index.ts')) return {
      format:'module', shortCircuit:true, source:"export const installed = key => key === 'a7s'",
    }
    if (url.endsWith('/src/server.ts')) return {
      format:'module-typescript', shortCircuit:true, source:readFileSync(new URL(url),'utf8')
        .replaceAll('import.meta.env.DEV','false')
        .replace("import.meta.glob('./commerce/accounts.ts', { eager: true })",
          "{ accounts: await import('../../modules/commerce/src/commerce/accounts.ts') }")
        .replace(/import\.meta\.glob\([^)]*\)/g, '{}'),
    }
    return next(url, context)
  },
})
const { default: worker } = await import('../template/src/server.ts')
hooks.deregister()

test('only the explicitly designated personal session may read config, page and API', async () => {
  const { sqlite, env } = fixture()
  const owner = await seedIdentity(sqlite,'owner')
  const member = await seedIdentity(sqlite,'member')
  sqlite.prepare('UPDATE starter_users SET login_hash = ? WHERE id = ?')
    .run(await accounts.emailFingerprint(env, fakeOwner), owner.context.userId)
  Object.assign(env, { A7S_ADMIN_AUTH:'account', A7S_DOMAIN:new URL(origin).hostname, A7S_OWNER_EMAIL:fakeOwner })
  async function status(cookie, allowed) {
    const get = path => worker.fetch(new Request(origin + path, { headers: { Cookie:cookie } }), env)
    const config = await (await get('/api/config')).json()
    assert.equal(config.canAdmin, allowed || undefined)
    assert.equal(JSON.stringify(config).includes(fakeOwner), false)
    for (const path of ['/admin', '/api/admin/analytics?days=7']) {
      const response = await get(path)
      assert.equal(response.status, allowed ? 200 : 403)
      assert.match(response.headers.get('Cache-Control'),/no-store/)
      const text = await response.text()
      if (path.startsWith('/api/') && allowed) assert.deepEqual(JSON.parse(text), { status:'setup' })
      for (const privateValue of [fakeOwner, owner.context.credential, env.COMMERCE_AUTH_SECRET]) {
        assert.equal(text.includes(privateValue), false)
      }
    }
  }
  await status(owner.cookie,true)
  // B3 integrated check: deny owner access whenever email_verified equals 0 (including unverified password signups)
  sqlite.prepare('UPDATE starter_users SET email_verified = 0 WHERE id = ?').run(owner.context.userId)
  await status(owner.cookie,false)
  sqlite.prepare('UPDATE starter_users SET email_verified = 1 WHERE id = ?').run(owner.context.userId)
  await status(owner.cookie,true)
  await status(member.cookie,false)
  await status('launch_demo=fake; role=owner',false)
  const req = new Request(origin + '/admin', { headers:{ Cookie:owner.cookie } })
  for (const change of [{ COMMERCE_MODE:'live' },{ COMMERCE_ORIGIN:'https://elsewhere.example.test' },
    { MEDIA_OWNER_MODE:'true' },{ OFFICIAL_DEMO:'true' },{ TEST_PROTECTION:'true' },{ COMMERCE_LOCAL_PREVIEW:'true' },
    { A7S_ADMIN_AUTH:'access' },{ DEMO_MODE:'true' },{ A7S_OWNER_EMAIL:undefined }]) {
    assert.equal(await isOwner(req,{...env,...change},accounts),false)
  }
  await accounts.createTeam(env.COMMERCE_DB,owner.context,'a'.repeat(64))
  sqlite.prepare("UPDATE starter_sessions SET account_id=(SELECT id FROM starter_accounts WHERE kind='team' LIMIT 1) WHERE user_id=?")
    .run(owner.context.userId)
  await status(owner.cookie,false)
  sqlite.prepare('DELETE FROM starter_sessions').run()
  await status(owner.cookie,false)
  sqlite.close()
})

test('Access validates signature, audience, lifetime, issuer, domain and owner, including config cookie', async t => {
  const keys = generateKeyPairSync('rsa',{modulusLength:2048})
  const env = { ...environment(), A7S_ADMIN_AUTH:'access', A7S_ACCESS_AUD:'b'.repeat(64), A7S_ACCESS_TEAM:'private-fixture' }
  const issuer = 'https://' + env.A7S_ACCESS_TEAM + '.cloudflareaccess.com'
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
  const exp = Math.floor(Date.now()/1000) + 600
  function token(override = {}, k = keys.privateKey) {
    const header = encode({ alg:'RS256',kid:'one' })
    const payload = encode({ type:'app', email:fakeOwner, aud:[env.A7S_ACCESS_AUD], iss:issuer, exp,...override })
    const data = header + '.' + payload
    return data + '.' + sign('RSA-SHA256',Buffer.from(data),k).toString('base64url')
  }
  const get = async (url, init) => {
    if (String(url) === issuer + '/cdn-cgi/access/certs') {
      assert.equal(init.redirect, 'error')
      return Response.json({keys:[{...keys.publicKey.export({format:'jwk'}),kid:'one'}]})
    }
    return statsDouble()(url,init)
  }
  t.mock.method(globalThis,'fetch',get)
  const request = (jwt, path='/admin', origin='https://' + host) =>
    new Request(origin + path,{headers:{'Cf-Access-Jwt-Assertion':jwt}})
  assert.equal((await adminRoute(request(token()),env,'','')).status,200)
  const studio = await adminRoute(request(token()), {
    ...env, MEDIA_OWNER_MODE:'true', DEMO_MODE:'false', COMMERCE_DB:{},
  }, '', '', accounts)
  assert.equal(studio.status, 200)
  assert.match(await studio.text(), /"directory":false/)
  assert.equal(await isOwner(request(token()), { ...env, OFFICIAL_DEMO:'true' }), false)
  for (const invalid of [token({iss:issuer+'/'}),token({aud:['other']}),token({type:'org'}),token({exp:0}),
    token({nbf:exp}),token({email:'another@example.test'}),'x.y.z',token({},generateKeyPairSync('rsa',{modulusLength:2048}).privateKey)]) {
    assert.equal(await isOwner(request(invalid),env),false)
  }
  assert.equal(await isOwner(request(token(),'/admin','http://'+host),env),false)
  assert.equal(await isOwner(request(token(),'/admin','https://other.'+host),env),false)
  const guestConfig = await worker.fetch(new Request('https://'+host+'/api/config'),env)
  const guest = await guestConfig.json()
  assert.equal(guest.adminSignIn,true)
  assert.equal(guest.canAdmin,undefined)
  assert.equal((await worker.fetch(new Request('https://'+host+'/admin'),env)).status,403)
  const config = await worker.fetch(new Request('https://'+host+'/api/config',{headers:{ Cookie:'CF_Authorization='+token() }}),env)
  assert.equal((await config.json()).canAdmin,true)
  const api = '/api/admin/analytics'
  for (const suffix of ['?days=6','?days=7&days=7','?siteId=other','?domain=other','?share=none']) {
    assert.equal((await worker.fetch(request(token(),api+suffix),env)).status,400)
  }
  const report = await worker.fetch(request(token(),api),env)
  assert.equal(report.status,200)
  assert.equal((await report.json()).status,'ok')
  const cross = request(token(),api)
  cross.headers.set('Origin','https://other.example.test')
  assert.equal((await worker.fetch(cross,env)).status,403)
  assert.equal((await worker.fetch(request('broken',api),env)).status,403)
})

test('exact site-local ranges, occurrences vs filtered period visitors, redaction, provenance and cache', async () => {
  const env = { ...environment(), DEMO_MODE:'false', A7S_LIVE_VERIFIED_FROM:'2026-03-01' }
  const urls = []
  const get = statsDouble('revenue',(url, init) => {
    assert.equal(url.origin,'https://a7s.ai')
    assert.equal(init.method,'GET')
    assert.equal(init.redirect,'error')
    assert.equal(init.headers.Authorization === 'Bearer ' + env.A7S_STATS_API_KEY,true)
    assert.match(url.pathname,/^\/api\/sites(\/st_Mixed\/stats\/(breakdown|ai-readers|top|timeseries))?$/)
    urls.push(url)
  })
  const data = await readReport(env,7,get,now)
  assert.equal(data.status,'ok')
  assert.deepEqual(data.period,{from:'2026-03-02',to:'2026-03-08'})
  assert.deepEqual(data.previous,{from:'2026-02-23',to:'2026-03-01'})
  assert.deepEqual(data.issues,[])
  assert.equal(data.sections.downloads.human,119)
  assert.equal(data.sections.recipients,84)
  assert.equal(data.sections.bots,28)
  assert.equal(data.current.usd,423.2)
  assert.equal(data.sections.completed.human,14)
  assert.ok(urls.some(u=>u.pathname.endsWith('top') && u.searchParams.get('filter') === 'event:is:asset_download_success' &&
    u.searchParams.get('lens') === 'human'))
  assert.ok(urls.some(u=>u.searchParams.getAll('filter').join(',') ===
    'event:is:studio_render_completed,prop_key:is:real_completion_v1,prop_key:is_not:mode'))
  for (const value of [env.A7S_STATS_API_KEY,'forbidden','another.example.test','st_Other','st_Mixed',fakeOwner]) {
    assert.equal(JSON.stringify(data).includes(value),false)
  }
  const calls = urls.length
  assert.ok(calls <= 19)
  assert.equal((await readReport(env,7,get,new Date(+now+29000))).cached,true)
  assert.equal(urls.length,calls+1)
  assert.equal((await readReport(env,7,statsDouble('401'),now)).status,'credential')
  assert.equal((await readReport(env,7,get,new Date(+now+30000))).cached,false)
  for (const patch of [{DEMO_MODE:'true'},{A7S_LIVE_VERIFIED_FROM:'2026-03-03'}]) {
    const restricted = await readReport({...env,...patch},7,statsDouble(),now)
    assert.equal(restricted.sections.completed,undefined)
    assert.equal(restricted.current.usd,null)
  }
})

test('malformed, incomplete, quota, expired, mismatched and daily reports fail closed', async () => {
  const noRead = async () => { throw new Error('unexpected network') }
  assert.equal((await readReport(base,7,noRead,now)).status,'setup')
  for (const id of ['..','a/b','a?b','%2e']) {
    assert.equal((await readReport({...environment(), A7S_SITE_ID:id},7,noRead,now)).status,'invalid')
  }
  for (const [variant,expected] of [['401','credential'],['403','scope'],['404','scope'],['429','limited'],
    ['504','unavailable'],['wrongHost','scope'],['wrongDate','scope'],['wrongTime','scope'],['wrongSite','scope'],['duplicate','scope']]) {
    const data = await readReport(environment(),14,statsDouble(variant),now)
    assert.equal(data.status,expected)
    assert.equal(data.current,undefined)
    if (expected === 'limited') assert.equal(data.retry,11)
  }
  for (const variant of ['empty','partial','missing','daily','conflict']) {
    const data = await readReport(environment(),30,statsDouble(variant),now)
    assert.equal(data.status,'ok')
    if (variant === 'empty') assert.equal(data.current.visitors,0)
    if (variant === 'partial') assert.ok(data.issues.includes('unavailable'))
    if (variant === 'missing' || variant === 'conflict') assert.equal(data.sections.recipients,undefined)
    if (variant === 'daily') {
      assert.equal(data.daily,true)
      assert.equal(data.sections.downloads,undefined)
    }
  }
})

test('admin HTML rejects admin_agent principals and /api/events/track enforces rate limits', async t => {
  const { registerAdminAgentAuthenticator } = await import('../template/src/admin/auth.ts')
  t.after(() => registerAdminAgentAuthenticator(null))

  registerAdminAgentAuthenticator(async () => ({
    kind: 'admin_agent',
    actorId: 'agent:bot1',
    agentId: 'bot1',
    keyId: 'k1',
    capabilities: new Set(['admin.access', 'admin.analytics.read']),
    policy: {
      maxCreditsPerAdjust: 10,
      maxCreditsPerDay: 50,
      maxBansPerHour: 0,
      readRateLimitPerMin: 60,
      writeRateLimitPerMin: 5,
      requireApprovalFor: [],
      approvalTtlSeconds: 3600,
      readOnlyMode: true,
    },
  }))

  const env = { ...environment(), DEMO_MODE: 'false', RATE_LIMIT_MEDIA_API_MAX: '1', RATE_LIMIT_MEDIA_API_WINDOW: '60' }
  const htmlRes = await worker.fetch(
    new Request('https://' + host + '/admin', { headers: { Authorization: 'Bearer a7s_adm_bot1' } }),
    env,
  )
  assert.equal(htmlRes.status, 403)

  const makeTrackReq = () =>
    new Request('https://' + host + '/api/events/track', {
      method: 'POST',
      headers: {
        Origin: 'https://' + host,
        'CF-Connecting-IP': '198.51.100.77',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ event: 'pricing_viewed' }),
    })
  const first = await worker.fetch(makeTrackReq(), env)
  assert.notEqual(first.status, 429)
  const second = await worker.fetch(makeTrackReq(), env)
  assert.equal(second.status, 429)
  assert.ok(second.headers.get('Retry-After'))
})
