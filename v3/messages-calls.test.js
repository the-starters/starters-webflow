const test = require('node:test')
const assert = require('node:assert/strict')
const { isBrand, selection, createController } = require('./messages-calls')
const { selectBookableConfigurations } = require('./free-call-booking')
const brand = { id: 'mem_brand', planConnections: [{ planId: 'pln_new-paid-plan-463h04ph', active: true, status: 'ACTIVE' }] }
const starter = { id: 'mem_starter', planConnections: [{ planId: 'pln_dorxata-test-free-plan-dvcg0k8o', active: true, status: 'ACTIVE' }] }
const event = (id = 'a') => ({ conversation: { id }, others: [{ id: 'mem_' + id }] })
const result = types => ({ configs: types.map(type => ({ is_paid: type === 'paid' })) })
const deferred = () => { let resolve, reject; const promise = new Promise((r, j) => { resolve = r; reject = j }); return { promise, resolve, reject } }
function setup(overrides = {}) {
  const calls = { clear: 0, shown: [], opened: [], unavailable: [] }
  const controller = createController({ member: brand,
    unavailable: r => calls.unavailable.push(r), clear: () => calls.clear++, show: r => calls.shown.push(r),
    discover: async () => result(['free']), open: async r => { calls.opened.push(r); return true },
    ...overrides,
  })
  return { controller, calls }
}
test('only known active Brand plans admit scheduling', () => {
  assert.equal(isBrand(brand), true)
  for (const member of [starter, null, { planConnections: [] }, {customFields:{'brands-dashboard-url':'/brand-dashboard'}},
    { planConnections: [{planId:'unknown',active:true}] },
    { planConnections: [{planId:'pln_new-paid-plan-463h04ph',active:false}] },
    {planConnections:[...brand.planConnections,...starter.planConnections]}]) assert.equal(isBrand(member), false)
  assert.equal(isBrand({planConnections:[{planId:'pln_free-plan-f6kn0dxz',status:'ACTIVE'}]}), true)
})
test('plan status controls paid Brand scheduling regardless of the active flag', async () => {
  for (const status of ['ACTIVE', 'TRIALING', 'CANCELED', 'REQUIRES_PAYMENT', 'PAST_DUE', 'PENDING', undefined]) {
    for (const active of [true, false, undefined]) {
      const eligible = status === 'ACTIVE' || status === 'TRIALING'
      const member = { id: brand.id, planConnections: [{ planId: 'pln_new-paid-plan-463h04ph', status, active }] }
      let discoveries = 0
      const { controller, calls } = setup({ member, discover: async () => { discoveries++; return result(['free']) } })
      await controller.select(event())
      await controller.open()
      const label = `${status}, active=${active}`
      assert.equal(isBrand(member), eligible, label)
      assert.equal(calls.shown.length, Number(eligible), label)
      assert.equal(calls.opened.length, Number(eligible), label)
      assert.equal(discoveries, eligible ? 2 : 0, label)
    }
  }
})
test('selection requires one other member and a selected conversation', () => {
  assert.deepEqual(selection(event(), brand.id), {conversationId:'a',memberId:'mem_a'})
  assert.equal(selection({others:[{id:'mem_a'}]}, brand.id), null)
  assert.equal(selection({...event(),others:[{id:'mem_a'},{id:'mem_b'}]},brand.id),null)
  assert.equal(selection({...event(),others:[{id:'bad'}]},brand.id),null)
  assert.deepEqual(selection({conversation:{id:'x',participants:{mem_brand:{},mem_a:{}}}},brand.id),{conversationId:'x',memberId:'mem_a'})
})
for (const types of [[],['free'],['paid'],['free','paid']]) {
  test('availability ' + (types.join('+') || 'neither'), async () => {
    const {controller,calls}=setup({discover:async()=>result(types)})
    await controller.select(event())
    assert.equal(calls.shown.length,types.length ? 1 : 0)
    assert.equal(calls.unavailable.length,types.length ? 0 : 1)
    await controller.open()
    assert.equal(calls.opened.length,types.length ? 1 : 0)
    if(types.length) assert.deepEqual(calls.opened[0].configs,result(types).configs)
  })
}
test('Starter never discovers or opens a call',async()=>{
  let reads=0
  const {controller,calls}=setup({member:starter,discover:async()=>{reads++;return result(['free'])}})
  await controller.select(event());await controller.open()
  assert.equal(reads,0);assert.equal(calls.shown.length,0);assert.equal(calls.opened.length,0)
})
test('late previous participant response cannot reveal a stale button',async()=>{
  const first=deferred()
  const {controller,calls}=setup({discover:t=>t.memberId==='mem_a'?first.promise:Promise.resolve(result(['paid']))})
  const a=controller.select(event('a'));await controller.select(event('b'))
  first.resolve(result(['free']));await a
  assert.equal(calls.clear,2);assert.deepEqual(calls.shown.map(r=>r.memberId),['mem_b'])
})
test('selection change cancels an in-flight entry recheck',async()=>{
  const next=deferred();let reads=0
  const {controller,calls}=setup({discover:()=>++reads===2?next.promise:Promise.resolve(result(['free']))})
  await controller.select(event('a'));const opening=controller.open()
  await controller.select(event('b'));next.resolve(result(['free']));await opening
  assert.equal(calls.opened.length,0)
})
test('disabled call stays visible at entry while failed reads clear the control',async()=>{
  for(const failure of [false,true]) {
    let reads=0
    const {controller,calls}=setup({discover:async()=>{if(++reads===1)return result(['free']);if(failure)throw Error('offline');return result([])}})
    await controller.select(event());assert.equal(await controller.open(),false)
    assert.equal(calls.opened.length,0);assert.equal(calls.clear,2)
    assert.equal(calls.unavailable.length,failure ? 0 : 1)
  }
})
test('rapid repeated clicks share one entry attempt',async()=>{
  const pending=deferred();let reads=0
  const {controller,calls}=setup({discover:()=>++reads===1?Promise.resolve(result(['free'])):pending.promise})
  await controller.select(event());const first=controller.open();assert.equal(await controller.open(),false)
  pending.resolve(result(['free']));await first;assert.equal(reads,2);assert.equal(calls.opened.length,1)
})
test('shared Hire admission rejects duplicate and cross-environment configurations',()=>{
  const free={active:true,config_id:'free',is_paid:false,price_cents:0,duration:30,data_environment:'production'}
  const paid={active:true,config_id:'paid',is_paid:true,price_cents:10000,duration:60,currency:'USD',data_environment:'production',payment_environment:'live'}
  assert.deepEqual(selectBookableConfigurations([paid,free],'www.thestarters.com'),[free,paid])
  assert.deepEqual(selectBookableConfigurations([free,{...free,config_id:'second'}],'www.thestarters.com'),[])
  assert.deepEqual(selectBookableConfigurations([paid,free],'the-starters-3-0.webflow.io'),[])
  assert.deepEqual(selectBookableConfigurations([{...paid,payment_environment:'test'}],'www.thestarters.com'),[])
})

test('native adapter routes both to chooser and single types directly, with no booking request',async t=>{
  const adapter=require('./messages-calls')
  for(const scenario of [['free','paid'],['free'],['paid'],[],'no-calendar','offline','missing-starter']) await t.test(Array.isArray(scenario)?scenario.join('+')||'neither':scenario,async()=>{
    const types=Array.isArray(scenario)?scenario:[]
    const visible=Array.isArray(scenario)||scenario==='no-calendar'
    const names=['document','location','addEventListener','lumos','__tsSchedulingAuthFetch','StartersPaidCallBrandPayment','StartersFreeCallBooking','StartersBookingSurfaceLifecycle','fetch']
    const previous=Object.fromEntries(names.map(n=>[n,global[n]]))
    function node(attrs={}) {
      return {attrs:{...attrs},style:{},listeners:{},textContent:'',
        setAttribute(k,v){this.attrs[k]=v},removeAttribute(k){delete this.attrs[k]},getAttribute(k){return this.attrs[k]??null},
        addEventListener(k,fn){this.listeners[k]=fn},querySelector(){return null},
        appendChild(child){this.child=child},contains(target){return target===this},
        getBoundingClientRect(){return {left:20,top:740,bottom:784,width:180,height:44}},
      }
    }
    const button=node(),trigger=node(),wrapper=node({'data-messages-call-hidden':''}),chooser=node(),popup=node()
    const opened=[], clicked=[], installed=[]
    const registry={
      'popup-booking-main':{el:chooser,open(){chooser.open=true;opened.push('chooser')},close(){chooser.open=false}},
      'popup-booking':{el:popup,open(){popup.open=true},close(){popup.open=false}},
    }
    const rows=['free','paid'].map(type=>{
      const row=node(),nearest=node(),cta=node({'data-type':type})
      cta.closest=()=>row;row.querySelector=()=>nearest
      cta.click=()=>{clicked.push(type);chooser.open=false;popup.open=true;if(cta.onclick)cta.onclick({preventDefault(){}})}
      return cta
    })
    wrapper.querySelector=()=>trigger;trigger.querySelector=()=>button
    let selected
    global.addEventListener=()=>{}
    global.document={createElement:()=>node(),body:node(),documentElement:{clientWidth:390,clientHeight:844},addEventListener(){},querySelector(s){return s==='[booking-button-wrapper]'?wrapper:s==='[popup-booking-main]'?chooser:s==='[popup-booking]'?popup:null},querySelectorAll(){return rows}}
    global.location={hostname:'www.thestarters.com'}
    global.lumos={modal:{list:registry}}
    global.__tsSchedulingAuthFetch=()=>{}
    global.StartersBookingSurfaceLifecycle={reset(){}}
    global.StartersFreeCallBooking={
      STARTER_PATH:'/starter',CONFIGS_PATH:'/configs',
      authenticatedRequest:async(path)=>{
        if(typeof scenario==='string') throw Object.assign(Error('lookup'),{status:scenario==='offline'?503:404,data:{message:scenario==='no-calendar'?'Bookable Starter calendar not found':'Starter not found'}})
        return path==='/starter'?({id:1,nylas_grant_id:'grant'}):types.map(type=>({config_id:type,is_paid:type==='paid',active:true,data_environment:'production',payment_environment:'live',currency:'USD',price_cents:type==='paid'?10000:0,duration:type==='paid'?60:30}))},
      selectBookableConfigurations:records=>selectBookableConfigurations(records,'www.thestarters.com'),
      installFreeBookingController(settings){installed.push(settings);return true},getNearestSlot:async()=>null,
    }
    global.StartersPaidCallBrandPayment={installPaidBookingController(settings){installed.push(settings);return true}}
    global.fetch=async()=>({ok:true,json:async()=>({starter_id:1,slug:'starter',items:types.map(type=>({type,public_available:true}))})})
    try {
      const controller=adapter.install({inbox:{onConversationSelected(fn){selected=fn}},member:{...brand,auth:{email:'brand@example.com'}},identity:{prefetch:async()=> 'starter'}})
      await selected({...event(),others:[{id:'mem_a',name:'Alex Chen'}]})
      assert.equal(wrapper.getAttribute('data-messages-call-hidden'),visible?null:'')
      assert.equal(button.getAttribute('aria-disabled'),visible&&!types.length ? 'true' : null)
      if (visible&&!types.length) {
        await button.listeners.click({preventDefault(){},stopPropagation(){}})
        assert.equal(global.document.body.child.style.display,'block')
        assert.equal(global.document.body.child.textContent,'This Starter isn’t accepting calls right now.')
        button.listeners.keydown({key:'Escape'})
        assert.equal(global.document.body.child.style.display,'none')
      }
      await controller.open();await new Promise(r=>setTimeout(r,20))
      assert.deepEqual(installed.map(settings=>settings.starterName),types.map(()=> 'Alex Chen'))
      assert.deepEqual(opened,types.length?['chooser']:[])
      assert.deepEqual(clicked,types.length===1?types:[])
      if(types.length) assert.equal(popup.getAttribute('data-booking-entry'),types.length===1?'direct':'chooser')
      assert.deepEqual(rows.filter(c=>c.closest().style.display==='block').map(c=>c.getAttribute('data-type')),types)
      await selected({conversation:null});assert.equal(wrapper.getAttribute('data-messages-call-hidden'),'')
      assert.equal(chooser.open||false,false);assert.equal(popup.open||false,false)
    } finally { for(const n of names) if(previous[n]===undefined)delete global[n];else global[n]=previous[n] }
  })
})

test('unavailable selection cannot open or leak across conversation changes',async()=>{
  let reads=0
  const {controller,calls}=setup({discover:async()=>{reads++;return result([])}})
  await controller.select(event('a'))
  assert.deepEqual(calls.unavailable.map(x=>x.memberId),['mem_a'])
  assert.equal(await controller.open(),false)
  assert.equal(reads,1)
  await controller.select({conversation:null})
  assert.equal(await controller.open(),false)
  assert.equal(calls.opened.length,0)
})
test('late unavailable result cannot replace a ready conversation',async()=>{
  const pending=deferred()
  const {controller,calls}=setup({discover:t=>t.memberId==='mem_a'?pending.promise:Promise.resolve(result(['free']))})
  const first=controller.select(event('a'))
  await controller.select(event('b'))
  pending.resolve(result([]));await first
  assert.equal(calls.unavailable.length,0)
  assert.deepEqual(calls.shown.map(x=>x.memberId),['mem_b'])
})

test('selection keeps the selected Starter name across participant representations', () => {
  for (const data of [
    { ...event(), others: [{ id: 'mem_brand', name: 'Brand' }, { id: 'mem_a', name: ' Alex Chen ' }] },
    { conversation: { id: 'a', participants: { mem_brand: { name: 'Brand' }, mem_a: { name: 'Alex Chen' } } } },
    { conversation: { id: 'a', participants: [{ id: 'mem_a', name: 'Alex Chen' }] } },
  ]) assert.deepEqual(selection(data, brand.id), { conversationId: 'a', memberId: 'mem_a', starterName: 'Alex Chen' })
  assert.deepEqual(selection({ ...event(), others: [{ id: 'mem_a', name: ' ' }] }, brand.id), { conversationId: 'a', memberId: 'mem_a' })
})

/* ---------- openFor: a call request card's Book (US-006) ---------- */

test('openFor waits for the first availability answer, then opens that chat', async () => {
  const first = deferred()
  let reads = 0
  const { controller, calls } = setup({ discover: () => ++reads === 1 ? first.promise : Promise.resolve(result(['free'])) })
  const selecting = controller.select(event('a'))
  assert.equal(await controller.open(), false)
  const opening = controller.openFor('a')
  first.resolve(result(['free']))
  assert.equal(await opening, 'opened')
  await selecting
  assert.deepEqual(calls.opened.map(r => r.conversationId), ['a'])
})

test('openFor refuses any chat but the selected one, before and after its answer', async () => {
  const first = deferred()
  const { controller, calls } = setup({ discover: () => first.promise })
  assert.equal(await controller.openFor('a'), 'other_chat')
  const selecting = controller.select(event('a'))
  assert.equal(await controller.openFor('b'), 'other_chat')
  first.resolve(result(['free']))
  await selecting
  for (const id of ['b', '', null, undefined]) assert.equal(await controller.openFor(id), 'other_chat')
  assert.equal(calls.opened.length, 0)
})

test('openFor stops waiting as soon as another chat is selected', async () => {
  const { controller, calls } = setup({ discover: t => t.memberId === 'mem_a' ? new Promise(() => {}) : Promise.resolve(result(['free'])) })
  controller.select(event('a'))
  const opening = controller.openFor('a')
  await controller.select(event('b'))
  assert.equal(await opening, 'other_chat')
  assert.equal(calls.opened.length, 0)
})

test('openFor keeps waiting when TalkJS selects the same chat again', async () => {
  const second = deferred()
  let reads = 0
  const { controller, calls } = setup({ discover: () => ++reads === 1 ? new Promise(() => {}) : reads === 2 ? second.promise : Promise.resolve(result(['paid'])) })
  controller.select(event('a'))
  const opening = controller.openFor('a')
  controller.select(event('a'))
  second.resolve(result(['paid']))
  assert.equal(await opening, 'opened')
  assert.equal(calls.opened.length, 1)
})

test('openFor answers unavailable when the Starter takes no calls, the read fails, or it finds nothing', async () => {
  for (const discover of [async () => result([]), async () => { throw Error('offline') }, async () => null]) {
    const { controller, calls } = setup({ discover })
    controller.select(event('a'))
    assert.equal(await controller.openFor('a'), 'unavailable')
    assert.equal(calls.opened.length, 0)
  }
})

test('openFor gives up on an answer that never comes', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { controller, calls } = setup({ discover: () => new Promise(() => {}) })
  controller.select(event('a'))
  const opening = controller.openFor('a')
  t.mock.timers.tick(10000)
  assert.equal(await opening, 'unavailable')
  assert.equal(calls.opened.length, 0)
})

test('openFor says busy while Schedule a call is already opening, and other_chat when the chat changes during the recheck', async () => {
  const recheck = deferred()
  let reads = 0
  const { controller, calls } = setup({ discover: () => ++reads === 2 ? recheck.promise : Promise.resolve(result(['free'])) })
  await controller.select(event('a'))
  const opening = controller.openFor('a')
  await new Promise(r => setImmediate(r))
  assert.equal(await controller.openFor('a'), 'busy')
  await controller.select(event('b'))
  recheck.resolve(result(['free']))
  assert.equal(await opening, 'other_chat')
  assert.equal(calls.opened.length, 0)
})

// JP's review of #1236 (2026-12-23): the recheck needs a limit too.
test('openFor gives up on a recheck that never comes; the control stays, and the next press works', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const hung = deferred()
  let reads = 0
  const { controller, calls } = setup({ discover: () => ++reads === 2 ? hung.promise : Promise.resolve(result(['free'])) })
  await controller.select(event('a'))
  let answer = null
  const opening = controller.openFor('a').then(value => { answer = value })
  t.mock.timers.tick(9999)
  await new Promise(r => setImmediate(r))
  assert.equal(answer, null)
  t.mock.timers.tick(1)
  await opening
  assert.equal(answer, 'unavailable')
  assert.equal(calls.clear, 1)
  assert.equal(calls.unavailable.length, 0)
  assert.equal(await controller.openFor('a'), 'opened')
  // The hung request answers after all: nothing more opens.
  hung.resolve(result(['free']))
  await new Promise(r => setImmediate(r))
  assert.equal(calls.opened.length, 1)
})

test('a recheck that fails after the limit is dropped too', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const hung = deferred()
  let reads = 0
  const { controller, calls } = setup({ discover: () => ++reads === 2 ? hung.promise : Promise.resolve(result(['free'])) })
  await controller.select(event('a'))
  const opening = controller.openFor('a')
  t.mock.timers.tick(10000)
  assert.equal(await opening, 'unavailable')
  hung.reject(Error('offline'))
  await new Promise(r => setImmediate(r))
  assert.equal(calls.clear, 1)
  assert.equal(await controller.openFor('a'), 'opened')
})

test('the recheck has its own 10 s, so a slow first answer does not use it up', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const first = deferred()
  const recheck = deferred()
  let reads = 0
  const { controller } = setup({ discover: () => ++reads === 1 ? first.promise : recheck.promise })
  controller.select(event('a'))
  const opening = controller.openFor('a')
  t.mock.timers.tick(8000)
  first.resolve(result(['free']))
  await new Promise(r => setImmediate(r))
  assert.equal(reads, 2)
  t.mock.timers.tick(8000)
  recheck.resolve(result(['free']))
  assert.equal(await opening, 'opened')
})

test('selecting another chat ends a hung recheck at once, and that chat\'s Book works', async () => {
  let reads = 0
  const { controller, calls } = setup({ discover: () => ++reads === 2 ? new Promise(() => {}) : Promise.resolve(result(['free'])) })
  await controller.select(event('a'))
  const opening = controller.openFor('a')
  await controller.select(event('b'))
  assert.equal(await opening, 'other_chat')
  assert.equal(await controller.openFor('b'), 'opened')
  assert.deepEqual(calls.opened.map(r => r.conversationId), ['b'])
})

test('openFor looks again when TalkJS selects the same chat during the recheck', async () => {
  let reads = 0
  const { controller, calls } = setup({ discover: () => ++reads === 2 ? new Promise(() => {}) : Promise.resolve(result(['free'])) })
  await controller.select(event('a'))
  const opening = controller.openFor('a')
  await controller.select(event('a'))
  assert.equal(await opening, 'opened')
  assert.deepEqual(calls.opened.map(r => r.conversationId), ['a'])
})

test('the page\'s own Schedule a call button is unchanged: its recheck has no limit', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const recheck = deferred()
  let reads = 0
  const { controller, calls } = setup({ discover: () => ++reads === 2 ? recheck.promise : Promise.resolve(result(['free'])) })
  await controller.select(event('a'))
  const opening = controller.open()
  t.mock.timers.tick(60000)
  await new Promise(r => setImmediate(r))
  assert.equal(calls.opened.length, 0)
  recheck.resolve(result(['free']))
  assert.equal(await opening, true)
  assert.equal(calls.opened.length, 1)
})

test('openFor never opens for a Starter', async () => {
  const { controller, calls } = setup({ member: starter })
  await controller.select(event('a'))
  assert.equal(await controller.openFor('a'), 'unavailable')
  assert.equal(calls.opened.length, 0)
})

/* ---------- openFor with a card's exact time (US-008, server mode) ---------- */

const EXACT_START = Date.parse('2026-12-28T13:00:00.000Z')
const exactRequest = (ids, onBooked) => ({ startUtc: '2026-12-28T13:00:00.000Z', services: ids.map(id => ({ configId: id, duration: id === 'paid' ? 60 : 30 })), onBooked })
const configsOf = types => ({ configs: types.map(type => ({ config_id: type, is_paid: type === 'paid' })) })

test('openFor with an exact time opens only the services the backend named, at that time', async () => {
  const seen = []
  const { controller } = setup({ discover: async () => configsOf(['free', 'paid']), open: async (target, isCurrent, exact) => { seen.push([target.configs.map(c => c.config_id), exact]); return true } })
  await controller.select(event('a'))
  assert.equal(await controller.openFor('a', exactRequest(['paid'])), 'opened')
  assert.deepEqual(seen[0][0], ['paid'])
  assert.deepEqual([...seen[0][1].slots], [['paid', { start: EXACT_START, end: EXACT_START + 3600000 }]])
  // The page's own button still offers everything, with no exact time.
  await controller.open()
  assert.deepEqual(seen[1], [['free', 'paid'], undefined])
})

test('openFor with an exact time nobody can book answers unavailable and leaves the page\'s own button alone', async () => {
  const { controller, calls } = setup({ discover: async () => configsOf(['free']) })
  await controller.select(event('a'))
  const cleared = calls.clear
  for (const request of [exactRequest(['other']), exactRequest([]), { startUtc: 'soon', services: [{ configId: 'free', duration: 30 }] }, { startUtc: '2026-12-28T13:00:00.000Z' }]) {
    assert.equal(await controller.openFor('a', request), 'unavailable')
  }
  assert.equal(calls.clear, cleared)
  assert.equal(await controller.open(), true)
})

test('isSelected follows the chat TalkJS has open', async () => {
  const { controller } = setup()
  assert.equal(controller.isSelected('a'), false)
  await controller.select(event('a'))
  assert.equal(controller.isSelected('a'), true)
  assert.equal(controller.isSelected('b'), false)
  await controller.select(event('b'))
  assert.equal(controller.isSelected('a'), false)
  assert.equal(controller.isSelected(''), false)
})

test('an exact time reaches the booking calendar as its only time, already picked, for Free and Paid', async () => {
  const adapter = require('./messages-calls')
  const names = ['document','location','addEventListener','lumos','__tsSchedulingAuthFetch','StartersPaidCallBrandPayment','StartersFreeCallBooking','StartersBookingSurfaceLifecycle','fetch']
  const previous = Object.fromEntries(names.map(n => [n, global[n]]))
  const node = (attrs = {}) => ({ attrs: { ...attrs }, style: {}, textContent: '', setAttribute(k, v) { this.attrs[k] = v }, removeAttribute(k) { delete this.attrs[k] }, getAttribute(k) { return this.attrs[k] ?? null }, addEventListener() {}, querySelector: () => null, appendChild() {}, contains: () => false, getBoundingClientRect: () => ({ left: 0, top: 0, bottom: 0, width: 0, height: 0 }) })
  const button = node(), trigger = node(), wrapper = node(), chooser = node(), popup = node(), success = node()
  popup.querySelector = selector => (selector === '[schedule-step="success"]' ? success : null)
  const nearest = {}
  const rows = ['free', 'paid'].map(type => {
    const row = node(), cta = node({ 'data-type': type })
    nearest[type] = node()
    row.querySelector = () => nearest[type]
    cta.closest = () => row
    cta.click = () => {}
    return cta
  })
  wrapper.querySelector = () => trigger
  trigger.querySelector = () => button
  const mounts = [], installed = [], nearestReads = []
  let selected
  try {
    global.addEventListener = () => {}
    global.document = { createElement: () => node(), body: node(), documentElement: {}, addEventListener() {}, querySelector: s => ({ '[booking-button-wrapper]': wrapper, '[popup-booking-main]': chooser, '[popup-booking]': popup })[s] || null, querySelectorAll: () => rows }
    global.location = { hostname: 'www.thestarters.com' }
    global.lumos = { modal: { list: { 'popup-booking-main': { el: chooser, open() {}, close() {} } } } }
    global.__tsSchedulingAuthFetch = () => {}
    global.StartersBookingSurfaceLifecycle = { reset() {} }
    const records = ['free', 'paid'].map(type => ({ config_id: type, is_paid: type === 'paid', active: true, data_environment: 'production', payment_environment: 'live', currency: 'USD', price_cents: type === 'paid' ? 10000 : 0, duration: type === 'paid' ? 60 : 30 }))
    global.StartersFreeCallBooking = {
      STARTER_PATH: '/starter', CONFIGS_PATH: '/configs',
      authenticatedRequest: async path => (path === '/starter' ? { id: 1, nylas_grant_id: 'grant' } : records),
      selectBookableConfigurations: list => selectBookableConfigurations(list, 'www.thestarters.com'),
      installFreeBookingController(settings) { installed.push(['free', settings]); return true },
      getNearestSlot: async (...args) => { nearestReads.push(args); return null },
      nextSlotText: seconds => 'at ' + seconds,
    }
    global.StartersPaidCallBrandPayment = {
      createBookingAttempt() {},
      mountPaidCalendar: async settings => { mounts.push(settings); return { slots: settings.slots } },
      installPaidBookingController(settings) { installed.push(['paid', settings]); return true },
    }
    global.fetch = async () => ({ ok: true, json: async () => ({ starter_id: 1, slug: 'starter', items: ['free', 'paid'].map(type => ({ type, public_available: true })) }) })
    const controller = adapter.install({ inbox: { onConversationSelected(fn) { selected = fn } }, member: { ...brand, auth: { email: 'brand@example.com' } }, identity: { prefetch: async () => 'starter' } })
    await selected(event('a'))
    let booked = 0
    assert.equal(await controller.openFor('a', exactRequest(['free', 'paid'], () => { booked += 1 })), 'opened')
    assert.deepEqual(installed.map(([type]) => type), ['free', 'paid'])
    // The chooser names the card's time instead of the nearest open one.
    assert.deepEqual([nearest.free.textContent, nearest.paid.textContent], ['at ' + EXACT_START / 1000, 'at ' + EXACT_START / 1000])
    assert.equal(nearestReads.length, 0)

    const free = installed[0][1], paid = installed[1][1]
    assert.equal(typeof free.bookingApi.createBookingAttempt, 'function')
    assert.equal(paid.bookingApi, undefined)
    for (const [mount, minutes] of [[free.bookingApi.mountPaidCalendar, 30], [paid.mountCalendar, 60]]) {
      const clicked = []
      const container = { querySelector: selector => ({ click: () => clicked.push(selector) }) }
      let answer = 'booking'
      await mount({ container, config: {}, confirmText: 'kept', onConfirm: async () => { if (answer instanceof Error) throw answer; return answer } })
      const given = mounts.at(-1)
      assert.deepEqual(given.slots, [{ start: EXACT_START, end: EXACT_START + minutes * 60000 }])
      assert.equal(given.confirmText, 'kept')
      assert.deepEqual(clicked, ['[data-paid-calendar-slot="' + EXACT_START + '"]'])
      // Confirmed, but the flow went on to the payment step: not booked yet.
      booked = 0
      success.style.display = 'none'
      assert.equal(await given.onConfirm({}), 'booking')
      assert.equal(booked, 0)
      answer = new Error('refused')
      success.style.display = 'flex'
      await assert.rejects(given.onConfirm({}), /refused/)
      assert.equal(booked, 0)
      answer = 'booking'
      await given.onConfirm({})
      assert.equal(booked, 1)
    }

    // Schedule a call afterwards is the ordinary flow again.
    installed.length = 0
    await controller.open()
    for (const [, settings] of installed) {
      assert.equal(settings.bookingApi, undefined)
      assert.equal(settings.mountCalendar, undefined)
    }
    assert.equal(nearestReads.length, 2)
  } finally {
    for (const n of names) if (previous[n] === undefined) delete global[n]; else global[n] = previous[n]
  }
})
